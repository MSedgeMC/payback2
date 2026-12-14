uniform sampler2D Texture_Diffuse;
uniform sampler2D Texture_EnvMap;

//uniform lowp vec3 U_AmbientCol;
uniform lowp vec3 U_Light1Col;
uniform lowp vec3 U_Light2Col;
uniform mediump vec3 U_Light1Dir; // world space
uniform mediump vec3 U_Light2Dir; // world space
//uniform lowp vec3 U_SkyCol;
//uniform lowp vec3 U_GroundCol;
uniform lowp vec3 U_FogCol;
//uniform lowp float U_SkyVis;
uniform lowp vec3 U_EnvCol;

// todo:
// + try storing sqrt of normal maps so compression dones't cause so many artifacts
// + maybe use uncompressed texture for normal map - results in artifacts

varying lowp vec3 PS_Recolour;
varying lowp vec3 PS_WorldNormal;
varying lowp vec3 PS_WorldTangent;
varying lowp vec3 PS_WorldBitangent;
varying lowp vec3 PS_Light1Col;
varying lowp vec3 PS_Light2Col;
varying lowp vec2 PS_AmbientVisDiffuse_Fog;
varying mediump vec3 PS_CameraDir;
varying mediump vec2 PS_TexCoord;

void main(void)
{
    lowp vec4 textureCol = texture2D(Texture_Diffuse, PS_TexCoord);
    if (textureCol.a < 0.2)
        discard;
    
    lowp vec3 normal = normalize(PS_WorldNormal);
    lowp vec3 normCamDir = normalize(PS_CameraDir);
    
    lowp float shiftTex = (textureCol.g-0.5)*1.999;
    //shiftTex = 0.0;
    
    lowp float shiftTex2 = (textureCol.b-0.5)*1.999;
    //shiftTex2 = 0.0;
    
    // aniso
    lowp vec3 rightDir = normalize(PS_WorldTangent);
    lowp vec3 anisoDir = normalize(PS_WorldBitangent);
    anisoDir += shiftTex2*rightDir;
    
    lowp vec3 h1 = normalize(U_Light1Dir-normCamDir); // or maybe +normCamDir?
    lowp vec3 h2 = normalize(U_Light2Dir-normCamDir); // or maybe +normCamDir?
    
    // specNormalise = (specExponent + 8.0)*0.04
    
    // primary specular (R), light coloured
    lowp vec3 normAnisoA = normalize(anisoDir+(shiftTex+0.5)*normal);
    lowp float HdotA1 = dot(normAnisoA, h1);
    mediump float aniso1 = sqrt(1.0 - HdotA1*HdotA1);
    lowp float spec1 = pow(aniso1, 50.0)*0.5;
    lowp float HdotA2 = dot(normAnisoA, h2);
    mediump float aniso2 = sqrt(1.0 - HdotA2*HdotA2);
    lowp float spec2 = pow(aniso2, 50.0)*0.5;
    
    // secondary specular (TRT), should be hair coloured as has gone through hair strand
    lowp vec3 normAnisoB = normalize(anisoDir+(shiftTex+0.25)*normal);
    lowp float HdotA1b = dot(normAnisoB, h1);
    lowp float aniso1b = sqrt(1.0 - HdotA1b*HdotA1b);
    lowp float spec1b = aniso1b*aniso1b*0.4; //pow(aniso1b, 2.0)*0.4;
    lowp float HdotA2b = dot(normAnisoB, h2);
    lowp float aniso2b = sqrt(1.0 - HdotA2b*HdotA2b);
    lowp float spec2b = aniso2b*aniso2b*0.4; //pow(aniso2b, 2.0)*0.4;
    
    lowp float diff1 = max(0.0, 0.25 + 0.75*dot(normal, U_Light1Dir));
    lowp float diff2 = max(0.0, 0.25 + 0.75*dot(normal, U_Light2Dir));
    
    // could precalc
    //lowp vec3 skyCol = mix(U_SkyCol, U_GroundCol, U_SkyVis);
    //lowp vec3 reflection = U_GroundCol*0.125 + skyCol*0.15;
    //reflection *= PS_AmbientVisDiffuse_Fog.x;
    
    lowp vec3 reflection = U_EnvCol*PS_AmbientVisDiffuse_Fog.x;
    
    // use ambientVisSH to approximate shadows
    // could maybe move some of this to vertex shader?
    //lowp vec3 light1Col = U_Light1Col * smoothstep(0.4, 0.6, (PS_AmbientVisSH.w + 3.0*dot(PS_AmbientVisSH.xyz, U_Light1Dir)));
    //lowp vec3 light2Col = U_Light2Col * smoothstep(0.4, 0.6, (PS_AmbientVisSH.w + 3.0*dot(PS_AmbientVisSH.xyz, U_Light2Dir)));

    
    lowp vec3 colour = diff1*spec1*PS_Light1Col + diff2*spec2*PS_Light2Col + reflection;
    colour += (diff1*spec1b*PS_Light1Col + diff2*spec2b*PS_Light2Col + reflection)*PS_Recolour;
    
     
    /*
    lowp vec3 colour = spec1*PS_Light1Col + spec2*PS_Light2Col + reflection;
    colour += (spec1b*PS_Light1Col + spec2b*PS_Light2Col + reflection)*PS_Recolour;
    */

    /*
     // backscatter - should really use thicknessSH instead of fresnel
    lowp float back1 = max(dot(normCamDir, U_Light1Dir), 0.0);
    lowp float back2 = max(dot(normCamDir, U_Light2Dir), 0.0);
    
    //back1 = pow(back1, 2.0);//*0.4;
    //back2 = pow(back2, 2.0);//*0.4;
    
    colour += (back1*U_Light1Col + back2*U_Light2Col)*fresnel;
     */
    
    colour *= textureCol.r;
    
    //colour = PS_WorldNormal*0.5 + 0.5;
    
    gl_FragColor.a = textureCol.a;
    gl_FragColor.rgb = mix(colour, U_FogCol, PS_AmbientVisDiffuse_Fog.y);
}
