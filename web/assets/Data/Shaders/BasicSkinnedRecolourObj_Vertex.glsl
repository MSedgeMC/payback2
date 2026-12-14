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
uniform lowp vec3 U_SkyCol;
uniform lowp vec3 U_GroundCol;
uniform lowp float U_SkyVis;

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
varying lowp vec3 PS_SpecularCol;
varying lowp vec3 PS_DiffuseCol;
varying lowp float PS_Fog;
varying lowp float PS_Fresnel;
varying mediump vec2 PS_TexCoord;

void main(void)
{
    // assumes that indices have already been premultiplied by 3 to account for 3xvec4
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
    
    vec4 MVPos = MVTransform*boneTransform*VS_Position;
    
    float dist = length(MVPos.xyz);
    
    gl_Position = PTransform * MVPos;
    
    mat4 MBoneTransform = MTransform*boneTransform;
    
    mat3 objToWorld = mat3(normalize(vec3(MBoneTransform[0][0],MBoneTransform[0][1],MBoneTransform[0][2])),
                           normalize(vec3(MBoneTransform[1][0],MBoneTransform[1][1],MBoneTransform[1][2])),
                           normalize(vec3(MBoneTransform[2][0],MBoneTransform[2][1],MBoneTransform[2][2])));
    
    vec3 worldNormal = objToWorld*vec3(VS_Normal);
    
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
    
    mediump float fresnel = dot(normCamDir, worldNormal);
    mediump vec3 reflectDir = normCamDir - 1.999*fresnel*worldNormal;
    
    //lowp float specularity = 0.133; // if change this then change fragment shader too
    //mediump float specExponent = specularity;
    //mediump float reflectionSharpness = 0.35+4.65*specExponent*specExponent;
    
    //specExponent = 1.0 + 100.0*specExponent*specExponent;
    //mediump float specNormalise = (specExponent + 8.0)*0.04;
    
    // phong
    mediump float spec1 = max(dot(reflectDir, U_Light1Dir), 0.0);
    //spec1 = pow(spec1, specExponent)*specNormalise;
    spec1 = pow(spec1, 2.769)*0.431;
    mediump float spec2 = max(dot(reflectDir, U_Light2Dir), 0.0);
    //spec2 = pow(spec2, specExponent)*specNormalise;
    spec2 = pow(spec2, 2.769)*0.431;
    
    fresnel = clamp(1.0 + fresnel, 0.0, 1.0);
    fresnel *= fresnel;
    fresnel *= fresnel;
    fresnel = 0.08 + (0.92*fresnel*fresnel);
    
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
    
    PS_Fresnel = fresnel;
    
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
    
    PS_Recolour = VS_Recolour.rgb;
    
    PS_TexCoord = VS_TexCoord*2.0;
    
    /*
    //vec3 worldTangent = objToWorld*vec3(VS_Tangent);
    //vec3 worldBitangent = objToWorld*vec3(VS_Bitangent);

    PS_CameraDir = normalize((MBoneTransform*VS_Position).xyz-U_CameraPos);
    
    PS_Fog = clamp(dist/U_FogDist, 0.0, 1.0); // was /9000.0
    //PS_FogAmbientVis.y = VS_Bone.w/255.0;
    
    vec3 ambientVisDir = objToWorld*VS_AmbientVisSH.xyz;
    PS_AmbientVisSH = vec4(ambientVisDir,VS_AmbientVisSH.w);
    
    PS_Normal = worldNormal;
    
    PS_Recolour = VS_Recolour.rgb;
    
    PS_TexCoord = VS_TexCoord*2.0;
     */
}

