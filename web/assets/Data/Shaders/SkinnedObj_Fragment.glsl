uniform sampler2D Texture_Diffuse;
uniform sampler2D Texture_Spec_Mask;
uniform sampler2D Texture_Normal_Base;
uniform sampler2D Texture_Normal_Diff;
uniform sampler2D Texture_EnvMap;
uniform sampler2D Texture_SkinDetail;

uniform lowp vec4 U_Recolour;
//uniform lowp vec3 U_AmbientCol;
uniform lowp vec3 U_Light1Col;
uniform lowp vec3 U_Light2Col;
uniform mediump vec3 U_Light1Dir; // world space
uniform mediump vec3 U_Light2Dir; // world space
uniform lowp vec3 U_SkyCol;
uniform lowp vec3 U_GroundCol;
uniform lowp vec3 U_FogCol;
uniform lowp float U_SkyVis;
uniform lowp float U_FatMuscleInterp;

// todo:
// + try storing sqrt of normal maps so compression dones't cause so many artifacts
// + maybe use uncompressed texture for normal map - results in artifacts

//varying lowp mat3 PS_TangentToWorldSpace; // need this to do normal mapping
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
    //highp vec3 normal = normalize(PS_Normal);
    //highp vec3 normal = vec3(0.0,0.0,1.0);
    highp vec3 normalBase = texture2D(Texture_Normal_Base, PS_TexCoord).rgb;
    highp vec3 normalDiff = texture2D(Texture_Normal_Diff, PS_TexCoord).rgb;
    highp vec3 normal = normalBase + (normalDiff-vec3(0.5,0.5,0.5))*U_FatMuscleInterp; //mix(normalFat, normalMuscle, U_FatMuscleInterp);
    
    /*
    lowp vec3 skinDetail = texture2D(Texture_SkinDetail, PS_TexCoordDetail).rgb;
    
    highp vec3 skinNormal = skinDetail;
    skinNormal.z = 1.0; //sqrt(1.0 - skinNormal.x*skinNormal.x - skinNormal.y*skinNormal.y);
    
    highp vec3 t = normal*vec3(2.0,2.0,2.0)+vec3(-1.0,-1.0,0.0);
    highp vec3 u = skinNormal*vec3(-2.0,-2.0,2.0)+vec3(1.0,1.0,-1.0);
    normal = normalize(t*dot(t,u) - u*t.z); // could maybe avoid normalise here?
     */
   
    normal.x = normal.x*2.0 - 1.0;
    normal.y = normal.y*2.0 - 1.0;
    
    lowp float ambientVis = PS_AmbientVisSH.w*normal.z;
    //normal.x *= abs(normal.x);
    //normal.y *= abs(normal.y);
    //normal.z = sqrt(1.0 - normal.x*normal.x - normal.y*normal.y);
    //normal = normalize(PS_TangentToWorldSpace*normal);
    normal = normalize(vec3(dot(normal,PS_TangentToWorldSpace0),dot(normal,PS_TangentToWorldSpace1),dot(normal,PS_TangentToWorldSpace2)));
    //lowp vec3 normal = texture2D(Texture_Normal, PS_TexCoord).rgb;
    mediump vec3 normCamDir = normalize(PS_CameraDir);
    //normal = normalize(normal*1.999 - 1.0); // currently unused
    
    //mediump vec2 diffuseEnvCoords = 0.331 + 0.0244 + normal.xy*0.0244;
    //lowp vec3 diffuseReflection = texture2D(Texture_EnvMap, diffuseEnvCoords).rgb;
    
    lowp float skinDiffuse = texture2D(Texture_SkinDetail, PS_TexCoordDetail).g;
    lowp vec3 diffuse = texture2D(Texture_Diffuse, PS_TexCoord).rgb;
    lowp vec2 spec_mask = texture2D(Texture_Spec_Mask, PS_TexCoord).rg;
    skinDiffuse = mix(1.0, skinDiffuse, PS_SkinDetail);
    //diffuse += spec_mask.r*U_Recolour;
    //diffuse = max(diffuse, spec_mask.r*U_Recolour);
    diffuse = mix(diffuse.r*U_Recolour.rgb, diffuse, spec_mask.r)*(U_Recolour.a*skinDiffuse);
    
    //mediump float specExponent = spec_mask.g;
    //specExponent = 1.0 + 200.0*specExponent*specExponent;
    //mediump float specNormalise = (specExponent + 8.0)*0.04; //*0.5; //*0.35
    
    mediump float fresnel = dot(normCamDir, normal);
    mediump vec3 reflectDir = normCamDir - 1.999*fresnel*normal;
    
    lowp float specularity = spec_mask.g;
    mediump float specExponent = specularity;
    //mediump float reflectionSharpness = 1.0+4.0*specExponent;
    mediump float reflectionSharpness = 0.35+4.65*specExponent*specExponent;
    
    //mediump vec2 texCoord = 0.331 + 0.1655 + reflectDir.xy*0.1655;
    mediump vec2 texCoord = 0.331 + 0.1655 + reflectDir.xy*0.15;
    //mediump float texBias = (1.0-specExponent)*5.0;
    lowp vec4 reflectionFull = texture2D(Texture_EnvMap, texCoord); //, texBias); // this is really slow, so disabled
    reflectionFull.rgb = mix(reflectionFull.rgb, U_SkyCol, 1.0-specularity); // fade to sky colour instead
    reflectionFull.a = mix(reflectionFull.a, 0.5, 1.0-specularity); // fade to grey colour instead
    
    //mediump float specularity = spec_mask.g;
    //mediump float specExponent = 150.0;
    //mediump float specNormalise = 6.32*specularity; // (specExponent + 8.0)*0.04*specularity;
    
    specExponent = 1.0 + 200.0*specExponent*specExponent;
    //specExponent = 1.0 + 300.0*specExponent*specExponent;
    mediump float specNormalise = (specExponent + 8.0)*0.04; //*0.5; //*0.35
    
    // lambert
    lowp float diff1 = max(dot(normal, U_Light1Dir), 0.0);
    lowp float diff2 = max(dot(normal, U_Light2Dir), 0.0);
    
    // phong
    mediump float spec1 = max(dot(reflectDir, U_Light1Dir), 0.0);
    spec1 = pow(spec1, specExponent)*specNormalise;
    mediump float spec2 = max(dot(reflectDir, U_Light2Dir), 0.0);
    spec2 = pow(spec2, specExponent)*specNormalise;
    
    //lowp vec3 colour = ((U_AmbientCol + diff1*U_Light1Col + diff2*U_Light2Col)*diffuse) + (spec1*U_Light1Col + spec2*U_Light2Col);
    
    fresnel = clamp(1.0 + fresnel, 0.0, 1.0);
    //mediump float fresnel = base_fresnel*base_fresnel;
    //fresnel = 1.0 + fresnel;
    fresnel *= fresnel;
    fresnel *= fresnel;
    //fresnel *= fresnel;
    fresnel = 0.13 + (0.87*fresnel*fresnel);
    
    //lowp float diffuseVis = smoothstep(U_SkyVis-0.4, U_SkyVis+0.4, normal.y);
    //lowp float diffuseVis = smoothstep(U_SkyVis-0.1, U_SkyVis+0.7, normal.y);
    //lowp float adjSkyVis = U_SkyVis*1.4;
    //lowp float diffuseVis = clamp(smoothstep(adjSkyVis-0.7, adjSkyVis+0.2, normal.y), 0.0, 1.0);
    //lowp float diffuseVis = clamp(smoothstep(adjSkyVis-1.0, adjSkyVis+0.5, normal.y), 0.0, 1.0);
    //lowp float diffuseVis = clamp(smoothstep(adjSkyVis-1.0, adjSkyVis+0.5, normal.y*0.5 + 0.5), 0.0, 1.0);
    lowp float diffuseVis = normal.y*0.5 + 0.5;
    lowp vec3 groundCol = U_GroundCol*0.5; // darker to account for own shadow, could precalc
    lowp vec3 skyCol = mix(U_SkyCol, groundCol, U_SkyVis); // could precalc
    lowp vec3 diffuseReflection = mix(groundCol, skyCol, diffuseVis);
    
    lowp float reflectionGrey = reflectionFull.a;
    //lowp float skyVis = smoothstep(U_SkyVis-0.1, U_SkyVis+0.1, reflectDir.y);
    //lowp float adjSkyVis2 = U_SkyVis*1.1;
    //lowp float skyVis = clamp(smoothstep(adjSkyVis2-0.2, adjSkyVis2-0.1, reflectDir.y), 0.0, 1.0);
    //lowp float adjSkyVis2 = U_SkyVis*1.1;
    //lowp float blurRange = (1.1-specularity);
    //lowp float skyVis = clamp(smoothstep(adjSkyVis2-blurRange, adjSkyVis2+blurRange, reflectDir.y), 0.0, 1.0);
    //lowp float skyVis = smoothstep(clamp(adjSkyVis2-blurRange, 0.0, 1.0), clamp(adjSkyVis2+blurRange, 0.0, 1.0), reflectDir.y);
    lowp float skyVis = clamp((reflectDir.y-U_SkyVis*1.15)*reflectionSharpness + 0.45, 0.0, 1.0);
    lowp vec3 reflection = mix((1.333*reflectionGrey)*U_GroundCol, reflectionFull.rgb, skyVis);
    
    //reflection *= ambientVis;
    //diffuseReflection *= ambientVis;
    
    /*
    // very hacky
    lowp vec3 subsurface_col = U_Light1Col + U_Light2Col + diffuseReflection;
    subsurface_col.r *= 0.4; // was 0.2 etc
    subsurface_col.g *= 0.2;
    subsurface_col.b *= 0.1;
    //subsurface_col *= 1.2 - (1.0/(1.0+base_fresnel));
    subsurface_col *= 0.5 + 0.5*sqrt(base_fresnel);
     */
    
    lowp float ambientVisDiffuse = ambientVis + 2.0*dot(PS_AmbientVisSH.xyz, normal);
    lowp float ambientVisSpec = ambientVis + 3.0*dot(PS_AmbientVisSH.xyz, reflectDir);
    ambientVisSpec = 0.2 + ambientVisSpec*0.8;
    
    // use ambientVisSH to approximate shadows
    // could maybe move some of this to vertex shader?
    //lowp vec3 light1Col = U_Light1Col * smoothstep(0.35, 0.65, (ambientVis + 3.0*dot(PS_AmbientVisSH.xyz, U_Light1Dir)));
    //lowp vec3 light2Col = U_Light2Col * smoothstep(0.35, 0.65, (ambientVis + 3.0*dot(PS_AmbientVisSH.xyz, U_Light2Dir)));
    //lowp vec3 light1Col = U_Light1Col * smoothstep(0.15, 0.55, (ambientVis + 3.0*dot(PS_AmbientVisSH.xyz, U_Light1Dir)));
    //lowp vec3 light2Col = U_Light2Col * smoothstep(0.15, 0.55, (ambientVis + 3.0*dot(PS_AmbientVisSH.xyz, U_Light2Dir)));
    //lowp vec3 light1Col = U_Light1Col * smoothstep(0.15, 0.5, (ambientVis + 3.0*dot(PS_AmbientVisSH.xyz, U_Light1Dir)));
    //lowp vec3 light2Col = U_Light2Col * smoothstep(0.15, 0.5, (ambientVis + 3.0*dot(PS_AmbientVisSH.xyz, U_Light2Dir)));
    lowp vec3 light1Col = U_Light1Col * smoothstep(0.25, 0.55, (ambientVis + 3.0*dot(PS_AmbientVisSH.xyz, U_Light1Dir)));
    lowp vec3 light2Col = U_Light2Col * smoothstep(0.25, 0.55, (ambientVis + 3.0*dot(PS_AmbientVisSH.xyz, U_Light2Dir)));
    
    /*
    //lowp float light1Vis = smoothstep(0.35, 0.65, (ambientVis + 3.0*dot(PS_AmbientVisSH.xyz, U_Light1Dir)));
    //lowp float light2Vis = smoothstep(0.35, 0.65, (ambientVis + 3.0*dot(PS_AmbientVisSH.xyz, U_Light2Dir)));
    lowp float light1Vis = smoothstep(0.2, 0.5, (ambientVis + 3.0*dot(PS_AmbientVisSH.xyz, U_Light1Dir)));
    lowp float light2Vis = smoothstep(0.2, 0.5, (ambientVis + 3.0*dot(PS_AmbientVisSH.xyz, U_Light2Dir)));
    light1Vis = sqrt(light1Vis); // psuedo gamma correct
    light2Vis = sqrt(light2Vis); // psuedo gamma correct
    lowp vec3 light1Col = U_Light1Col*light1Vis;
    lowp vec3 light2Col = U_Light2Col*light2Vis;
     */
    
    lowp vec3 diffuse_col = (diff1*light1Col + diff2*light2Col + diffuseReflection*ambientVisDiffuse)*diffuse;
    lowp vec3 specular_col = spec1*light1Col + spec2*light2Col + mix(diffuse_col, reflection, ambientVisSpec);
    lowp vec3 subsurface_col = PS_SubsurfaceCol*diffuse; //PS_SubsurfaceCol*spec_mask.r*diffuse;
    lowp vec3 colour = mix(diffuse_col, specular_col, fresnel) + subsurface_col;
    
    //lowp vec3 colour = specular_col*fresnel;
    
    //colour = reflectDir*0.5 + 0.5;
    //colour = reflection;
    //colour = subsurface_col;
    //colour = 0.45*U_GroundCol;
    //colour = specular_col;
    //colour = subsurface_col;
    //colour = normal;
    //colour = normCamDir*0.5 + 0.5;
    //colour = vec3(skyVis, skyVis, skyVis);
    //colour = diffuseReflection;
    //colour = PS_CameraDir*0.5 + 0.5;
    //colour = PS_CameraDir;
    //colour = diffuseReflection*diffuse;
    //colour = vec3(fresnel, fresnel, fresnel);
    //colour = PS_SubsurfaceCol*spec_mask.r*diffuse;
    //colour = PS_SubsurfaceCol;
    //colour = vec3(ambientVisDiffuse*0.8, ambientVisDiffuse*0.8, ambientVisDiffuse*0.8);
    //colour = vec3(ambientVisSpec*0.8, ambientVisSpec*0.8, ambientVisSpec*0.8);
    //colour = PS_AmbientVisSH.xyz + 0.5;
    
    //colour = vec3(PS_AmbientVisSH.w+0.5, PS_AmbientVisSH.w+0.5, PS_AmbientVisSH.w+0.5);
    
    //colour = texture2D(Texture_SkinDetail, PS_TexCoordDetail).rgb;
    
    //colour = PS_SubsurfaceCol;
    
    //colour = vec3(diff1, diff1, diff1);
    
    gl_FragColor.rgb = mix(colour, U_FogCol, PS_Fog);
    
    //gl_FragColor.rgb = vec3(PS_CameraDir.r*0.5 + 0.5, PS_CameraDir.g*0.5 + 0.5, PS_CameraDir.b*0.5 + 0.5);
}
