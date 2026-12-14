uniform sampler2D Texture_Spec_Normal;

uniform lowp vec3 U_Recolour;

varying lowp vec3 PS_TangentToWorldSpace0;
varying lowp vec3 PS_TangentToWorldSpace1;
varying lowp vec3 PS_TangentToWorldSpace2;
varying mediump vec3 PS_CameraDir;
varying lowp float PS_FogFactor;
varying mediump vec2 PS_TexCoord;

void main(void)
{
    highp vec3 normal = texture2D(Texture_Spec_Normal, PS_TexCoord).rgb;
    normal.x = normal.x*2.0 - 1.0;
    normal.y = normal.y*2.0 - 1.0;
    normal.x *= abs(normal.x);
    normal.y *= abs(normal.y);
    normal.z = sqrt(1.0 - normal.x*normal.x - normal.y*normal.y);
    normal = normalize(vec3(dot(normal,PS_TangentToWorldSpace0),dot(normal,PS_TangentToWorldSpace1),dot(normal,PS_TangentToWorldSpace2)));
    mediump vec3 normCamDir = normalize(PS_CameraDir);
    
    mediump float fresnel = dot(normCamDir, normal);
    
    fresnel = clamp(1.0 + fresnel, 0.0, 1.0);
    fresnel *= fresnel;
    fresnel *= fresnel;
    fresnel = 0.1 + (0.9*fresnel);
    
    lowp vec3 colour = fresnel*U_Recolour;
    
    gl_FragColor.rgb = colour*PS_FogFactor;
}
