uniform sampler2D Texture0;

varying lowp vec4 PS_Colour;
varying lowp vec2 PS_TexCoord0;

void main(void)
{
    gl_FragColor = PS_Colour * texture2D(Texture0, PS_TexCoord0);
}