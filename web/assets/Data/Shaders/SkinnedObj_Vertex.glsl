//uniform sampler2D Texture4; // env map

uniform mat4 PTransform; // camera->screen space
uniform mat4 MVTransform; // object->camera space
uniform mat4 MTransform; // object->world space
uniform vec3 U_CameraPos; // in world space
uniform float U_FogDist;
uniform mediump vec3 U_Light1Dir; // world space
uniform mediump vec3 U_Light2Dir; // world space
uniform mediump vec2 U_DetailOffset;
uniform lowp vec3 U_Light1Col;
uniform lowp vec3 U_Light2Col;
uniform lowp vec3 U_SkyCol;
uniform lowp vec3 U_GroundCol;
uniform lowp float U_SkyVis;
//uniform mat4 U_BoneTransforms[30]; // adreno chips don't always index mat4 properly, so be careful using this
uniform highp vec4 U_BoneTransforms[37*3]; // 37 = max number of bones in model, done as 3xvec4 rather than mat4 as smaller (so can do more bones) and adreno doesn't index mat4s properly

// in object space
attribute vec4 VS_Position;
attribute vec4 VS_Normal;
attribute vec4 VS_Tangent;
attribute vec4 VS_Bitangent;
attribute vec4 VS_ThicknessSH;
attribute vec4 VS_AmbientVisSH;
attribute vec2 VS_TexCoord;
attribute vec4 VS_Bone;

// opt idea: have non-scaling version of MTransform, use to calc worldNormal etc.

//varying lowp mat3 PS_TangentToWorldSpace; // tegra 3 (and 2?) have driver bug where mat3's can't be passed to fragment shader
varying lowp vec3 PS_TangentToWorldSpace0;
varying lowp vec3 PS_TangentToWorldSpace1;
varying lowp vec3 PS_TangentToWorldSpace2;
varying lowp vec3 PS_SubsurfaceCol;
varying lowp vec4 PS_AmbientVisSH;
varying lowp float PS_Fog;
varying lowp float PS_SkinDetail;
varying mediump vec3 PS_CameraDir;
varying mediump vec2 PS_TexCoord;
varying mediump vec2 PS_TexCoordDetail;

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

    /*
    // very hacky
    mediump float base_fresnel = dot(PS_CameraDir, worldNormal);
    base_fresnel = clamp(1.0 + base_fresnel, 0.0, 1.0);
    lowp vec3 subsurface_col = U_Light1Col + U_Light2Col + mix(U_SkyCol, U_GroundCol*0.5, U_SkyVis);
    subsurface_col *= vec3(0.4, 0.15, 0.1);
    //subsurface_col *= 1.2 - (1.0/(1.0+base_fresnel));
    //subsurface_col *= 0.5 + 0.5*sqrt(base_fresnel);
    subsurface_col *= 0.25 + 0.4*base_fresnel;
    PS_SubsurfaceCol = subsurface_col;
 */
    
    //float thicknessLen = length(VS_ThicknessSH.xyz);
    vec3 thicknessDir = objToWorld*VS_ThicknessSH.xyz;
    //thicknessDir *= thicknessLen/length(thicknessDir);
   
    vec3 envCol = mix(U_SkyCol, U_GroundCol*0.5, U_SkyVis);
    vec3 attenuation = -vec3(2.0, 6.0, 8.0); // this is what makes the subsurface scattering effect red
    
    /*
    float thickness = max(VS_ThicknessSH.w + 3.0*dot(thicknessDir, PS_CameraDir), 0.0);
    PS_SubsurfaceCol = exp(thickness*attenuation);
    */
    
    vec3 ambientVisDir = objToWorld*VS_AmbientVisSH.xyz;
    PS_AmbientVisSH = vec4(ambientVisDir,VS_AmbientVisSH.w);
    
    lowp float ambientVisDiffuse = VS_AmbientVisSH.w + 2.0*dot(ambientVisDir, worldNormal);
    
    float thicknessL1 = max(VS_ThicknessSH.w + 3.0*dot(thicknessDir, U_Light1Dir), 0.0);
    float thicknessL2 = max(VS_ThicknessSH.w + 3.0*dot(thicknessDir, U_Light2Dir), 0.0);
    float thicknessEnv = VS_ThicknessSH.w; //max(VS_ThicknessSH.w + 3.0*dot(thicknessDir, PS_CameraDir), 0.0);
    //PS_SubsurfaceCol = (U_Light1Col*exp(thicknessL1*attenuation) + U_Light2Col*exp(thicknessL2*attenuation) + envCol*exp(thicknessEnv*attenuation))*ambientVisDiffuse;
    lowp float ambientVisDiffuseAdj = ambientVisDiffuse*0.5 + 0.5;
    PS_SubsurfaceCol = U_Light1Col*(ambientVisDiffuseAdj*exp(thicknessL1*attenuation)) + U_Light2Col*(ambientVisDiffuseAdj*exp(thicknessL2*attenuation)) + envCol*exp(thicknessEnv*attenuation)*ambientVisDiffuse;
    PS_SubsurfaceCol *= 0.6;
     
    
    /*
    float thickness = max(VS_ThicknessSH.w + 3.0*dot(thicknessDir, PS_CameraDir), 0.0);
    PS_SubsurfaceCol = vec3(1.0,1.0,1.0)*exp(thickness*attenuation);
     */
    
    /*
    float transmittanceScale = 2.0;
    vec3 transmittanceColour = vec3(1.0, 0.375, 0.25);
    thicknessL1 *= transmittanceScale;
    thicknessL2 *= transmittanceScale;
    thicknessEnv *= transmittanceScale;
    PS_SubsurfaceCol = transmittanceColour*(U_Light1Col*exp(-thicknessL1*thicknessL1) + U_Light2Col*exp(-thicknessL2*thicknessL2) + envCol*exp(-thicknessEnv*thicknessEnv));
    */
    
    PS_Fog = clamp(dist/U_FogDist, 0.0, 1.0); // was /9000.0
    //PS_FogAmbientVis.y = VS_Bone.w/255.0;
    
    PS_SkinDetail = VS_Normal.w;
    
    PS_TangentToWorldSpace0 = vec3(worldTangent.x, worldBitangent.x, worldNormal.x);
    PS_TangentToWorldSpace1 = vec3(worldTangent.y, worldBitangent.y, worldNormal.y);
    PS_TangentToWorldSpace2 = vec3(worldTangent.z, worldBitangent.z, worldNormal.z);
    
    PS_TexCoord = VS_TexCoord*2.0;
    PS_TexCoordDetail = VS_TexCoord*12.0 + U_DetailOffset;
}

