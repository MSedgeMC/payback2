uniform sampler2D Texture1; // alpha and diffuse map
uniform sampler2D Texture_SpecNorm; // specular+normal map
uniform sampler2D Texture4; // env map

uniform lowp vec3 U_SkyCol;
uniform lowp vec3 U_FogCol;
uniform mediump float U_SpecScale;

varying mediump vec4 PS_CameraDir;
varying lowp vec4 PS_Light1Dir;
varying lowp vec3 PS_Light1Col;
varying lowp vec3 PS_Light2Dir;
varying lowp vec3 PS_Light2Col;
varying lowp vec3 PS_RemainingCol;
varying lowp vec3 PS_SkyDir;
//varying lowp vec2 PS_EnvMapOffset;
varying mediump vec2 PS_TexCoord0;
varying lowp float PS_FogFactor;

// todo: less normalises, as will only ever be rendered in distance

void main(void)
{
    //lowp vec4 specNormCol = texture2D(Texture2, PS_TexCoord0, -0.5);
    lowp vec4 specNormCol = texture2D(Texture_SpecNorm, PS_TexCoord0);
    
    lowp vec3 normCamDir = normalize(PS_CameraDir.xyz);
    
    lowp vec3 normal;
    normal.x = specNormCol.r*1.999 - 1.0;
    normal.y = specNormCol.g*1.999 - 1.0;
    normal.x *= abs(normal.x);
    normal.y *= abs(normal.y);
    normal.z = sqrt(1.0 - normal.x*normal.x - normal.y*normal.y);
    
    //normal = vec3(0.0, 0.0, 1.0);
    //lowp vec3 normal = normalize(normCol*1.999 - 1.0); // renormalise is necessary for decent specular
    
    lowp float specularity = min(1.0, specNormCol.b*U_SpecScale);
    
    lowp float fresnel = dot(normCamDir, normal);
    lowp vec3 reflectDir = normCamDir - 1.999*fresnel*normal;
    
    mediump float specExponent = specularity;
    
    /*
    //mediump vec2 envCoords = PS_EnvMapOffset + 0.1411 + reflectDir.xy*0.1655;
    //mediump vec2 envCoords = 0.1655 + reflectDir.xy*0.1655;
    mediump vec2 envCoords = vec2(PS_CameraDir.w,PS_Light1Dir.a) + reflectDir.xy*0.1655;
    //mediump float texBias = (1.0-specExponent*specExponent)*5.0;
    lowp vec4 reflectionFull = texture2D(Texture4, envCoords); //, texBias); // this is really slow, so disabled
    reflectionFull.rgb = mix(reflectionFull.rgb, U_SkyCol, 1.0-specularity); // fade to sky colour instead
     */
    
    //mediump vec2 envCoords = vec2(PS_CameraDir.w,PS_Light1Dir.a) + reflectDir.xy*0.1655;
    mediump vec2 envCoords = vec2(PS_CameraDir.w,PS_Light1Dir.a)+ reflectDir.xy*0.163;
    //mediump float texBias = (1.0-specExponent*specExponent)*5.0;
    lowp vec4 reflectionFull = texture2D(Texture4, envCoords); //, texBias); // this is really slow, so disabled
    //reflectionFull = mix(reflectionFull, vec4(U_SkyCol,0.5), 1.0-specularity); // fade to sky colour instead
    reflectionFull.rgb = mix(reflectionFull.rgb, U_SkyCol, 1.0-specularity); // fade to sky colour instead
    
    lowp vec3 normLight1Dir = normalize(PS_Light1Dir.xyz);
    lowp vec3 normLight2Dir = normalize(PS_Light2Dir);
    
    //lowp vec4 texCol = texture2D(Texture1, PS_TexCoord0, -0.5);
    lowp vec4 texCol = texture2D(Texture1, PS_TexCoord0);
    
    //lowp float specularity = specNormCol.a;
    
    //fresnel = clamp(1.0 + fresnel, 0.0, 1.0);
    //fresnel *= fresnel;
    //fresnel *= fresnel;
    //specularity = specularity + ((1.0-specularity)*fresnel*fresnel);
    
    
    //specExponent = 1.0 + 200.0*specExponent*specExponent;
    //specExponent = 1.0 + 150.0*specExponent*specExponent;
    specExponent = 1.0 + 350.0*specExponent*specExponent;
    mediump float specNormalise = (specExponent + 8.0)*0.04;
    
    lowp float spec1 = max(dot(reflectDir, normLight1Dir), 0.0);
    spec1 = pow(spec1, specExponent);
    lowp float spec2 = max(dot(reflectDir, normLight2Dir), 0.0);
    spec2 = pow(spec2, specExponent);
    
    lowp float diff1 = max(dot(normal, normLight1Dir), 0.0);
    lowp float diff2 = max(dot(normal, normLight2Dir), 0.0);
    lowp vec3 diffuse1 = diff1*PS_Light1Col;
    lowp vec3 diffuse2 = diff2*PS_Light2Col;
    
    lowp vec3 specular1 = (spec1*specNormalise)*PS_Light1Col;
    lowp vec3 specular2 = (spec2*specNormalise)*PS_Light2Col;
    
    mediump float skyReflectVis = dot(PS_SkyDir, reflectDir);
    //skyReflectVis = clamp((skyReflectVis*40.0)-1.5, 0.0, 1.0); // was ((skyReflectVis-0.05)*40.0)+0.5
    //skyReflectVis = clamp((skyReflectVis*40.0), 0.0, 1.0); // was ((skyReflectVis-0.05)*40.0)+0.5
    lowp float edgeSharpness = specExponent*0.2;
    //skyReflectVis = clamp((skyReflectVis+0.25)*edgeSharpness, 0.0, 1.0);
    skyReflectVis = clamp((skyReflectVis*edgeSharpness)+0.35, 0.0, 1.0);
    
    lowp float cavityVis = normal.z;
    
    mediump float skyDiffuseVis = dot(PS_SkyDir, normal);
    skyDiffuseVis = clamp((skyDiffuseVis+0.11)*2.5, 0.0, 1.0);
    //lowp vec3 diffuseReflection = U_SkyCol*(skyDiffuseVis*cavityVis);
    lowp vec3 diffuseReflection = mix(vec3(0.06,0.06,0.06), U_SkyCol, skyDiffuseVis)*cavityVis; // wrong, but helps visibility in dark areas
    
    lowp vec3 diffuseLighting = PS_RemainingCol+diffuse1+diffuse2+diffuseReflection;
    lowp vec3 diffuseCol = diffuseLighting*texCol.rgb;
    
    //lowp vec3 reflection = reflectionFull.rgb*(skyReflectVis*cavityVis);
    lowp float envReflection = mix(0.5, reflectionFull.a, specularity);
    lowp vec3 reflection = mix((0.5*envReflection*diffuseLighting)+(0.5*diffuseCol), reflectionFull.rgb, skyReflectVis)*cavityVis;
    
    lowp vec3 specularCol = specular1+specular2+reflection;
    
    //lowp vec3 colour = diffuseCol + specularCol;
    
    // energy conserving specular
    fresnel = min(1.0 + fresnel, 1.0);
    fresnel *= normal.z; // account for self reflection due to normal mapping
    //fresnel -= max(fresnel-0.98, 0.0)*50.0; // self-occlude at extreme angles
    fresnel *= fresnel;
    fresnel *= fresnel;
    fresnel *= fresnel;
    fresnel = 0.15 + (0.8*fresnel*fresnel);
    lowp vec3 colour = mix(diffuseCol, specularCol, fresnel);
    
    //colour = vec3(skyDiffuseVis+0.5, skyDiffuseVis+0.5, skyDiffuseVis+0.5);
    
    //lowp vec4 texCol = texture2D(Texture1, PS_TexCoord0);
    //lowp vec3 colour = texCol.rgb;
    //colour = vec3(skyReflectVis, skyReflectVis, skyReflectVis);
    //colour = vec3(normal.z, normal.z, normal.z);
    //colour = specular1;
    //colour = vec3(PS_Light1Dir.x*0.5 + 0.5, PS_Light1Dir.y*0.5 + 0.5, PS_Light1Dir.z*0.5 + 0.5);
    
    gl_FragColor.a = texCol.a;
    gl_FragColor.rgb = mix(colour, U_FogCol, PS_FogFactor);
}
