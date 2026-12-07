precision highp float;
varying vec2 coord;
uniform float phase, energy, inward, scan, light, detail;
const vec3 blue = vec3(.044,.27,.93);
const vec3 cyan = vec3(.24,.88,1.);
const vec3 violet = vec3(.52,.27,.97);

// A translucent curled sheet viewed through the front and rear of a shell.
// Vary the sheet normal with depth so overlapping folds travel independently.
vec3 sheet(vec3 p, float t, float layer, vec3 below) {
  float curl = .69*p.x + .52*p.z + .21*sin(t*.44 + 2.8*p.x + layer);
  float angle = curl + layer*1.82 + .22*sin(t*.33+layer);
  vec2 q = mat2(cos(angle),-sin(angle),sin(angle),cos(angle))*p.xy;
  float fold = q.y - (.35*sin(q.x*2.6 + 1.6*p.z + t*.42+layer)
                     + .41*q.x*q.x - .12 + inward*.12);
  float width = .08 + .17*(.5+.5*sin(3.*q.x + t*.26+layer));
  float body = exp(-abs(fold)/(fold>0.?width:width*.22));
  float edge = exp(-abs(fold)*130.);
  float directional = smoothstep(-.94,.85,q.x + .6*p.z);
  vec3 tint = mix(blue,cyan,directional);
  tint = mix(tint,violet,.68*smoothstep(-.15,.65,-q.x*p.y)*layer);
  float strength = (.16+.84*directional)*(.48+.52*abs(p.z));
  return below*(1.-body*.5) + strength*(tint*body*.89 + mix(tint,vec3(.86,.99,1.),.45)*edge*.98);
}
void main() {
  vec2 uv = coord * 1.28;
  float a = atan(uv.y,uv.x);
  float t = phase;
  float shape = .88 + (.018+.021*energy)*sin(3.*a+t*.56)
                    + .024*sin(2.*a-t*.36)+.013*cos(5.*a+t*.31);
  vec2 xy = uv / shape;
  float r = length(xy);
  float dir = .5 + .5*cos(a - .55 + .35*sin(t*.36));
  float halo = exp(-abs(r-1.)*12.) * (.018+.085*dir);
  vec3 col = vec3(.012,.027,.056) + halo*cyan;
  if (r < 1.) {
    float z = sqrt(max(0.,1.-r*r));
    vec3 base = vec3(.013,.036,.116)+blue*(.016+.048*(1.-z));
    base = sheet(vec3(xy,-z*.85),t*.76,1.,base)*.66;
    if (detail > .5) base = sheet(vec3(xy,z*.41),t*.85+.7,.75,base);
    base = sheet(vec3(xy,z),t,0.,base);
    float rim = pow(1.-z,2.6);
    float glint = exp(-abs(r-.984)*140.)*pow(dir,2.);
    base += mix(blue,cyan,dir)*(rim*(.25+dir*.8)+glint*.73);
    base += cyan*scan*.075*exp(-abs(xy.y-.69*sin(t*.6))*16.);
    col = mix(col,base,smoothstep(0.,.009,1.-r));
  }
  gl_FragColor = vec4(col * light,1.);
}
