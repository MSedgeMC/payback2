uniform sampler2D Texture_Diffuse;
uniform sampler2D Texture_Mask_Metal;
uniform sampler2D Texture_Spec_Normal;
uniform sampler2D Texture_EnvMap;

//uniform lowp vec3 U_AmbientCol;
uniform lowp vec3 U_Light1Col;
uniform lowp vec3 U_Light2Col;
uniform mediump vec3 U_Light1Dir; // world space
uniform mediump vec3 U_Light2Dir; // world space
uniform lowp vec3 U_SkyCol;
uniform lowp vec3 U_GroundCol;
uniform lowp vec3 U_FogCol;
uniform lowp float U_SkyVis;

// todo:
// + try storing sqrt of normal maps so compression dones't cause so many artifacts
// + maybe use uncompressed texture for normal map - results in artifacts

varying lowp vec3 PS_Recolour;
//varying lowp mat3 PS_TangentToWorldSpace; // need this to do normal mapping
varying lowp vec3 PS_TangentToWorldSpace0;
varying lowp vec3 PS_TangentToWorldSpace1;
varying lowp vec3 PS_TangentToWorldSpace2;
varying lowp vec4 PS_AmbientVisSH;
varying lowp float PS_Fog;
varying mediump vec3 PS_CameraDir;
varying mediump vec2 PS_TexCoord;

