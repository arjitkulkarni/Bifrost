/**
 * GLSL for the five passes. Lighting happens in linear colour and is encoded at the end; output
 * is premultiplied so the canvas composites over whatever the page has behind it.
 */

/** Uniforms every scene pass shares, so the renderer can set them in one go. */
const HEAD = `#version 300 es
precision highp float;
precision highp int;
uniform mat4 uVP;
uniform int uMode;
uniform vec3 uEye;
uniform vec3 uLight;
uniform vec3 uSky;
uniform vec3 uGround;
uniform vec3 uKey;
uniform vec3 uRim;
uniform vec3 uBg;
uniform vec3 uHot;
uniform vec4 uArea;
uniform vec2 uFog;
uniform float uPx;
`;

/** Mode 1 flattens everything along the light on to the floor: a cheap, stable shadow mask. */
const PLACE = `
vec4 place(vec3 w){
  if(uMode==1) return vec4((w.xz-uLight.xz*(w.y/uLight.y)-uArea.xy)/uArea.z,0.,1.);
  return uVP*vec4(w,1.);
}
`;

const SHADE = `
out vec4 o;
vec3 enc(vec3 c){return pow(max(c,0.),vec3(1./2.2));}
vec3 fog(vec3 c,vec3 w){
  return mix(c,uBg,smoothstep(uFog.x,uFog.y,distance(w,uEye))*.62);
}
vec3 shade(vec3 base,vec3 n,vec3 v,float gloss){
  float d=dot(n,uLight)*.5+.5;
  float s=pow(max(dot(n,normalize(uLight+v)),0.),48.)*gloss;
  float f=pow(1.-max(dot(n,v),0.),4.);
  return base*(mix(uGround,uSky,n.y*.5+.5)+uKey*d*d)+s*uKey+f*uRim;
}
`;

export const PRISM_VS = `${HEAD}
layout(location=0) in vec4 aC;
layout(location=1) in vec3 aP;
layout(location=2) in vec4 iPos;
layout(location=3) in vec4 iRot;
layout(location=4) in vec4 iHalf;
layout(location=5) in vec4 iCol;
layout(location=6) in vec4 iEdge;
out vec3 vN;out vec3 vW;out vec3 vL;out float vUp;
flat out vec4 vCol;flat out vec4 vEdge;flat out vec4 vBox;
${PLACE}
vec3 rot(vec4 q,vec3 v){return v+2.*cross(q.xyz,cross(q.xyz,v)+q.w*v);}
void main(){
  vec2 p=aC.xy*(iHalf.xz-iPos.w)+aC.zw*(iPos.w-iHalf.w*(1.-aP.x));
  vL=vec3(p.x,aP.z*(iHalf.y-iHalf.w)+iHalf.w*aP.y,p.y);
  vec3 n=vec3(aC.z*aP.x,aP.y,aC.w*aP.x);
  vUp=n.y;
  vN=rot(iRot,n);
  vW=iPos.xyz+rot(iRot,vL);
  vCol=iCol;vEdge=iEdge;vBox=vec4(iHalf.xyz,iPos.w);
  gl_Position=place(vW);
}`;

/**
 * Mode 2 is the plate material: clear sheet whose edges gather light, the way cut acrylic does,
 * with one hairline scored just inside the rim.
 */
