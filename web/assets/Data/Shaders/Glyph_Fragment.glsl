varying lowp vec4 ColourOut;

varying lowp vec2 TexCoordOut;
uniform sampler2D Texture;

void main(void)
{
    gl_FragColor = ColourOut * texture2D(Texture, TexCoordOut);
}