void main(void)
{
    //highp vec3 normal = normalize(PS_Normal);
    //highp vec3 normal = vec3(0.0,0.0,1.0);
    lowp vec4 specNormCol = texture2D(Texture_Spec_Normal, PS_TexCoord);
    lowp vec3 normal;
    normal.x = specNormCol.r*1.999 - 1.0;
    normal.y = specNormCol.g*1.999 - 1.0;
    normal.x *= abs(normal.x);
    normal.y *= abs(normal.y);
    normal.z = sqrt(1.0 - normal.x*normal.x - normal.y*normal.y);
    //normal = vec3(0.0, 0.0, 1.0);
    //lowp vec3 normalMap = normal;
    lowp float ambientVis = PS_AmbientVisSH.w*normal.z;
    //normal = normalize(PS_TangentToWorldSpace*normal);
    normal = normalize(vec3(dot(normal,PS_TangentToWorldSpace0),dot(normal,PS_TangentToWorldSpace1),dot(normal,PS_TangentToWorldSpace2)));
    //lowp vec3 normal = texture2D(Texture_Normal, PS_TexCoord).rgb;
    mediump vec3 normCamDir = normalize(PS_CameraDir);
    //normal = normalize(normal*1.999 - 1.0); // currently unused
    
    //mediump vec2 diffuseEnvCoords = 0.331 + 0.0244 + normal.xy*0.0244;
    //lowp vec3 diffuseReflection = texture2D(Texture_EnvMap, diffuseEnvCoords).rgb;
    
    lowp vec4 textureCol = texture2D(Texture_Diffuse, PS_TexCoord);
    lowp vec3 diffuse = textureCol.rgb;
    lowp vec3 mask_metal = texture2D(Texture_Mask_Metal, PS_TexCoord).rgb;
    //diffuse = mix(diffuse, diffuse*PS_Recolour, mask_metal.r);
    diffuse = max(diffuse, mask_metal.r*PS_Recolour);
    
    //mediump float specExponent = specNormCol.b;
    //specExponent = 1.0 + 200.0*specExponent*specExponent;
    //mediump float specNormalise = (specExponent + 8.0)*0.04; //*0.5; //*0.35
    
    mediump float fresnel = dot(normCamDir, normal);
    mediump vec3 reflectDir = normCamDir - 1.999*fresnel*normal;
    
    lowp float specularity = specNormCol.b; // actually smoothness
    mediump float specExponent = specularity;
    //mediump float reflectionSharpness = 1.0+4.0*specExponent*specExponent;
    mediump float reflectionSharpness = 0.35+4.65*specExponent*specExponent;
    
    //mediump vec2 texCoord = 0.331 + 0.1655 + reflectDir.xy*0.1655;
    mediump vec2 texCoord = 0.331 + 0.1655 + reflectDir.xy*0.15;
    //mediump float texBias = (1.0-specExponent)*5.0;
    lowp vec4 reflectionFull = texture2D(Texture_EnvMap, texCoord); //, texBias); // this is really slow, so disabled
    reflectionFull.rgb = mix(reflectionFull.rgb, U_SkyCol, 1.0-specularity); // fade to sky colour instead
    reflectionFull.a = mix(reflectionFull.a, 0.4, 1.0-specularity); // fade to grey colour instead
    
    //mediump float specularity = spec_mask.g;
    //mediump float specExponent = 150.0;
    //mediump float specNormalise = 6.32*specularity; // (specExponent + 8.0)*0.04*specularity;
    
    
    /*
    roughness = 1.0-specularity
    alpha = roughness*roughness
    exponent = (2/(alpha*alpha)) - 2
    normalise = pi*alpha*alpha
     */
    /*
    highp float alpha = 1.0-specularity;
    alpha *= alpha;
    alpha *= alpha;
    specExponent = (2.0/alpha) - 2.0;
    highp float specNormalise = 3.14159*alpha;
    */
    
    //specExponent = 1.0 + 200.0*specExponent*specExponent;
    //specExponent = 1.0 + 150.0*specExponent;
    specExponent = 1.0 + 100.0*specExponent*specExponent;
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
    //fresnel = 1.0 + fresnel;
    fresnel *= fresnel;
    fresnel *= fresnel;
    fresnel = 0.08 + (0.92*fresnel*fresnel);
    //fresnel = 0.1 + (0.9*fresnel*fresnel);
    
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
    lowp vec3 reflection = mix((1.999*reflectionGrey)*U_GroundCol, reflectionFull.rgb*1.5, skyVis);
    
    //reflection *= ambientVis;
    //diffuseReflection *= ambientVis;
    
    lowp float ambientVisDiffuse = ambientVis + 1.999*dot(PS_AmbientVisSH.xyz, normal);
    lowp float ambientVisSpec = ambientVis + 3.0*dot(PS_AmbientVisSH.xyz, reflectDir);
    ambientVisSpec = 0.2 + ambientVisSpec*0.8; // bias towards less self reflection due to approximate nature of SH
    
    // use ambientVisSH to approximate shadows
    // could maybe move some of this to vertex shader?
    lowp vec3 light1Col = U_Light1Col * smoothstep(0.42, 0.58, (ambientVis + 3.0*dot(PS_AmbientVisSH.xyz, U_Light1Dir)));
    lowp vec3 light2Col = U_Light2Col * smoothstep(0.42, 0.58, (ambientVis + 3.0*dot(PS_AmbientVisSH.xyz, U_Light2Dir)));
    
    // dielectric
    lowp vec3 diffuse_col = (diff1*light1Col + diff2*light2Col + diffuseReflection*ambientVisDiffuse)*diffuse;
    lowp vec3 specular_col = spec1*light1Col + spec2*light2Col + mix(diffuse_col, reflection, ambientVisSpec);
    lowp vec3 colour = mix(diffuse_col, specular_col, fresnel);
    
    // apply metalness
    colour = mix(colour, specular_col*diffuse, mask_metal.b);
    
    /*
    //lowp vec3 diffuse_col = (U_AmbientCol + diff1*U_Light1Col + diff2*U_Light2Col + diffuseReflection)*diffuse;
    lowp vec3 diffuse_col = (diff1*U_Light1Col + diff2*U_Light2Col + diffuseReflection)*diffuse;
    lowp vec3 specular_col = spec1*U_Light1Col + spec2*U_Light2Col + reflection;
    //lowp vec3 colour = mix(diffuse_col, specular_col, fresnel);
    lowp vec3 colour = diffuse_col + specular_col*fresnel; // wrong, but looks better due to lack of self reflection on nose
    
    colour *= ambientVis; // sqrt to psuedo gamma-correct, apply to all rather than just ambient to compensate for no proper shadows
    */
     
    //colour = reflectDir*0.5 + 0.5;
    //colour = reflection;
    //colour = diffuse_col;
    //colour = 0.45*U_GroundCol;
    //colour = specular_col;
    //colour = vec3(normal.x*0.5+0.5, normal.y*0.5+0.5, normal.z*0.5+0.5); // world normals (inc normal map)
    //colour = vec3(normalMap.x*0.5+0.5, normalMap.y*0.5+0.5, normalMap.z*0.5+0.5); // normal map
    //colour = vec3(PS_TangentToWorldSpace0.z*0.5+0.5, PS_TangentToWorldSpace1.z*0.5+0.5, PS_TangentToWorldSpace2.z*0.5+0.5); // world vertex normals
    //colour = vec3(PS_TangentToWorldSpace0.x*0.5+0.5, PS_TangentToWorldSpace1.x*0.5+0.5, PS_TangentToWorldSpace2.x*0.5+0.5); // world vertex tangents
    //colour = vec3(PS_TangentToWorldSpace0.y*0.5+0.5, PS_TangentToWorldSpace1.y*0.5+0.5, PS_TangentToWorldSpace2.y*0.5+0.5); // world vertex bitangents
    //colour = normCamDir*0.5 + 0.5;
    //colour = vec3(skyVis, skyVis, skyVis);
    //colour = diffuseReflection;
    //colour = PS_CameraDir*0.5 + 0.5;
    //colour = PS_CameraDir;
    //colour = diffuseReflection*diffuse;
    //colour = vec3(fresnel, fresnel, fresnel);
    //colour = PS_Recolour;
    //colour = vec3(ambientVisDiffuse*0.8, ambientVisDiffuse*0.8, ambientVisDiffuse*0.8);
    
    //colour = vec3(diff1,diff1,diff1);

    //gl_FragColor.a = mix(textureCol.a, 1.0, fresnel);
    gl_FragColor.rgb = mix(colour, U_FogCol, PS_Fog);
    
    //gl_FragColor.rgb = vec3(PS_CameraDir.r*0.5 + 0.5, PS_CameraDir.g*0.5 + 0.5, PS_CameraDir.b*0.5 + 0.5);
}
