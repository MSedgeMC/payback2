#!/usr/bin/env node
/** Node regression gate for asset integrity + complete manifest coverage
 * (GOAL.md §8 P3: "Asset integrity + complete manifest coverage from a
 * clean build").
 *
 * Checks, over the 841 entries in asset_manifest.json ({path,size} only --
 * no SHA-256 field exists in the pinned manifest; if a future manifest
 * adds sha256/hash, it is verified here):
 *   - every manifest path is traversal-free, non-empty, uniquely
 *     normalizable (via asset_vfs.mjs normalizePath), present on disk as
 *     a regular non-empty file, and its on-disk byte size equals the
 *     manifest size (and SHA-256 when present);
 *   - reverse coverage: walking web/assets/ recursively (ignoring
 *     .DS_Store) yields exactly the manifest set -- no unindexed files,
 *     no missing files;
 *   - format-header / structural bounds per extension (docs/
 *     source_recovery/01_core_assets.md §4, plus 514/103-file censuses):
 *     .amct TCMA magic + u32@4==0 + payload-length bound within file;
 *     .ama constant 8-byte wrapper prefix + fixed header bytes;
 *     .pak/.dat/.cmap 13-byte LZMA-Alone-style header (props byte,
 *     dict-size field 0x01000000, u64le unpacked-size field; .cmap
 *     unpacked == 983040); .dat has exactly 6 known raw exceptions
 *     (4 glyph .dat, charPresets.dat, MapTextures/Info.dat);
 *     .webp RIFF/WEBP/VP8 chunk bounds; .zones v2 exact-length walk;
 *     .glsl/.js/.properties NUL-free text; .prof/.profm magics;
 *     web/audio/music.m4a ftyp box + exact top-level box walk to EOF
 *     at the documented 1,601,847 bytes.
 *
 * Scope limit: header/bounds integrity only. It does not decode .amct
 * image payloads, .ama Opus payloads, or the custom LZMA-family .pak/
 * .dat payloads (strict decoders reject their framing -- §4.5/§4.7),
 * and .cmap payload semantics stay with test_map_schema.mjs.
 *
 * Assets are proprietary and may be absent on a clean checkout: if
 * web/assets/ is absent this prints SKIP and exits 0, unless
 * PB_REQUIRE_ASSETS=1 is set, in which case it fails (same contract
 * as test_map_schema.mjs).
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { normalizePath } from "./asset_vfs.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const ASSETS_DIR = path.join(ROOT, "web", "assets");
const MANIFEST_PATH = path.join(HERE, "asset_manifest.json");
const MUSIC_PATH = path.join(ROOT, "web", "audio", "music.m4a");
const MUSIC_SIZE = 1601847;
const EXPECTED_COUNT = 841;
const EXPECTED_EXT_COUNTS = {
  ".ama": 514, ".amct": 103, ".glsl": 76, ".pak": 48, ".dat": 41,
  "": 27, ".cmap": 12, ".zones": 12, ".webp": 3, ".js": 2,
  ".prof": 1, ".profm": 1, ".properties": 1,
};
const RAW_DAT = new Set([
  "Data/Additional/Glyphs/FE_Large_High.dat",
  "Data/Additional/Glyphs/FE_Large_Low.dat",
  "Data/Additional/Glyphs/FE_Small_High.dat",
  "Data/Additional/Glyphs/FE_Small_Low.dat",
  "Data/Additional/charPresets.dat",
  "Data/Maps/MapTextures/Info.dat",
]);
const AMA_PREFIX = Buffer.from([0xd4, 0x76, 0x8e, 0x4b, 0x00, 0x00, 0x01, 0x00]);

if (!fs.existsSync(ASSETS_DIR)) {
  if (process.env.PB_REQUIRE_ASSETS === "1") {
    console.error("FAIL web/assets/ is absent and PB_REQUIRE_ASSETS=1");
    process.exit(1);
  }
  console.log("SKIP web/assets/ absent (proprietary assets not present); set PB_REQUIRE_ASSETS=1 to require them");
  process.exit(0);
}

let assertions = 0;
function eq(actual, expected, msg) { assert.equal(actual, expected, msg); assertions++; }
function deepEq(actual, expected, msg) { assert.deepEqual(actual, expected, msg); assertions++; }
function ok(cond, msg) { assert.ok(cond, msg); assertions++; }
function pass(name, detail = "") { console.log("PASS " + name + (detail ? ": " + detail : "")); }

function readHead(fd, n) {
  const buf = Buffer.alloc(n);
  const read = fs.readSync(fd, buf, 0, n, 0);
  return buf.subarray(0, read);
}
function sha256File(p) {
  return crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
}

const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
ok(Array.isArray(manifest), "asset_manifest.json is an array");
eq(manifest.length, EXPECTED_COUNT, "manifest entry count is 841");

const byNormalized = new Map();
const shaChecked = [];
for (const entry of manifest) {
  ok(entry && typeof entry.path === "string" && entry.path.length > 0,
    "manifest entry has a non-empty string path");
  ok(Number.isSafeInteger(entry.size) && entry.size > 0,
    "manifest size for " + entry.path + " is a positive integer");
  const raw = entry.path;
  ok(!path.isAbsolute(raw) && !raw.startsWith("/") && !raw.includes("\\"),
    "manifest path is relative POSIX: " + raw);
  const segs = raw.split("/");
  ok(segs.every((s) => s.length > 0 && s !== "." && s !== ".."),
    "manifest path has no empty/./.. segments: " + raw);
  const norm = normalizePath(raw);
  eq(norm, raw, "manifest path is already normalized: " + raw);
  ok(!byNormalized.has(norm), "no duplicate normalized manifest path: " + norm);
  byNormalized.set(norm, entry);
  const resolved = path.resolve(ASSETS_DIR, norm);
  ok(resolved === ASSETS_DIR || resolved.startsWith(ASSETS_DIR + path.sep),
    "manifest path resolves inside web/assets/: " + raw);
  const sha = entry.sha256 ?? entry.hash;
  if (sha !== undefined) {
    ok(/^[0-9a-f]{64}$/i.test(sha), "sha256 field is 64 hex chars for " + raw);
    shaChecked.push(norm);
  }
}
pass("manifest hygiene", manifest.length + " entries, " + byNormalized.size + " unique normalized paths, " + shaChecked.length + " with sha256");

const diskPaths = [];
(function walk(dir) {
  for (const name of fs.readdirSync(dir).sort()) {
    if (name === ".DS_Store") continue;
    const p = path.join(dir, name);
    const st = fs.lstatSync(p);
    if (st.isDirectory()) walk(p);
    else {
      ok(st.isFile(), "on-disk asset is a regular file: " + path.relative(ASSETS_DIR, p));
      diskPaths.push(path.relative(ASSETS_DIR, p).split(path.sep).join("/"));
    }
  }
})(ASSETS_DIR);
diskPaths.sort();
const diskSet = new Set(diskPaths);
eq(diskSet.size, diskPaths.length, "no duplicate normalized paths on disk");
const unindexed = diskPaths.filter((p) => !byNormalized.has(p));
const missing = [...byNormalized.keys()].filter((p) => !diskSet.has(p)).sort();
deepEq(unindexed, [], "every file on disk is indexed in the manifest");
deepEq(missing, [], "every manifest entry exists on disk");
eq(diskSet.size, EXPECTED_COUNT, "on-disk asset count (excluding .DS_Store) is 841");
pass("disk <-> manifest coverage", diskPaths.length + " files on disk, 0 unindexed, 0 missing");

function checkLzmaStyleHeader(head, size, label, unpackedExpected = null) {
  ok(size > 13, label + ": file larger than 13-byte header");
  ok(head[0] >= 0x5a && head[0] <= 0x62,
    label + ": props byte in observed LZMA-family range (got 0x" + head[0].toString(16) + ")");
  eq(head.readUInt32LE(1), 0x01000000, label + ": dictionary-size field is 0x01000000");
  const unpacked = Number(head.readBigUInt64LE(5));
  ok(Number.isSafeInteger(unpacked) && unpacked > 0,
    label + ": unpacked-size field is a positive safe integer");
  if (unpackedExpected !== null) eq(unpacked, unpackedExpected, label + ": unpacked-size field");
  return unpacked;
}

const extCounts = {};
let shaVerified = 0;
for (const pair of [...byNormalized.entries()].sort()) {
  const norm = pair[0];
  const entry = pair[1];
  const ext = path.extname(norm).toLowerCase();
  extCounts[ext] = (extCounts[ext] ?? 0) + 1;
  const full = path.join(ASSETS_DIR, norm);
  const st = fs.statSync(full);
  ok(st.isFile(), norm + ": regular file");
  ok(st.size > 0, norm + ": non-empty");
  eq(st.size, entry.size, norm + ": on-disk size equals manifest size");
  if (shaChecked.includes(norm)) {
    eq(sha256File(full), String(entry.sha256 ?? entry.hash).toLowerCase(),
      norm + ": sha256 matches manifest");
    shaVerified++;
  }
  const fd = fs.openSync(full, "r");
  try {
    const head = readHead(fd, 32);
    if (ext === ".amct") {
      eq(head.subarray(0, 4).toString("ascii"), "TCMA", norm + ": TCMA magic");
      eq(head.readUInt32LE(4), 0, norm + ": u32@4 is zero");
      const payload = head.readUInt32LE(8);
      ok(payload > 0 && payload <= st.size - 20,
        norm + ": payload-length field within file bounds");
      ok(st.size - payload >= 20 && (st.size - payload) % 4 === 0,
        norm + ": header/record-table prefix is a whole number of u32s");
    } else if (ext === ".ama") {
      deepEq(head.subarray(0, 8), AMA_PREFIX, norm + ": constant 8-byte wrapper prefix");
      eq(head[9], 0, norm + ": header byte 9 is zero");
      eq(head.readUInt16LE(10), 48000, norm + ": u16@10 is 48000");
      eq(head[13], 0xfc, norm + ": header byte 13 is 0xfc");
      ok(st.size >= 72, norm + ": at least the documented 72-byte minimum");
    } else if (ext === ".pak") {
      checkLzmaStyleHeader(head, st.size, norm);
    } else if (ext === ".cmap") {
      checkLzmaStyleHeader(head, st.size, norm, 983040);
    } else if (ext === ".dat") {
      if (RAW_DAT.has(norm)) {
        if (norm.includes("/Glyphs/")) eq(st.size, 5204, norm + ": raw glyph .dat size");
      } else {
        checkLzmaStyleHeader(head, st.size, norm);
      }
    } else if (ext === ".webp") {
      eq(head.subarray(0, 4).toString("ascii"), "RIFF", norm + ": RIFF magic");
      eq(head.readUInt32LE(4), st.size - 8, norm + ": RIFF size field covers file");
      eq(head.subarray(8, 12).toString("ascii"), "WEBP", norm + ": WEBP form type");
      eq(head.subarray(12, 16).toString("ascii"), "VP8 ", norm + ": VP8 chunk");
      ok(head.readUInt32LE(16) <= st.size - 20, norm + ": VP8 chunk size within file bounds");
    } else if (ext === ".zones") {
      const data = fs.readFileSync(full);
      eq(data.readUInt32LE(0), 2, norm + ": version is 2");
      let off = 4;
      const counts = [];
      for (let g = 0; g < 8; g++) {
        ok(off + 5 <= data.length, norm + ": group " + g + " header within bounds");
        ok(data[off] === 0 || data[off] === 1, norm + ": group " + g + " reversible flag in {0,1}");
        const count = data.readUInt32LE(off + 1);
        counts.push(count);
        off += 5 + count * 10;
        ok(off <= data.length, norm + ": group " + g + " records within bounds");
      }
      eq(off, data.length, norm + ": exact length, zero leftover bytes");
      eq(counts[0], 8, norm + ": group[0].count === 8");
      eq(counts[1], 6, norm + ": group[1].count === 6");
      ok(counts.slice(2).every((c) => c <= 255), norm + ": group[2..7].count <= 255");
    } else if (ext === ".glsl" || ext === ".js" || ext === ".properties") {
      const data = fs.readFileSync(full);
      eq(data.length, st.size, norm + ": text file read fully");
      ok(!data.includes(0), norm + ": text file contains no NUL byte");
    } else if (ext === ".prof") {
      deepEq(head.subarray(0, 3), Buffer.from("pro"), norm + ": prof magic");
      eq(head[3], 0, norm + ": prof magic NUL");
    } else if (ext === ".profm") {
      deepEq(head.subarray(0, 3), Buffer.from("prm"), norm + ": profm magic");
      eq(head[3], 0, norm + ": profm magic NUL");
    } else if (ext === "") {
    } else {
      assert.fail(norm + ": unhandled extension " + (ext || "(none)"));
    }
  } finally {
    fs.closeSync(fd);
  }
}
deepEq(extCounts, EXPECTED_EXT_COUNTS, "per-extension census matches the pinned manifest");
pass("per-file size/format checks",
  Object.entries(extCounts).sort().map((kv) => (kv[0] || "(none)") + "=" + kv[1]).join(" ") +
  "; sha256 verified: " + shaVerified);

ok(fs.existsSync(MUSIC_PATH), "web/audio/music.m4a exists");
{
  const st = fs.statSync(MUSIC_PATH);
  ok(st.isFile(), "music.m4a is a regular file");
  eq(st.size, MUSIC_SIZE, "music.m4a is exactly 1601847 bytes");
  const fd = fs.openSync(MUSIC_PATH, "r");
  try {
    const head = Buffer.alloc(8);
    fs.readSync(fd, head, 0, 8, 0);
    eq(head.subarray(4, 8).toString("ascii"), "ftyp", "music.m4a first box is ftyp");
    const brand = Buffer.alloc(4);
    fs.readSync(fd, brand, 0, 4, 8);
    eq(brand.toString("ascii"), "M4A ", "music.m4a major brand is M4A ");
    const types = [];
    let off = 0;
    while (off < st.size) {
      const bh = Buffer.alloc(8);
      eq(fs.readSync(fd, bh, 0, 8, off), 8, "music.m4a box header at " + off);
      const boxSize = bh.readUInt32BE(0);
      ok(boxSize >= 8 && off + boxSize <= st.size,
        "music.m4a box " + bh.subarray(4, 8).toString("ascii") + " at " + off + " within file bounds");
      types.push(bh.subarray(4, 8).toString("ascii"));
      off += boxSize;
    }
    eq(off, st.size, "music.m4a top-level boxes tile the file exactly");
    ok(types.includes("moov") && types.includes("mdat"), "music.m4a contains moov and mdat boxes");
  } finally {
    fs.closeSync(fd);
  }
}
pass("music.m4a", MUSIC_SIZE + " bytes, ftyp/M4A box walk to EOF");

console.log("PASS test_asset_integrity: " + assertions + " assertions, " + manifest.length + " manifest entries, 0 failures");