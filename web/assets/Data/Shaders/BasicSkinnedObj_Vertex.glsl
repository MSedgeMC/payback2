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
varying lowp vec3 PS_DiffuseCol;
varying lowp vec3 PS_SpecularCol;
varying lowp float PS_Fog;
varying lowp float PS_SkinDetail;
varying mediump vec2 PS_TexCoord;
varying mediump vec2 PS_TexCoordDetail;

void main(void)
{
    // assumes that indices have already been premultiplied by 3 to account for 3xvec4
    /*
     // top bone only - too many artifacts
    int boneIndex0 = int(VS_Bone.x);
    vec4 boneTransform_0 = U_BoneTransforms[boneIndex0];
    vec4 boneTransform_1 = U_BoneTransforms[1+boneIndex0];
    vec4 boneTransform_2 = U_BoneTransforms[2+boneIndex0];
    mat4 boneTransform = mat4(vec4(boneTransform_0.xyz, 0.0),
                              vec4(boneTransform_1.xyz, 0.0),
                              vec4(boneTransform_2.xyz, 0.0),
                              vec4(boneTransform_0.w, boneTransform_1.w, boneTransform_2.w, 1.0));
    */
    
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
    // top 3 bones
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

    vec3 worldNormal = normalize(objToWorld*vec3(VS_Normal));
    
    //PS_Normal = worldNormal;

    vec3 normCamDir = normalize((MBoneTransform*VS_Position).xyz-U_CameraPos);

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
   
    vec3 envCol = mix(U_SkyCol, U_GroundCol*0.5, U_SkyVis);
    
    /*
    float thickness = max(VS_ThicknessSH.w + 3.0*dot(thicknessDir, PS_CameraDir), 0.0);
    PS_SubsurfaceCol = exp(thickness*attenuation);
    */
    
    vec3 ambientVisDir = objToWorld*VS_AmbientVisSH.xyz;
    //PS_AmbientVisSH = vec4(ambientVisDir,VS_AmbientVisSH.w);
    
    // lambert
    lowp float diff1 = max(dot(worldNormal, U_Light1Dir), 0.0);
    lowp float diff2 = max(dot(worldNormal, U_Light2Dir), 0.0);
    
    lowp float ambientVisDiffuse = VS_AmbientVisSH.w + 2.0*dot(ambientVisDir, worldNormal);
    float ambientVisDiffuseAdj = ambientVisDiffuse*0.5 + 0.5;
    
    
    // simplied version which just uses mean thickness - doesn't take direction of light into account
    // (reduces number of exp's needed)
    vec3 attenuation = -vec3(2.0, 6.0, 8.0); // this is what makes the subsurface scattering effect red - hacked version less red
    vec3 subsurfaceCol = U_Light1Col + U_Light2Col + envCol;
    subsurfaceCol *= exp(VS_ThicknessSH.w*attenuation);
    subsurfaceCol *= 0.6;
    diff1 *= 1.5;
    diff2 *= 1.5;

    /*
     vec3 attenuation = -vec3(2.0, 6.0, 8.0); // this is what makes the subsurface scattering effect red
    vec3 thicknessDir = objToWorld*VS_ThicknessSH.xyz;
    float thicknessL1 = max(VS_ThicknessSH.w + 3.0*dot(thicknessDir, U_Light1Dir), 0.0);
    float thicknessL2 = max(VS_ThicknessSH.w + 3.0*dot(thicknessDir, U_Light2Dir), 0.0);
    float thicknessEnv = VS_ThicknessSH.w;
    float ambientVisDiffuseAdj = ambientVisDiffuse*0.5 + 0.5;
    vec3 subsurfaceCol  = U_Light1Col*(ambientVisDiffuseAdj*exp(thicknessL1*attenuation)) + U_Light2Col*(ambientVisDiffuseAdj*exp(thicknessL2*attenuation)) + envCol*exp(thicknessEnv*attenuation)*ambientVisDiffuse;
    PS_SubsurfaceCol *= 0.6;
     */
    
    mediump float fresnel = dot(normCamDir, worldNormal);
    mediump vec3 reflectDir = normCamDir - 1.999*fresnel*worldNormal;
    
    //lowp float specularity = 0.18; // if change this then change fragment shader too
    //mediump float specExponent = specularity;
    //mediump float reflectionSharpness = 0.35+4.65*specExponent*specExponent;
    
    //PS_ReflectCoords = 0.331 + 0.1655 + reflectDir.xy*0.15;
    
    //specExponent = 1.0 + 200.0*specExponent*specExponent;
    //mediump float specNormalise = (specExponent + 8.0)*0.04;
    
    // phong
    mediump float spec1 = max(dot(reflectDir, U_Light1Dir), 0.0);
    //spec1 = pow(spec1, specExponent)*specNormalise;
    spec1 = pow(spec1, 7.48)*0.6192;
    mediump float spec2 = max(dot(reflectDir, U_Light2Dir), 0.0);
    //spec2 = pow(spec2, specExponent)*specNormalise;
    spec2 = pow(spec2, 7.48)*0.6192;
    
    fresnel = clamp(1.0 + fresnel, 0.0, 1.0);
    fresnel *= fresnel;
    fresnel *= fresnel;
    fresnel = 0.13 + (0.87*fresnel*fresnel);
    
    lowp float diffuseVis = worldNormal.y*0.5 + 0.5;
    lowp vec3 groundCol = U_GroundCol*0.5; // darker to account for own shadow, could precalc
    lowp vec3 skyCol = mix(U_SkyCol, groundCol, U_SkyVis); // could precalc
    lowp vec3 diffuseReflection = mix(groundCol, skyCol, diffuseVis);
    
    //lowp float ambientVisSpec = VS_AmbientVisSH.w + 3.0*dot(ambientVisDir, reflectDir);
    //PS_AmbientVisSpec = 0.2 + ambientVisSpec*0.8;
    
    // use ambientVisSH to approximate shadows
    // could maybe move some of this to vertex shader?
    //lowp vec3 light1Col = U_Light1Col * smoothstep(0.35, 0.65, (VS_AmbientVisSH.w  + 3.0*dot(ambientVisDir, U_Light1Dir)));
    //lowp vec3 light2Col = U_Light2Col * smoothstep(0.35, 0.65, (VS_AmbientVisSH.w  + 3.0*dot(ambientVisDir, U_Light2Dir)));
    
    //PS_Fresnel = fresnel;
    
    //float specVis = clamp((reflectDir.y-U_SkyVis*1.15)*0.5 + 0.45, 0.0, 1.0);
    //lowp vec3 reflection = mix((1.333*0.5)*U_GroundCol, U_SkyCol, specVis);
    
    float specVis = reflectDir.y*0.5 + 0.5;
    lowp vec3 reflection = mix(groundCol, skyCol, specVis);
    
    PS_DiffuseCol = diff1*U_Light1Col + diff2*U_Light2Col + diffuseReflection; //*ambientVisDiffuse;
    PS_SpecularCol = spec1*U_Light1Col + spec2*U_Light2Col + reflection;
    
    // bake in some basic AO
    PS_DiffuseCol *= ambientVisDiffuse;
    PS_SpecularCol *= ambientVisDiffuse;
    
    // precalc fresnel so don't have to do it in fragment shader
    PS_SpecularCol *= fresnel;
    PS_DiffuseCol *= 1.0-fresnel;
    PS_DiffuseCol += subsurfaceCol;
    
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
    
    PS_TexCoord = VS_TexCoord*2.0;
    PS_TexCoordDetail = VS_TexCoord*12.0 + U_DetailOffset;
}