export const PRISM_FS = `${HEAD}
in vec3 vN;in vec3 vW;in vec3 vL;in float vUp;
flat in vec4 vCol;flat in vec4 vEdge;flat in vec4 vBox;
${SHADE}
void main(){
  if(uMode==1){o=vec4(vCol.a);return;}
  vec3 n=normalize(vN),v=normalize(uEye-vW);
  if(!gl_FrontFacing)n=-n;
  vec3 base=vCol.rgb;float a=vCol.a;
  if(uMode==2){
    float side=smoothstep(.15,.95,1.-abs(vUp));
    vec2 q=abs(vL.xz)-(vBox.xz-vBox.w);
    float rim=length(max(q,0.))+min(max(q.x,q.y),0.)-vBox.w;
    float hair=1.-smoothstep(.4,1.4,abs(rim+.085)/max(fwidth(rim),1e-4));
    base=mix(base,vEdge.rgb,max(max(side,hair*.55),exp(rim*7.)*.3));
    a*=mix(mix(.74,1.,pow(1.-abs(dot(n,v)),2.)),1.25,max(side,hair*.6));
    a=min(a,1.);
  }else{
    base*=mix(.86,1.,smoothstep(-vBox.y,vBox.y,vL.y));
  }
  vec3 c=mix(shade(base,n,v,uMode==2?.5:.35),vCol.rgb*1.12,vEdge.a);
  o=vec4(enc(fog(c,vW))*a,a);
}`;

export const TUBE_VS = `${HEAD}
layout(location=0) in vec3 aT;
layout(location=1) in vec4 iA;
layout(location=2) in vec4 iB;
layout(location=3) in vec4 iCol;
layout(location=4) in vec4 iLitA;
layout(location=5) in vec4 iLitB;
layout(location=6) in vec4 iMore;
out vec3 vN;out vec3 vW;out float vT;
flat out vec4 vCol;flat out vec4 vLitA;flat out vec4 vLitB;flat out vec4 vMore;
${PLACE}
void main(){
  float t=aT.x*iMore.y;
  vec3 d=iB.xyz-iA.xyz;
  vec3 side=normalize(vec3(-d.z,0.,d.x)+vec3(1e-5,0.,0.));
  vec3 push=vec3(0.,iB.w,0.)+side*iMore.x;
  vec3 p=iA.xyz+d*t+push*4.*t*(1.-t);
  vec3 tan=normalize(d+push*4.*(1.-2.*t));
  vec3 s=normalize(abs(tan.y)>.999?vec3(1.,0.,0.):cross(tan,vec3(0.,1.,0.)));
  vec3 n=s*aT.y+cross(s,tan)*aT.z;
  float k=iLitB.w-t;
  float head=k>0.&&k<.3?pow(1.-k/.3,2.):0.;
  float r=iA.w*(1.+iMore.w*step(t,iLitA.w)+head*1.5);
  if(uMode==0) r=max(r,uPx*(uVP*vec4(p,1.)).w);
  vN=n;vT=t;vW=p+n*r;vCol=iCol;vLitA=iLitA;vLitB=iLitB;vMore=iMore;
  gl_Position=place(vW);
}`;

export const TUBE_FS = `${HEAD}
in vec3 vN;in vec3 vW;in float vT;
flat in vec4 vCol;flat in vec4 vLitA;flat in vec4 vLitB;flat in vec4 vMore;
${SHADE}
void main(){
  if(uMode==1){o=vec4(vCol.a*.8);return;}
  float lit=vLitA.w>0.?1.-smoothstep(vLitA.w-.015,vLitA.w,vT):0.;
  float a=mix(vCol.a,1.,lit);
  if(lit<.5&&vMore.z>0.&&fract(vT*vMore.z)>.5)discard;
  float k=vLitB.w-vT;
  float tail=k>0.&&k<.3?pow(1.-k/.3,2.):0.;
  vec3 base=mix(vCol.rgb,mix(vLitA.rgb,vLitB.rgb,vT),lit);
  vec3 c=shade(base,normalize(vN),normalize(uEye-vW),.15);
  c=mix(mix(c,base,lit*.45),uHot,tail);
  a=max(a,tail);
  o=vec4(enc(fog(c,vW))*a,a);
}`;

