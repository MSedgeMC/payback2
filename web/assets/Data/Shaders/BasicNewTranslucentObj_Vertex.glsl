//uniform sampler2D Texture4; // env map

uniform mat4 PTransform; // camera->screen space
uniform mat4 MVTransform; // object->camera space
uniform mat4 MTransform; // object->world space
uniform vec3 U_CameraPos; // in world space, but maybe different scale?
uniform lowp vec3 U_Recolour;
uniform float U_FogDist;

// in object space
attribute vec4 VS_Position;
attribute vec3 VS_Normal;

varying vec3 PS_Colour;

void main(void)
{
    vec4 pos = MVTransform*VS_Position;
    float dist = length(pos.xyz);
    gl_Position = PTransform * pos;
    
    vec3 worldNormal = normalize(mat3(MTransform)*VS_Normal);
    vec3 normCamDir = normalize((MTransform*VS_Position).xyz-U_CameraPos);
    float fresnel = dot(normCamDir, worldNormal);
    fresnel = clamp(1.0 + fresnel, 0.0, 1.0);
    fresnel *= fresnel;
    fresnel *= fresnel;
    fresnel = 0.1 + (0.9*fresnel);
    
    PS_Colour = fresnel*U_Recolour*(1.0-clamp(dist/U_FogDist, 0.0, 1.0));
}
