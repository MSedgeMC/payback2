//uniform sampler2D Texture4; // env map

uniform mat4 PTransform; // camera->screen space
uniform mat4 MVTransform; // object->camera space
uniform mat4 MTransform; // object->world space
uniform vec3 U_CameraPos; // in world space
uniform float U_FogDist;
//uniform mat4 U_BoneTransforms[30]; // adreno chips don't always index mat4 properly, so be careful using this
uniform highp vec4 U_BoneTransforms[37*3]; // 37 = max number of bones in model, done as 3xvec4 rather than mat4 as smaller (so can do more bones) and adreno doesn't index mat4s properly

// in object space
attribute vec4 VS_Position;
attribute vec4 VS_Normal;
attribute vec4 VS_Tangent;
attribute vec4 VS_Bitangent;
attribute vec4 VS_AmbientVisSH;
attribute vec4 VS_Recolour;
attribute vec2 VS_TexCoord;
attribute vec4 VS_Bone;

// opt idea: have non-scaling version of MTransform, use to calc worldNormal etc.

varying lowp vec3 PS_Recolour;
//varying lowp mat3 PS_TangentToWorldSpace; // tegra 3 (and 2?) have driver bug where mat3's can't be passed to fragment shader
varying lowp vec3 PS_TangentToWorldSpace0;
varying lowp vec3 PS_TangentToWorldSpace1;
varying lowp vec3 PS_TangentToWorldSpace2;
varying lowp vec4 PS_AmbientVisSH;
varying lowp float PS_Fog;
varying mediump vec3 PS_CameraDir;
varying mediump vec2 PS_TexCoord;

void main(void)
{
    // assumes that indices have already been premultiplied by 3 to account for 3xvec4
    int boneIndex0 = int(VS_Bone.x);
    int boneIndex1 = int(VS_Bone.y);
    int boneIndex2 = int(VS_Bone.z);
    
    float scale = 1.0/(1.0+VS_Tangent.w+VS_Bitangent.w);
    vec4 boneTransform_0 = (U_BoneTransforms[boneIndex0] + U_BoneTransforms[boneIndex1]*VS_Tangent.w + U_BoneTransforms[boneIndex2]*VS_Bitangent.w)*scale;
    vec4 boneTransform_1 = (U_BoneTransforms[1+boneIndex0] + U_BoneTransforms[1+boneIndex1]*VS_Tangent.w + U_BoneTransforms[1+boneIndex2]*VS_Bitangent.w)*scale;
    vec4 boneTransform_2 = (U_BoneTransforms[2+boneIndex0] + U_BoneTransforms[2+boneIndex1]*VS_Tangent.w + U_BoneTransforms[2+boneIndex2]*VS_Bitangent.w)*scale;
    
    mat4 boneTransform = mat4(vec4(boneTransform_0.xyz, 0.0),
                              vec4(boneTransform_1.xyz, 0.0),
                              vec4(boneTransform_2.xyz, 0.0),
                              vec4(boneTransform_0.w, boneTransform_1.w, boneTransform_2.w, 1.0));
    
    //mat4 boneTransform = mat4(boneTransform_0, boneTransform_1, boneTransform_2, vec4(0.0, 0.0, 0.0, 1.0));
    
    /*
    // have to transfer bone transforms to a different mat4 first to work around bug on adreno chips
    mat4 bone0 = U_BoneTransforms[int(VS_Bone.x)];
    mat4 bone1 = U_BoneTransforms[int(VS_Bone.y)];
    mat4 bone2 = U_BoneTransforms[int(VS_Bone.z)];
    mat4 boneTransform = bone0*VS_Normal.w + bone1*VS_Tangent.w + bone2*VS_Bitangent.w;
     */
     
    //mat4 boneTransform = U_BoneTransforms[int(VS_Bone.x)];
    
    // adreno chips don't correctly index mat4s by index, so have to use vec4s instead
    //mat4 boneTransform = U_BoneTransforms[int(VS_Bone.x)]*VS_Normal.w + U_BoneTransforms[int(VS_Bone.y)]*VS_Tangent.w + U_BoneTransforms[int(VS_Bone.z)]*VS_Bitangent.w;
    
    /*
    mat4 boneTransform;
    int boneIndex0 = 4*int(VS_Bone.x);
    boneTransform = mat4(
                       U_BoneTransforms[boneIndex0],
                       U_BoneTransforms[boneIndex0+1],
                       U_BoneTransforms[boneIndex0+2],
                       U_BoneTransforms[boneIndex0+3]) * VS_Normal.w;
    int boneIndex1 = 4*int(VS_Bone.y);
    boneTransform += mat4(
                         U_BoneTransforms[boneIndex1],
                         U_BoneTransforms[boneIndex1+1],
                         U_BoneTransforms[boneIndex1+2],
                         U_BoneTransforms[boneIndex1+3]) * VS_Tangent.w;
    int boneIndex2 = 4*int(VS_Bone.z);
    boneTransform += mat4(
                         U_BoneTransforms[boneIndex2],
                         U_BoneTransforms[boneIndex2+1],
                         U_BoneTransforms[boneIndex2+2],
                         U_BoneTransforms[boneIndex2+3]) * VS_Bitangent.w;
    */
     
    vec4 MVPos = MVTransform*boneTransform*VS_Position;
    
    float dist = length(MVPos.xyz);
    
    gl_Position = PTransform * MVPos;
    
    mat4 MBoneTransform = MTransform*boneTransform;
    
    //mat3 objToWorld = mat3(MBoneTransform);
    mat3 objToWorld = mat3(normalize(vec3(MBoneTransform[0][0],MBoneTransform[0][1],MBoneTransform[0][2])),
                           normalize(vec3(MBoneTransform[1][0],MBoneTransform[1][1],MBoneTransform[1][2])),
                           normalize(vec3(MBoneTransform[2][0],MBoneTransform[2][1],MBoneTransform[2][2])));
    
    vec3 worldNormal = objToWorld*vec3(VS_Normal);
    vec3 worldTangent = objToWorld*vec3(VS_Tangent);
    vec3 worldBitangent = objToWorld*vec3(VS_Bitangent);

    PS_CameraDir = normalize((MBoneTransform*VS_Position).xyz-U_CameraPos);
    
    PS_Fog = clamp(dist/U_FogDist, 0.0, 1.0); // was /9000.0
    //PS_FogAmbientVis.y = VS_Bone.w/255.0;
    
    vec3 ambientVisDir = objToWorld*VS_AmbientVisSH.xyz;
    PS_AmbientVisSH = vec4(ambientVisDir,VS_AmbientVisSH.w);
    
    PS_TangentToWorldSpace0 = vec3(worldTangent.x, worldBitangent.x, worldNormal.x);
    PS_TangentToWorldSpace1 = vec3(worldTangent.y, worldBitangent.y, worldNormal.y);
    PS_TangentToWorldSpace2 = vec3(worldTangent.z, worldBitangent.z, worldNormal.z);
    
    PS_Recolour = VS_Recolour.rgb;
    
    PS_TexCoord = VS_TexCoord*2.0;
}