/** Flat marks on a plate: soft cast shadows (a footprint swept along the light) and rings. */
export const DECAL_VS = `${HEAD}
layout(location=0) in vec2 aQ;
layout(location=1) in vec4 iPos;
layout(location=2) in vec4 iBox;
layout(location=3) in vec4 iCol;
layout(location=4) in vec4 iCast;
out vec2 vP;out vec3 vW;
flat out vec4 vBox;flat out vec4 vCol;flat out vec4 vCast;
void main(){
  vP=aQ*(iBox.xy+abs(iCast.xy)+iBox.w*2.+iCast.z*4.);
  float c=cos(iPos.w),s=sin(iPos.w);
  vW=iPos.xyz+vec3(vP.x*c+vP.y*s,0.,vP.y*c-vP.x*s);
  vBox=iBox;vCol=iCol;vCast=iCast;
  gl_Position=uVP*vec4(vW,1.);
}`;

export const DECAL_FS = `${HEAD}
in vec2 vP;in vec3 vW;
flat in vec4 vBox;flat in vec4 vCol;flat in vec4 vCast;
${SHADE}
void main(){
  float l=dot(vCast.xy,vCast.xy);
  float t=l>0.?clamp(dot(vP,vCast.xy)/l,0.,1.):0.;
  vec2 q=abs(vP-vCast.xy*t)-(vBox.xy-vBox.z);
  float sd=length(max(q,0.))+min(max(q.x,q.y),0.)-vBox.z;
  float a;
  if(vCast.z>0.){float w=fwidth(sd);a=1.-smoothstep(vCast.z-w*.5,vCast.z+w*.5,abs(sd));}
  else{float soft=vBox.w*mix(.45,1.7,t);a=(1.-smoothstep(-soft,soft,sd))*mix(1.,.3,t);}
  a*=vCol.a;
  o=vec4(enc(fog(vCol.rgb,vW))*a,a);
}`;

/**
 * The floor: a fine grid with the blurred shadow mask on top. It dissolves with distance and
 * before the canvas edge, so the scene has no visible frame on the page.
 */
export const FLOOR_VS = `${HEAD}
layout(location=0) in vec2 aQ;
out vec2 vP;
void main(){vP=aQ*1.6;vec2 w=uArea.xy+vP*uArea.z;gl_Position=uVP*vec4(w.x,0.,w.y,1.);}`;

export const FLOOR_FS = `${HEAD}
in vec2 vP;
uniform sampler2D uMask;
uniform vec4 uLine;
uniform vec4 uShade;
uniform vec4 uLift;
uniform vec2 uView;
out vec4 o;
float grid(vec2 p){
  vec2 w=fwidth(p),g=abs(fract(p-.5)-.5)/w;
  return (1.-min(min(g.x,g.y),1.))*clamp(1.4-max(w.x,w.y)*4.,0.,1.);
}
void main(){
  vec2 p=uArea.xy+vP*uArea.z;
  vec2 edge=min(gl_FragCoord.xy,uView-gl_FragCoord.xy)/uView.y;
  float fade=(1.-smoothstep(.15,1.05,length(vP*vec2(.82,1.))))*smoothstep(0.,.2,min(edge.x,edge.y));
  float m=texture(uMask,vP*.5+.5).r*step(max(abs(vP.x),abs(vP.y)),1.);
  float line=(grid(p*2.)*.5+grid(p*.5)*.8)*uLine.a;
  vec4 c=vec4(uLift.rgb,1.)*uLift.a;
  c=mix(c,vec4(uLine.rgb,1.),line*(1.-m*.5));
  c=mix(c,vec4(uShade.rgb,1.),m*uShade.a);
  o=c*fade;
}`;

export const BLUR_VS = `#version 300 es
layout(location=0) in vec2 aQ;out vec2 vP;
void main(){vP=aQ*.5+.5;gl_Position=vec4(aQ,0.,1.);}`;

export const BLUR_FS = `#version 300 es
precision mediump float;
in vec2 vP;uniform sampler2D uMask;uniform vec2 uStep;out vec4 o;
void main(){
  float s=0.,w=0.;
  for(int i=-9;i<=9;i++){float g=exp(-float(i*i)/32.);s+=g*texture(uMask,vP+uStep*float(i)).r;w+=g;}
  o=vec4(s/w);
}`;
