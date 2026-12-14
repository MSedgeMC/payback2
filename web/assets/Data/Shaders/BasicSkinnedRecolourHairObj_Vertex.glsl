//uniform sampler2D Texture4; // env map

uniform mat4 PTransform; // camera->screen space
uniform mat4 MVTransform; // object->camera space
uniform mat4 MTransform; // object->world space
uniform vec3 U_CameraPos; // in world space
uniform float U_FogDist;
//uniform mat4 U_BoneTransforms[30]; // adreno chips don't always index mat4 properly, so be careful using this
uniform highp vec4 U_BoneTransforms[37*3]; // 37 = max number of bones in model, done as 3xvec4 rather than mat4 as smaller (so can do more bones) and adreno doesn't index mat4s properly
uniform lowp vec3 U_Light1Col;
uniform lowp vec3 U_Light2Col;
uniform mediump vec3 U_Light1Dir; // world space
uniform mediump vec3 U_Light2Dir; // world space
uniform lowp vec3 U_EnvCol;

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
/*
varying lowp vec3 PS_WorldNormal;
varying lowp vec3 PS_WorldTangent;
varying lowp vec3 PS_WorldBitangent;
varying lowp vec3 PS_Light1Col;
varying lowp vec3 PS_Light2Col;
varying lowp vec2 PS_AmbientVisDiffuse_Fog;
varying mediump vec3 PS_CameraDir;
 */
varying lowp float PS_Fog;
varying mediump vec2 PS_TexCoord;

void main(void)
{
    // assumes that indices have already been premultiplied by 3 to account for 3xvec4
    
    // top 2 bones only in basic shader
    int boneIndex0 = int(VS_Bone.x);
    int boneIndex1 = int(VS_Bone.y);
    
    float scale = 1.0/(1.0+VS_Tangent.w);
    vec4 boneTransform_0 = (U_BoneTransforms[boneIndex0] + U_BoneTransforms[boneIndex1]*VS_Tangent.w)*scale;
    vec4 boneTransform_1 = (U_BoneTransforms[1+boneIndex0] + U_BoneTransforms[1+boneIndex1]*VS_Tangent.w)*scale;
    vec4 boneTransform_2 = (U_BoneTransforms[2+boneIndex0] + U_BoneTransforms[2+boneIndex1]*VS_Tangent.w)*scale;
    
    mat4 boneTransform = mat4(vec4(boneTransform_0.xyz, 0.0),
                              vec4(boneTransform_1.xyz, 0.0),
                              vec4(boneTransform_2.xyz, 0.0),
                              vec4(boneTransform_0.w, boneTransform_1.w, boneTransform_2.w, 1.0));
    
    /*
    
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
     */
    
    vec4 MVPos = MVTransform*boneTransform*VS_Position;
    
    float dist = length(MVPos.xyz);
    
    gl_Position = PTransform * MVPos;
    
    PS_Fog = clamp(dist/U_FogDist, 0.0, 1.0); // was /9000.0
    
    mat4 MBoneTransform = MTransform*boneTransform;
    
    mat3 objToWorld = mat3(normalize(vec3(MBoneTransform[0][0],MBoneTransform[0][1],MBoneTransform[0][2])),
                           normalize(vec3(MBoneTransform[1][0],MBoneTransform[1][1],MBoneTransform[1][2])),
                           normalize(vec3(MBoneTransform[2][0],MBoneTransform[2][1],MBoneTransform[2][2])));
    
    /*
    PS_WorldNormal = objToWorld*vec3(VS_Normal);
    PS_WorldTangent = objToWorld*vec3(VS_Tangent);
    PS_WorldBitangent = objToWorld*vec3(VS_Bitangent);

    PS_CameraDir = normalize((MBoneTransform*VS_Position).xyz-U_CameraPos);
    
    //PS_AmbientVisDiffuse_Fog.y = clamp(dist/U_FogDist, 0.0, 1.0); // was /9000.0
    
    vec3 ambientVisDir = objToWorld*VS_AmbientVisSH.xyz;
    //PS_AmbientVisSH = vec4(ambientVisDir,VS_AmbientVisSH.w);
    
    PS_AmbientVisDiffuse_Fog.x = 0.5 + 0.5*max(0.0, VS_AmbientVisSH.w + 1.999*dot(ambientVisDir, PS_WorldNormal));
    
    PS_Light1Col = U_Light1Col * (0.25 + 0.75*clamp(VS_AmbientVisSH.w + 3.0*dot(ambientVisDir, U_Light1Dir), 0.0, 1.0));
    PS_Light2Col = U_Light2Col * (0.25 + 0.75*clamp(VS_AmbientVisSH.w + 3.0*dot(ambientVisDir, U_Light2Dir), 0.0, 1.0));
    //PS_Light1Col = U_Light1Col * clamp(VS_AmbientVisSH.w + 3.0*dot(ambientVisDir, U_Light1Dir), 0.0, 1.0);
    //PS_Light2Col = U_Light2Col * clamp(VS_AmbientVisSH.w + 3.0*dot(ambientVisDir, U_Light2Dir), 0.0, 1.0);
     */
    
    vec3 normal = objToWorld*vec3(VS_Normal);
    
    lowp float ambientVisDiffuse = VS_AmbientVisSH.w + 2.0*dot(VS_AmbientVisSH.xyz, VS_Normal.xyz);
    
    lowp float diff1 = max(0.0, 0.25 + 0.75*dot(normal, U_Light1Dir));
    lowp float diff2 = max(0.0, 0.25 + 0.75*dot(normal, U_Light2Dir));
    
    PS_Recolour = (U_Light1Col*diff1 + U_Light2Col*diff2 + U_EnvCol)*VS_Recolour.rgb*(ambientVisDiffuse*0.65);
    
    PS_TexCoord = VS_TexCoord*2.0;
}

