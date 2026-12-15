#!/usr/bin/env node
/** Node regression gate for the P3 .cmap/.zones binary schema (GOAL.md §11 P3).
 *
 * Derived from the guest loader at img+0x1a421c and its LZMA wrapper at
 * img+0x127438. Covers the 12 shipped maps web/assets/Data/Maps/0..11 only:
 *
 * .cmap (LZMA-Alone, decompressed by the inline python3 helper below --
 * Node zlib has no LZMA, Python's standard library lzma does):
 *   - 13-byte header: props byte decoding to lc<=8, lp<=4, pb<=4, dictionary
 *     size 0x01000000, unpacked-size field 983040
 *   - decompression reaches end-of-stream with zero trailing bytes and
 *     yields exactly 983040 bytes (128*128 cells * 3 * 20-byte sub-records)
 *   - Wave-12 invariant: every sub-record whose kind byte ([8]) is 0 (empty)
 *     has type (byte[1] & 0x3f) == 0 -- 342801/342801 empty sub-records
 *
 * .zones (parsed natively):
 *   - u32le version == 2, then 8 groups of (u8 reversible_flag, u32le count,
 *     count * 10-byte records)
 *   - loader invariants: group[0].count === 8, group[1].count === 6,
 *     group[2..7].count <= 255, reversible_flag in {0, 1}
 *   - exact file length 4 + 8*5 + 10*sum(counts), zero leftover bytes
 *
 * Scope limit: this gates the on-disk binary schema and the one cross-field
 * invariant above. It does not prove .cmap field semantics, water volumes,
 * or NPC placement (the rest of P3).
 *
 * Assets are proprietary and may be absent on a clean checkout: if
 * web/assets/Data/Maps/0.cmap is missing this prints SKIP and exits 0,
 * unless PB_REQUIRE_ASSETS=1 is set, in which case it fails.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const MAPS_DIR = path.join(ROOT, "web", "assets", "Data", "Maps");
const MAP_COUNT = 12;
const UNPACKED_BYTES = 128 * 128 * 60; // 983040 = 16384 cells * 3 * 20B
const SUBRECORD_BYTES = 20;
const EXPECTED_EMPTY_SUBRECORDS = 342801; // Wave-12 static analysis, all 12 maps

if (!fs.existsSync(path.join(MAPS_DIR, "0.cmap"))) {
  if (process.env.PB_REQUIRE_ASSETS === "1") {
    console.error("FAIL web/assets/Data/Maps/0.cmap is absent and PB_REQUIRE_ASSETS=1");
    process.exit(1);
  }
  console.log("SKIP web/assets/Data/Maps/0.cmap absent (proprietary assets not present); set PB_REQUIRE_ASSETS=1 to require them");
  process.exit(0);
}

let assertions = 0;
function eq(actual, expected, msg) {
  assert.equal(actual, expected, msg);
  assertions++;
}
function ok(cond, msg) {
  assert.ok(cond, msg);
  assertions++;
}
function pass(name, detail = "") {
  console.log("PASS " + name + (detail ? ": " + detail : ""));
}

// --- .cmap: LZMA-Alone decompression via python3 stdlib lzma ---------------
// Node's zlib exposes no LZMA codec, so decompression and the sub-record
// scan run in an inline python3 program (no external dependencies). It
// returns one JSON record per map; every strict check is asserted in JS.
const PY_HELPER = [
  "import json,lzma,struct,sys",
  "maps_dir=sys.argv[1]",
  "records=[]",
  "for i in range(12):",
  "    p=maps_dir+'/'+str(i)+'.cmap'",
  "    data=open(p,'rb').read()",
  "    if len(data)<13: raise ValueError('short LZMA-Alone header')",
  "    d=lzma.LZMADecompressor(format=lzma.FORMAT_ALONE)",
  "    out=d.decompress(data)",
  "    empty=0; bad=0",
  "    for off in range(0,len(out),20):",
  "        if out[off+8]==0:",
  "            empty+=1",
  "            if (out[off+1]&0x3f)!=0: bad+=1",
  "    records.append(dict(props=data[0],dict_size=struct.unpack_from('<I',data,1)[0],unpacked=struct.unpack_from('<Q',data,5)[0],out_len=len(out),eof=d.eof,unused_len=len(d.unused_data),empty=empty,invariant_violations=bad))",
  "print(json.dumps(records))",
].join("\n");

const py = spawnSync("python3", ["-c", PY_HELPER, MAPS_DIR], { encoding: "utf8" });
if (py.error) throw py.error;
if (py.status !== 0) {
  throw new Error("python3 LZMA-Alone decompression failed:\n" + (py.stderr || py.stdout || ""));
}
let cmapRecords;
try {
  cmapRecords = JSON.parse(py.stdout);
} catch {
  throw new Error("python3 helper did not return JSON:\n" + py.stdout);
}
eq(cmapRecords.length, MAP_COUNT, "python helper must return one record per map");

let totalEmpty = 0;
let totalSubrecords = 0;
for (let i = 0; i < MAP_COUNT; i++) {
  const name = i + ".cmap";
  const rec = cmapRecords[i];
  ok(fs.existsSync(path.join(MAPS_DIR, name)), name + " exists");
  // LZMA props byte: props = (pb*5 + lp)*9 + lc.
  const lc = rec.props % 9;
  const lp = Math.floor(rec.props / 9) % 5;
  const pb = Math.floor(rec.props / 45);
  ok(lc <= 8, name + " props lc<=8 (got " + lc + ", props=" + rec.props + ")");
  ok(lp <= 4, name + " props lp<=4 (got " + lp + ", props=" + rec.props + ")");
  ok(pb <= 4, name + " props pb<=4 (got " + pb + ", props=" + rec.props + ")");
  eq((pb * 5 + lp) * 9 + lc, rec.props, name + " props byte round-trips through lc/lp/pb");
  eq(rec.dict_size, 0x01000000, name + " dictionary size is 0x01000000");
  eq(rec.unpacked, UNPACKED_BYTES, name + " header unpacked-size field is 983040");
  eq(rec.out_len, 128 * 128 * 60, name + " decompresses to exactly 983040 bytes");
  eq(rec.eof, true, name + " LZMA stream reaches end-of-stream");
  eq(rec.unused_len, 0, name + " has zero trailing bytes after the LZMA stream");
  eq(rec.out_len % SUBRECORD_BYTES, 0, name + " length is a whole number of 20-byte sub-records");
  eq(rec.invariant_violations, 0, name + " every empty sub-record (kind byte[8]==0) has type (byte[1]&0x3f)==0");
  totalEmpty += rec.empty;
  totalSubrecords += rec.out_len / SUBRECORD_BYTES;
  pass(name, "props=" + rec.props + " (lc=" + lc + " lp=" + lp + " pb=" + pb + ") out=" + rec.out_len + " empty=" + rec.empty);
}
eq(totalSubrecords, 12 * 128 * 128 * 3, "total sub-records across all 12 maps");
eq(totalEmpty, EXPECTED_EMPTY_SUBRECORDS, "total empty sub-records across all 12 maps (Wave-12: 342801/342801 satisfy type==0)");

// --- .zones: native parse ---------------------------------------------------
for (let i = 0; i < MAP_COUNT; i++) {
  const name = i + ".zones";
  const file = path.join(MAPS_DIR, name);
  ok(fs.existsSync(file), name + " exists");
  const buf = fs.readFileSync(file);
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  ok(buf.length >= 4 + 8 * 5, name + " holds version plus 8 group headers");
  eq(dv.getUint32(0, true), 2, name + " u32le version == 2");
  let off = 4;
  let sum = 0;
  const counts = [];
  for (let g = 0; g < 8; g++) {
    const flag = dv.getUint8(off);
    ok(flag === 0 || flag === 1, name + " group[" + g + "] reversible_flag in {0,1} (got " + flag + ")");
    const count = dv.getUint32(off + 1, true);
    counts.push(count);
    sum += count;
    if (g === 0) eq(count, 8, name + " group[0].count === 8");
    else if (g === 1) eq(count, 6, name + " group[1].count === 6");
    else ok(count <= 255, name + " group[" + g + "].count <= 255 (got " + count + ")");
    off += 5 + count * 10;
    ok(off <= buf.length, name + " group[" + g + "] records fit in file (off=" + off + " len=" + buf.length + ")");
  }
  eq(buf.length, 4 + 8 * 5 + 10 * sum, name + " exact length 4 + 8*5 + 10*sum(counts)");
  eq(off, buf.length, name + " zero leftover bytes after group[7] records");
  pass(name, "len=" + buf.length + " counts=[" + counts.join(",") + "]");
}

console.log("OK test_map_schema: " + assertions + " assertions passed across " + MAP_COUNT + " maps (.cmap + .zones)");
