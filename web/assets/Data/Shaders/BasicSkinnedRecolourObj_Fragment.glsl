uniform sampler2D Texture_Diffuse;
uniform sampler2D Texture_Mask_Metal;

uniform lowp vec3 U_FogCol;

varying lowp vec3 PS_Recolour;
varying lowp vec3 PS_SpecularCol;
varying lowp vec3 PS_DiffuseCol;
varying lowp float PS_Fog;
varying lowp float PS_Fresnel;
varying mediump vec2 PS_TexCoord;

void main(void)
{
    lowp vec3 diffuse = texture2D(Texture_Diffuse, PS_TexCoord).rgb;
    lowp vec3 mask_metal = texture2D(Texture_Mask_Metal, PS_TexCoord).rgb;
    diffuse = max(diffuse, mask_metal.r*PS_Recolour);
    
    lowp vec3 colour = mix(diffuse*PS_DiffuseCol, PS_SpecularCol, PS_Fresnel);
    
    // apply metalness
    colour = mix(colour, PS_SpecularCol*diffuse, mask_metal.b);
    
    gl_FragColor.rgb = mix(colour, U_FogCol, PS_Fog);
}
