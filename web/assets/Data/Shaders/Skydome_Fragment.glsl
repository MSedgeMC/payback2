uniform sampler2D Texture0;
uniform lowp vec3 U_AddColour;

varying mediump vec2 PS_TexCoord0;

void main(void)
{
    gl_FragColor.rgb = texture2D(Texture0, PS_TexCoord0).rgb + U_AddColour;
}
