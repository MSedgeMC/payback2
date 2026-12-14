uniform sampler2D Texture_Diffuse;
uniform sampler2D Texture_Spec_Mask;
uniform sampler2D Texture_SkinDetail;

uniform lowp vec4 U_Recolour;
uniform lowp vec3 U_FogCol;

varying lowp vec3 PS_DiffuseCol;
varying lowp vec3 PS_SpecularCol;
varying lowp float PS_Fog;
varying lowp float PS_SkinDetail;
varying mediump vec2 PS_TexCoord;
varying mediump vec2 PS_TexCoordDetail;

void main(void)
{
    lowp float skinDiffuse = texture2D(Texture_SkinDetail, PS_TexCoordDetail).g;
    lowp vec3 diffuse = texture2D(Texture_Diffuse, PS_TexCoord).rgb;
    lowp float mask = texture2D(Texture_Spec_Mask, PS_TexCoord).r;
    skinDiffuse = mix(1.0, skinDiffuse, PS_SkinDetail);
    diffuse = mix(diffuse.r*U_Recolour.rgb, diffuse, mask)*(U_Recolour.a*skinDiffuse);

    lowp vec3 colour = PS_SpecularCol + diffuse*PS_DiffuseCol; // fresnel is already baked in
    
    gl_FragColor.rgb = mix(colour, U_FogCol, PS_Fog);
}
