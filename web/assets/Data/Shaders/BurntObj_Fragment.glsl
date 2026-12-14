uniform sampler2D Texture_Diffuse;
uniform sampler2D Texture_Spec_Mask;
uniform sampler2D Texture_Normal;
uniform sampler2D Texture_EnvMap;

uniform lowp vec3 U_Recolour;
//uniform lowp vec3 U_AmbientCol;
uniform lowp vec3 U_Light1Col;
uniform lowp vec3 U_Light2Col;
uniform lowp vec3 U_Light1Dir; // world space
uniform lowp vec3 U_Light2Dir; // world space
uniform lowp vec3 U_SkyCol;
uniform lowp vec3 U_GroundCol;
uniform lowp vec3 U_FogCol;
uniform lowp float U_SkyVis;

// todo:
// + try storing sqrt of normal maps so compression dones't cause so many artifacts
// + maybe use uncompressed texture for normal map - results in artifacts

//varying lowp mat3 PS_TangentToWorldSpace; // need this to do normal mapping - might be ok at lowp/mediump - test
varying lowp vec3 PS_TangentToWorldSpace0;
varying lowp vec3 PS_TangentToWorldSpace1;
varying lowp vec3 PS_TangentToWorldSpace2;
varying mediump vec3 PS_CameraDir;
varying lowp float PS_FogFactor;
varying mediump vec2 PS_TexCoord;

void main(void)
{
    //highp vec3 normal = normalize(PS_Normal);
    //highp vec3 normal = vec3(0.0,0.0,1.0);
    highp vec3 normal = texture2D(Texture_Normal, PS_TexCoord).rgb;
    normal = normal*1.999 - 1.0;
    //normal.z = sqrt(1.0 - normal.x*normal.x - normal.y*normal.y);
    //normal = normalize(PS_TangentToWorldSpace*normal);
    normal = normalize(vec3(dot(normal,PS_TangentToWorldSpace0),dot(normal,PS_TangentToWorldSpace1),dot(normal,PS_TangentToWorldSpace2)));
    //lowp vec3 normal = texture2D(Texture_Normal, PS_TexCoord).rgb;
    mediump vec3 normCamDir = normalize(PS_CameraDir);
    //normal = normalize(normal*1.999 - 1.0); // currently unused
    
    //mediump vec2 diffuseEnvCoords = 0.331 + 0.0244 + normal.xy*0.0244;
    //lowp vec3 diffuseReflection = texture2D(Texture_EnvMap, diffuseEnvCoords).rgb;
    
    lowp vec3 diffuse = texture2D(Texture_Diffuse, PS_TexCoord).rgb*0.3;
    lowp vec2 spec_mask = texture2D(Texture_Spec_Mask, PS_TexCoord).rg;
    diffuse += spec_mask.r*U_Recolour;
    //diffuse = mix(diffuse, diffuse*U_Recolour, spec_mask.r);
    
    //mediump float specExponent = spec_mask.g;
    //specExponent = 1.0 + 200.0*specExponent*specExponent;
    //mediump float specNormalise = (specExponent + 8.0)*0.04; //*0.5; //*0.35
    
    mediump float fresnel = dot(normCamDir, normal);
    mediump vec3 reflectDir = normCamDir - 1.999*fresnel*normal;
    
    //mediump vec2 texCoord = 0.331 + 0.1655 + reflectDir.xy*0.1655;
    mediump vec2 texCoord = 0.331 + 0.1655 + reflectDir.xy*0.15;
    lowp vec4 reflectionFull = texture2D(Texture_EnvMap, texCoord);
    
    mediump float specularity = spec_mask.g;
    mediump float specExponent = 50.0;
    mediump float specNormalise = 2.32*specularity; // (specExponent + 8.0)*0.04*specularity;
    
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
    fresnel = 0.2 + (0.1*fresnel*fresnel);
    
    /*
    lowp float adjSkyVis = U_SkyVis*1.4;
    lowp float diffuseVis = clamp(smoothstep(adjSkyVis-0.7, adjSkyVis+0.2, normal.y), 0.0, 1.0);
    lowp vec3 diffuseReflection = mix(U_GroundCol, U_SkyCol, diffuseVis);
     */
    
    lowp float diffuseVis = normal.y*0.5 + 0.5;
    lowp vec3 groundCol = U_GroundCol*0.5; // darker to account for own shadow, could precalc
    lowp vec3 skyCol = mix(U_SkyCol, groundCol, U_SkyVis); // could precalc
    lowp vec3 diffuseReflection = mix(groundCol, skyCol, diffuseVis);

    lowp float reflectionGrey = reflectionFull.a;
    /*
    lowp float adjSkyVis2 = U_SkyVis*1.1;
    lowp float skyVis = clamp(smoothstep(adjSkyVis2-0.2, adjSkyVis2-0.1, reflectDir.y), 0.0, 1.0);
    lowp vec3 reflection = mix((1.999*reflectionGrey)*U_GroundCol, reflectionFull.rgb, skyVis);
 */
    mediump float scale = 1.0+4.0*specExponent;
    lowp float skyVis = clamp((reflectDir.y-U_SkyVis*1.15)*scale + 0.45, 0.0, 1.0);
    lowp vec3 reflection = mix((1.999*reflectionGrey)*U_GroundCol, reflectionFull.rgb*1.5, skyVis);
    
    //lowp vec3 diffuse_col = (U_AmbientCol + diff1*U_Light1Col + diff2*U_Light2Col + diffuseReflection)*diffuse;
    lowp vec3 diffuse_col = (diff1*U_Light1Col + diff2*U_Light2Col + diffuseReflection)*diffuse;
    lowp vec3 specular_col = spec1*U_Light1Col + spec2*U_Light2Col + reflection*specularity;
    lowp vec3 colour = mix(diffuse_col, specular_col, fresnel);
    
    //colour = reflectDir*0.5 + 0.5;
    //colour = reflection;
    //colour = diffuseReflection;
    //colour = U_AmbientCol;
    
    //lowp vec3 colour = normal;
    gl_FragColor.rgb = mix(colour, U_FogCol, PS_FogFactor);
}
