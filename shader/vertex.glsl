uniform float time;
uniform float triScale;
varying vec2 vUv;
varying vec3 vNormal;
attribute vec3 center;
#include noise.glsl;
float PI = 3.1415926535897932384626433832795;
void main() {
  vUv = uv;
  vNormal = normal;
  vec3 pos = position;
  pos =  (pos - center) * triScale +center;
  float noise = cnoise(vec4(pos * 0.1, time * 0.1));
  float rotation = noise * PI*.1 ;
  pos =rotate(pos,vec3(1.0,0.0,0.0),rotation);
  pos =rotate(pos,vec3(0.0,1.0,0.0),rotation);
  pos =rotate(pos,vec3(0.0,0.0,1.0),rotation);
  float scale = 1.0 + noise * 0.05;
   pos *= scale;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
}
