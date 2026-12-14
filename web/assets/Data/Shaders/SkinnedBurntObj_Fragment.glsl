uniform sampler2D Texture_Diffuse;
uniform sampler2D Texture_Spec;
uniform sampler2D Texture_Normal;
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
    lowp vec3 normal = texture2D(Texture_Normal, PS_TexCoord).rgb;
    normal = normal*1.999 - 1.0;
    lowp float ambientVis = PS_AmbientVisSH.w*normal.z;
    normal = normalize(vec3(dot(normal,PS_TangentToWorldSpace0),dot(normal,PS_TangentToWorldSpace1),dot(normal,PS_TangentToWorldSpace2)));
    mediump vec3 normCamDir = normalize(PS_CameraDir);
    
    lowp vec4 textureCol = texture2D(Texture_Diffuse, PS_TexCoord);
    lowp vec3 diffuse = textureCol.rgb;
    
    mediump float fresnel = dot(normCamDir, normal);
    mediump vec3 reflectDir = normCamDir - 1.999*fresnel*normal;
    
    lowp float specularity = texture2D(Texture_Spec, PS_TexCoord).g; // actually smoothness
    mediump float specExponent = specularity;
    mediump float reflectionSharpness = 0.35+4.65*specExponent*specExponent;
    
    mediump vec2 texCoord = 0.331 + 0.1655 + reflectDir.xy*0.15;
    lowp vec4 reflectionFull = texture2D(Texture_EnvMap, texCoord); //, texBias); // this is really slow, so disabled
    reflectionFull.rgb = mix(reflectionFull.rgb, U_SkyCol, 1.0-specularity); // fade to sky colour instead
    reflectionFull.a = mix(reflectionFull.a, 0.4, 1.0-specularity); // fade to grey colour instead
    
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
    
    fresnel = clamp(1.0 + fresnel, 0.0, 1.0);
    fresnel *= fresnel;
    fresnel *= fresnel;
    fresnel = 0.06 + (0.94*fresnel*fresnel);
    
    lowp float diffuseVis = normal.y*0.5 + 0.5;
    lowp vec3 groundCol = U_GroundCol*0.5; // darker to account for own shadow, could precalc
    lowp vec3 skyCol = mix(U_SkyCol, groundCol, U_SkyVis); // could precalc
    lowp vec3 diffuseReflection = mix(groundCol, skyCol, diffuseVis);
    
    lowp float reflectionGrey = reflectionFull.a;
    lowp float skyVis = clamp((reflectDir.y-U_SkyVis*1.15)*reflectionSharpness + 0.45, 0.0, 1.0);
    lowp vec3 reflection = mix((1.999*reflectionGrey)*U_GroundCol, reflectionFull.rgb*1.5, skyVis);
    
    lowp float ambientVisDiffuse = ambientVis + 1.999*dot(PS_AmbientVisSH.xyz, normal);
    lowp float ambientVisSpec = ambientVis + 3.0*dot(PS_AmbientVisSH.xyz, reflectDir);
    ambientVisSpec = 0.2 + ambientVisSpec*0.8; // bias towards less self reflection due to approximate nature of SH
    
    // use ambientVisSH to approximate shadows
    // could maybe move some of this to vertex shader?
    lowp vec3 light1Col = U_Light1Col * smoothstep(0.42, 0.58, (ambientVis+ 3.0*dot(PS_AmbientVisSH.xyz, U_Light1Dir)));
    lowp vec3 light2Col = U_Light2Col * smoothstep(0.42, 0.58, (ambientVis + 3.0*dot(PS_AmbientVisSH.xyz, U_Light2Dir)));
    
    // dielectric
    lowp vec3 diffuse_col = (diff1*light1Col + diff2*light2Col + diffuseReflection*ambientVisDiffuse)*diffuse;
    lowp vec3 specular_col = spec1*light1Col + spec2*light2Col + mix(diffuse_col, reflection, ambientVisSpec);
    lowp vec3 colour = mix(diffuse_col, specular_col, fresnel);
    
    //colour = reflectDir*0.5 + 0.5;
    //colour = reflection;
    //colour = diffuse_col;
    //colour = 0.45*U_GroundCol;
    //colour = specular_col;
    //colour = vec3(normal.x*0.5+0.5, normal.y*0.5+0.5, normal.z*0.5+0.5);
    //colour = normCamDir*0.5 + 0.5;
    //colour = vec3(skyVis, skyVis, skyVis);
    //colour = diffuseReflection;
    //colour = PS_CameraDir*0.5 + 0.5;
    //colour = PS_CameraDir;
    //colour = diffuseReflection*diffuse;
    //colour = vec3(fresnel, fresnel, fresnel);
    //colour = PS_Recolour;
    //colour = vec3(ambientVisDiffuse*0.8, ambientVisDiffuse*0.8, ambientVisDiffuse*0.8);
    
    //gl_FragColor.a = mix(textureCol.a, 1.0, fresnel);
    gl_FragColor.rgb = mix(colour, U_FogCol, PS_Fog);
}
