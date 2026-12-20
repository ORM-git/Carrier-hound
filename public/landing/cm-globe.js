/* Owner globe (his HTML, 4 Dec). Bundles cobe 2.1.0, MIT License, Copyright (c) Shu Ding. */
function Me(e,t,r){let a=e.createShader(t);return e.shaderSource(a,r),e.compileShader(a),e.getShaderParameter(a,e.COMPILE_STATUS)?a:(e.deleteShader(a),null)}function Q(e,t,r){let a=Me(e,e.VERTEX_SHADER,t),o=Me(e,e.FRAGMENT_SHADER,r);if(!a||!o)return null;let i=e.createProgram();return e.attachShader(i,a),e.attachShader(i,o),e.linkProgram(i),e.getProgramParameter(i,e.LINK_STATUS)?(e.deleteShader(a),e.deleteShader(o),i):(e.deleteProgram(i),null)}function Z(e,t,r){let a={};for(let o of r)a[o]=e.getUniformLocation(t,o);return a}function ce(e,t,r){let a={};for(let o of r)a[o]=e.getAttribLocation(t,o);return a}function Le(e){let t={},r={},a={},o=document.createElement("style");function i(t,r,a,o){let i=t[r];i||(i=document.createElement("div"),i.style.cssText="position:absolute;width:1px;height:1px;pointer-events:none;anchor-name:"+a,e.append(i),t[r]=i),i.style.left=100*o.x+"%",i.style.top=100*o.y+"%"}return document.head.append(o),{m:function(e,r){let o={};for(let n of e){let e=n.id;if(!e)continue;let f=r(n.location);o[e]=1,i(t,e,"--cobe-"+e,f),f.visible?a["--cobe-visible-"+e]="N":delete a["--cobe-visible-"+e]}for(let e in t)o[e]||(t[e].remove(),delete t[e],delete a["--cobe-visible-"+e])},a:function(e,t){let o={};for(let n of e){let e=n.id;if(!e)continue;let f=t(n);o[e]=1,i(r,e,"--cobe-arc-"+e,f),f.visible?a["--cobe-visible-arc-"+e]="N":delete a["--cobe-visible-arc-"+e]}for(let e in r)o[e]||(r[e].remove(),delete r[e],delete a["--cobe-visible-arc-"+e])},r:function(){for(let e in t)t[e].remove();for(let e in r)r[e].remove();o.remove()},s:function(){let e="";for(let t in a)e+=t+":"+a[t]+";";let t=":root{"+e+"}";t!==o.textContent&&(o.textContent=t)}}}var{PI:B,sin:p,cos:y}=Math,ye="attribute vec2 a;void main(){gl_Position=vec4(a,0,1);}",ke="precision highp float;uniform vec2 v,x,u;uniform vec3 F,y;uniform vec4 o;uniform float m,z,A,G;uniform sampler2D B;float w;mat3 H(float a,float b){float d=cos(a),e=cos(b),f=sin(a),g=sin(b);return mat3(e,g*f,-g*d,0,d,f,g,e*-f,e*d);}float c;vec2 C(vec3 d,float n,out float I){float q=max(2.,floor(log2(2.236068*m*3.141593*(1.-d.y*d.y))*.72021)),p=9.;vec2 i=floor(pow(1.618034,q)/2.236068*vec2(1,1.618034)+.5),e=fract((i+1.)*.618034)*6.283185-3.883222,f=-2.*i,g=vec2(n,d.y/c-1.),r=floor(vec2(f.y*g.x-e.y*(g.y*m+1.),-f.x*g.x+e.x*(g.y*m+1.))/(e.x*f.y-f.x*e.y)),s;for(float j=0.;j<4.;j+=1.){vec2 t=vec2(mod(j,2.),floor(j*.5));float k=dot(i,r+t),h=c*(1.-2.*k*w);if(abs(h)>sin(c*3.141593*.5))continue;float a=abs(k),b=0.;a>=16384.?(a-=16384.,b+=.868872):0.,a>=8192.?(a-=8192.,b+=.934436):0.,a>=4096.?(a-=4096.,b+=.467218):0.,a>=2048.?(a-=2048.,b+=.733609):0.,a>=1024.?(a-=1024.,b+=.866804):0.,a>=512.?(a-=512.,b+=.433402):0.,a>=256.?(a-=256.,b+=.216701):0.,a>=128.?(a-=128.,b+=.108351):0.,a>=64.?(a-=64.,b+=.554175):0.,a>=32.?(a-=32.,b+=.777088):0.,a>=16.?(a-=16.,b+=.888544):0.,a>=8.?(a-=8.,b+=.944272):0.,a>=4.?(a-=4.,b+=.472136):0.,a>=2.?(a-=2.,b+=.236068):0.,a>=1.?(a-=1.,b+=.618034):0.;float l=sqrt(1.-h*h),D=fract(b)*sign(k)*6.283185;b=atan(d.x,d.z)+c*(mod(D-n+3.141593,6.283185)-3.141593);float E=length(d-vec3(l*sin(b),h,l*cos(b)));if(E<p)p=E,s=vec2(D,asin(h)/c);}I=p/c;return s;}void main(){w=1./m;vec2 e=1./v,b=(gl_FragCoord.xy*e*2.-1.)/z-x*vec2(1,-1)*e;b.x*=v.x*e.y;float i=dot(b,b),j=0.;vec4 p=vec4(0);c=max(1.-G,.01);float k=u.y*c;vec2 d=b/.8-vec2(0,sin(k)*(1./c-1.));float l=1.-dot(d,d)*c*c;vec3 a=vec3(d*c,sqrt(l));float f=a.z;a=a*H(k,0.);float n=atan(a.x,a.z);if(l>=0.&&abs(a.y)<=sin(c*3.141593*.5)&&abs(n)<=c*3.141593){float g;vec4 q=vec4(0);vec2 h=C(a,mod(u.x-n/c+4.712389,6.283185)-3.141593,g);float r=max(texture2D(B,vec2(.5-h.x/6.283185,-(h.y/3.141593+.5))).x,A),s=r*smoothstep(8e-3,0.,g)*pow(f,o.y)*o.x;q+=vec4(F*(mix((1.-s)*pow(f,.4),s,o.z)+.1)+pow(1.-f,4.)*y,1),p+=q*(1.+o.w)*.5;}else if(i>.64){float t=sqrt(.2/(i-.64));j=smoothstep(.5,1.,t/(t+1.))*c;}gl_FragColor=p+vec4(j*y,j);}",De="varying vec2 p;varying vec3 g;varying float h;attribute vec2 q;attribute vec3 u,D;attribute float v,E;uniform vec2 d,w;uniform float i,x,j,y,z;void main(){float b=max(1.-z,.01),e=.8/b,k=x*b,l=cos(i),m=sin(i),r=cos(k),n=sin(k);vec3 a=u;float f=b*asin(a.y),o=b*atan(l*a.x+m*a.z,l*a.z-m*a.x);vec3 c=vec3(cos(f)*sin(o),sin(f),cos(f)*cos(o))*(e+y);vec2 s=vec2(c.x,r*c.y-n*(c.z+.8-e));if(n*c.y+r*c.z<0.&&length(s-vec2(0,n*(e-.8)))<e){gl_Position=vec4(2,2,0,1);return;}float A=d.y/d.x;vec2 F=(s+q*v*2.)*vec2(A,1)*j+w*vec2(1,-1)*j/d;gl_Position=vec4(F,0,1),p=q,g=D,h=E;}",Ue="precision highp float;varying vec2 p;varying vec3 g;varying float h;uniform vec3 C;void main(){if(length(p)>.25)discard;vec3 a=h>.5?g:C;gl_FragColor=vec4(a,1);}",we="varying vec3 l;varying float m,y,z,h;attribute vec3 i,n,T;attribute float D,E,U;attribute vec2 o,p;uniform vec2 j,F;uniform float G,H,k,I,V;mat3 J(float a,float b){float c=cos(a),d=cos(b),e=sin(a),f=sin(b);return mat3(d,f*e,-f*c,0,c,e,f,d*-e,d*c);}vec3 q(vec3 c,vec3 d,vec3 e,float a){float b=1.-a;return b*b*c+2.*b*a*d+a*a*e;}float g,A,r,B;vec3 s(vec3 a){float d=length(a),f=.8/g;h=B+mod(atan(a.x,a.z)-B+3.141593,6.283186)-3.141593;float b=g*asin(clamp(a.y/d,-1.,1.)),e=g*h;vec3 c=vec3(cos(b)*sin(e),sin(b),cos(b)*cos(e))*(f+d-.8);return vec3(c.x,A*c.y-r*(c.z+.8-f),r*c.y+A*c.z);}void main(){mat3 a=J(0.,G);g=max(1.-V,.01);float K=H*g;A=cos(K),r=sin(K);float d=.8+I;vec3 e=i*d,f=n*d,t=i+n;float u=length(t);vec3 L=u>1e-3?t/u:vec3(0,1,0),v=L*(.8+D),M=a*i;B=atan(M.x,M.z);float w=mix(p.x,p.y,o.x);vec3 N=s(a*q(e,v,f,w+1e-3)),b=s(a*q(e,v,f,w));vec2 c=N.xy-b.xy;float x=length(c);vec2 O=x>0.?vec2(-c.y,c.x)/x:vec2(1,0);float P=j.x/j.y;vec2 Q=b.xy*vec2(1./P,1)*k+F*vec2(1,-1)*k/j,W=Q+O*E*o.y*k;gl_Position=vec4(W,0,1),l=T,m=U,y=b.z,z=length(b.xy-vec2(0,r*(.8/g-.8)))*g/.8,h=g<.5?abs(h)/3.141593:0.;}",Ie="precision highp float;varying vec3 l;varying float m,y,z,h;uniform vec3 S;void main(){if(y<0.&&z<1.)discard;if(h>1.)discard;vec3 a=m>.5?l:S;gl_FragColor=vec4(a,1);}",k=.8,_=void 0;function K([e,t]){let r=e*B/180,a=t*B/180-B,o=y(r);return[-o*y(a),p(r),o*p(a)]}var Xe=(e,t)=>{let r={alpha:!0,stencil:!1,antialias:!0,depth:!1,preserveDrawingBuffer:!1,...t.context},a=e.getContext("webgl2",r),o=!!a;if(a||(a=e.getContext("webgl",r)),!a)return{destroy:()=>{},update:()=>{}};let i=o?null:a.getExtension("ANGLE_instanced_arrays"),n=t.devicePixelRatio||1;e.width=t.width*n,e.height=t.height*n;let f=t.phi||0,l=t.theta||0,c=t.markers||[],s=t.arcs||[],u=t.mapSamples||1e4,v=t.mapBrightness||1,d=t.mapBaseBrightness||0,A=t.baseColor||[1,1,1],h=t.markerColor||[1,.5,0],m=t.glowColor||[1,1,1],g=t.arcColor||[.3,.6,1],b=t.arcWidth??1,E=t.arcHeight??.2,x=t.diffuse||1,R=t.dark||0,T=t.opacity??1,D=t.offset||[0,0],w=t.scale||1,F=t.markerElevation??.05,U=t.flatten||0,S=Q(a,ye,ke),N=Q(a,De,Ue),C=Q(a,we,Ie);if(!S)return{destroy:()=>{},update:()=>{}};let I=a.createBuffer();a.bindBuffer(a.ARRAY_BUFFER,I),a.bufferData(a.ARRAY_BUFFER,new Float32Array([-1,-1,1,-1,-1,1,-1,1,1,-1,1,1]),a.STATIC_DRAW);let G=a.createBuffer();a.bindBuffer(a.ARRAY_BUFFER,G);let L=[];for(let e=0;e<=32;e++){let t=e/32;L.push(t,-1,t,1)}a.bufferData(a.ARRAY_BUFFER,new Float32Array(L),a.STATIC_DRAW);let P=a.createBuffer(),M=a.createBuffer(),z=Z(a,S,["v","u","m","z","x","F","y","o","A","B","G"]),q=Z(a,N,["i","x","d","j","w","C","y","z"]),X=ce(a,N,["q","u","v","D","E"]),Y=Z(a,C,["G","H","j","k","F","S","I","V"]),j=ce(a,C,["o","i","n","D","E","T","U","p"]),H=a.getAttribLocation(S,"a"),V=a.createTexture();a.bindTexture(a.TEXTURE_2D,V),a.texImage2D(a.TEXTURE_2D,0,a.RGB,1,1,0,a.RGB,a.UNSIGNED_BYTE,new Uint8Array([0,0,0])),a.texParameteri(a.TEXTURE_2D,a.TEXTURE_MIN_FILTER,a.NEAREST),a.texParameteri(a.TEXTURE_2D,a.TEXTURE_MAG_FILTER,a.NEAREST);let W=new Image;function J({progress:e}){return e?.length?e:[0,e??1]}W.onload=()=>{a.bindTexture(a.TEXTURE_2D,V),a.texImage2D(a.TEXTURE_2D,0,a.RGB,a.RGB,a.UNSIGNED_BYTE,W),a.generateMipmap(a.TEXTURE_2D),a.texParameteri(a.TEXTURE_2D,a.TEXTURE_MIN_FILTER,a.NEAREST),a.texParameteri(a.TEXTURE_2D,a.TEXTURE_MAG_FILTER,a.NEAREST),a.activeTexture(a.TEXTURE0),a.bindTexture(a.TEXTURE_2D,V),fe({})},W.src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAQAAAACAAQAAAADMzoqnAAAEDElEQVR42tTUMWzdRBzH8a+fQ5yhxGWiCNQ3diRslYrq7EsHdhH2gVYdYAB8AcSEKPuSrmzdVeldYIiYsouhrkDNglqnQfSquP4hy+d7Z+c1GVjgu9RqP/3f+d69hy7oPwg2C3X99FrQwAwwolgNLKii6+bu68CX9FVT8I0Hl4F3DImyMWi51oMuRyoZvio9OJYkkwSQWN6XzP2rA3gsSSdbnaIr444k1bnlGSpkOJQk13lggwz1nZoUl6vRkQctkAmuvpCvxBXyNYUcMNfLPQUg2nkEDFDolaJoS/lc0dKAynsjsJH1Dw9v1fOahsT/D18LRf+w8ZHNKyB7qVEDaGjILJCPQFHB/M+PJTnaHWwHnJY114E3qrR7RDXApbW61JDjNpD8mEiSKXuQ3lGoSmpgDUpJdekANtN9hUxSQddc6k4H4LNUy+rE9iCX1EimA/EpNYnpgT8rusfFCNDXj33Z8aSMwN/4EkkL/WKHYUce/MWQpHvat8OwXQ/+iMGpnB/2ai951AMbL/GbdvrHhdu758EPMVBDV/HrYZ0dqG9zBSh/vvvi4PfhowhJUt2Dr99dyIP6yghUPeCtPQ/qnSUow5Zvzj7Z04m62q2tAIoANhQOs/mgHgHjP1jwwF2zAeSSBrpvhgmbhDKpGXZz8lx97RqhdenhAEIty1LV68sX1rMzICmrdS8llUfqaohaVLMlWPQ33xH1qIou3+J0V5KeE3WrWg/vq0ey3Ygn9KUGyKrUBnDYgVIGn6UDdieAZ7LzpliusN2BY7sZwJFM7uZPiEtk1gI4EXk1r9eJKwxL0JDbt90YpG4JTmtykzVjQARkyUzapIy6vgQtZGb2BZa4K8WD8DV2pGZ2PWFULhe+xjXp9uxysk3cuhog8QCbklhGlQr3oQKbmK0zoAJu5D3gTfs5U1DjF7HApq0ZpyUwQLY/AYm/Qqm/jOnByX3iwj+obQCSg5P1KZCJACdP053JEnLRUhw/vdFOJzTRZtnJ0HRCG70u70Hx4DyQGwpD1BSAvWQnoAEo5BjaGR+13Bik3xJXeFDKbfkr8v1KILnbfuZ3xM2l2gO/Sx0SlwXwuAeJBDNCqQel9qvhLwyMQNWD3WpY064ChXbtsOtqbQys/6XsQSnVjEDLaMIUZGo8mBztFMzb1wJ3EfD3oAlnPwVV/6e7CNQD2B2/RS7bg+3wk7KYAKbNKy5fBDYi0DAtM2xGvGZFl0bzpiWWrQjYs8Bwm1Aeg5CNJrCi1ETAcH7FhYALuvqvQW44v9Twf8hwfjlxmWXah0TN8urKnFGJi++OujQGDb5UOu5BS1Th/EqZltVngCbZMNWoAXKF4hGf6q4kBxQrgcKOEk0DmMtXhcdQC7b4Z8R0aUcVAACmec3sn2VLEQAAAABJRU5ErkJggg==";let O=0;function $(e){let t=y(f),r=p(f);return[t*e[0]+r*e[2],e[1],t*e[2]-r*e[0]]}function ee(t,r=Math.atan2(t[0],t[2])){let a=Math.max(1-U,.01),o=k/a,i=l*a,f=y(i),c=p(i),s=Math.hypot(...t),u=r+(Math.atan2(t[0],t[2])-r+3*B)%(2*B)-B,v=a*Math.asin(t[1]/s),d=a*u,A=o+s-k,h=y(v)*p(d)*A,m=p(v)*A,g=y(v)*y(d)*A,b=f*m-c*(g+k-o),E=te();return{x:(h/(e.width/e.height)*E+D[0]*E*n/e.width+1)/2,y:(-b*E+D[1]*E*n/e.height+1)/2,visible:(c*m+f*g>=0||Math.hypot(h,b-c*(o-k))>=o)&&(a>=.5||Math.abs(u)<=B)}}function te(){let t=Math.max(1-U,.01),r=e.width/e.height,a=p(Math.min(t*B,B/2))/t,o=p(t*B/2)/t;return w*Math.min(r/a,1/o)/Math.min(r,1)}function re(e){let t=K(e),r=k+F;return ee($([t[0]*r,t[1]*r,t[2]*r]))}function ae(e){let t=K(e.from),r=K(e.to),a=[t[0]+r[0],t[1]+r[1],t[2]+r[2]],o=(a[0]**2+a[1]**2+a[2]**2)**.5;if(o<.001)return null;let i=.25*(k+F)+.5*(k+E+F)/o,n=$(t),f=ee($([a[0]*i,a[1]*i,a[2]*i]),Math.atan2(n[0],n[2])),[l,c]=J(e);return f.visible&&=l<=.5&&c>=.5,f}function oe(e,t,r,n,f){e<0||(a.enableVertexAttribArray(e),a.vertexAttribPointer(e,t,a.FLOAT,!1,r,n),o?a.vertexAttribDivisor(e,f):i&&i.vertexAttribDivisorANGLE(e,f))}let ie=document.createElement("div");ie.style.cssText="position:relative;width:100%;height:100%",e.parentElement?.insertBefore(ie,e),ie.append(e);let ne=Le(ie);function fe(t){t.phi!=_&&(f=t.phi),t.theta!=_&&(l=t.theta),t.markers&&function(e){c=e;let t=new Float32Array(8*c.length);c.forEach((e,r)=>{t.set([...K(e.location),e.size,...e.color||[0,0,0],e.color?1:0],8*r)}),a.bindBuffer(a.ARRAY_BUFFER,P),a.bufferData(a.ARRAY_BUFFER,t,a.DYNAMIC_DRAW)}(t.markers),t.arcs&&function(e){s=e,O=s.length;let t=new Float32Array(14*s.length);s.forEach((e,r)=>{t.set([...K(e.from),...K(e.to),E+F,.005*b,...e.color||[0,0,0],e.color?1:0,...J(e)],14*r)}),a.bindBuffer(a.ARRAY_BUFFER,M),a.bufferData(a.ARRAY_BUFFER,t,a.DYNAMIC_DRAW)}(t.arcs),t.width&&t.height&&(e.width=t.width*n,e.height=t.height*n),t.mapSamples!=_&&(u=t.mapSamples),t.mapBrightness!=_&&(v=t.mapBrightness),t.mapBaseBrightness!=_&&(d=t.mapBaseBrightness),t.baseColor!=_&&(A=t.baseColor),t.markerColor!=_&&(h=t.markerColor),t.glowColor!=_&&(m=t.glowColor),t.arcColor!=_&&(g=t.arcColor),t.arcWidth!=_&&(b=t.arcWidth),t.arcHeight!=_&&(E=t.arcHeight),t.diffuse!=_&&(x=t.diffuse),t.dark!=_&&(R=t.dark),t.opacity!=_&&(T=t.opacity),t.offset!=_&&(D=t.offset),t.scale!=_&&(w=t.scale),t.markerElevation!=_&&(F=t.markerElevation),t.flatten!=_&&(U=t.flatten);let r=te();if(ne.m(c,re),ne.a(s,ae),ne.s(),a.viewport(0,0,e.width,e.height),a.clearColor(0,0,0,0),a.clear(a.COLOR_BUFFER_BIT),a.enable(a.BLEND),a.blendFunc(a.SRC_ALPHA,a.ONE_MINUS_SRC_ALPHA),a.useProgram(S),a.bindBuffer(a.ARRAY_BUFFER,I),a.enableVertexAttribArray(H),a.vertexAttribPointer(H,2,a.FLOAT,!1,0,0),o?a.vertexAttribDivisor(H,0):i&&i.vertexAttribDivisorANGLE(H,0),a.uniform2f(z.v,e.width,e.height),a.uniform2f(z.u,f,l),a.uniform1f(z.m,u),a.uniform1f(z.z,r),a.uniform2f(z.x,D[0]*n,D[1]*n),a.uniform3fv(z.F,A),a.uniform3fv(z.y,m),a.uniform4f(z.o,v,x,R,T),a.uniform1f(z.A,d),a.uniform1i(z.B,0),a.uniform1f(z.G,U),a.activeTexture(a.TEXTURE0),a.bindTexture(a.TEXTURE_2D,V),a.drawArrays(a.TRIANGLES,0,6),C&&O>0){a.useProgram(C),a.bindBuffer(a.ARRAY_BUFFER,G),j.o>=0&&(a.enableVertexAttribArray(j.o),a.vertexAttribPointer(j.o,2,a.FLOAT,!1,0,0),o?a.vertexAttribDivisor(j.o,0):i&&i.vertexAttribDivisorANGLE(j.o,0)),a.bindBuffer(a.ARRAY_BUFFER,M);let t=56;if(oe(j.i,3,t,0,1),oe(j.n,3,t,12,1),oe(j.D,1,t,24,1),oe(j.E,1,t,28,1),oe(j.T,3,t,32,1),oe(j.U,1,t,44,1),oe(j.p,2,t,48,1),a.uniform1f(Y.G,f),a.uniform1f(Y.H,l),a.uniform2f(Y.j,e.width,e.height),a.uniform1f(Y.k,r),a.uniform2f(Y.F,D[0]*n,D[1]*n),a.uniform3fv(Y.S,g),a.uniform1f(Y.I,F),a.uniform1f(Y.V,U),o)a.drawArraysInstanced(a.TRIANGLE_STRIP,0,66,O);else if(i)i.drawArraysInstancedANGLE(a.TRIANGLE_STRIP,0,66,O);else for(let e=0;e<O;e++)a.drawArrays(a.TRIANGLE_STRIP,0,66)}if(N&&c.length>0){a.useProgram(N),a.bindBuffer(a.ARRAY_BUFFER,I),X.q>=0&&(a.enableVertexAttribArray(X.q),a.vertexAttribPointer(X.q,2,a.FLOAT,!1,0,0),o?a.vertexAttribDivisor(X.q,0):i&&i.vertexAttribDivisorANGLE(X.q,0)),a.bindBuffer(a.ARRAY_BUFFER,P);let t=32;oe(X.u,3,t,0,1),oe(X.v,1,t,12,1),oe(X.D,3,t,16,1),oe(X.E,1,t,28,1),a.uniform1f(q.i,f),a.uniform1f(q.x,l),a.uniform2f(q.d,e.width,e.height),a.uniform1f(q.j,r),a.uniform2f(q.w,D[0]*n,D[1]*n),a.uniform3fv(q.C,h),a.uniform1f(q.y,F),a.uniform1f(q.z,U),function(e){if(o)a.drawArraysInstanced(a.TRIANGLES,0,6,e);else if(i)i.drawArraysInstancedANGLE(a.TRIANGLES,0,6,e);else for(let t=0;t<e;t++)a.drawArrays(a.TRIANGLES,0,6)}(c.length)}}return fe({markers:c,arcs:s}),{update:fe,destroy:()=>{W.onload=null,a.deleteTexture(V),a.deleteBuffer(I),a.deleteBuffer(G),a.deleteBuffer(P),a.deleteBuffer(M),a.deleteProgram(S),N&&a.deleteProgram(N),C&&a.deleteProgram(C),ne.r()}}};
export function initCmGlobe(){const createGlobe=Xe,D=document,cv=D.getElementById('cmCv'),box=D.getElementById('cmPins');
/* lucide icons: code-xml, megaphone, users, chart-column */
const I={tech:'<path d="m18 16 4-4-4-4"/><path d="m6 8-4 4 4 4"/><path d="m14.5 4-5 16"/>',
 marketing:'<path d="m3 11 18-5v12L3 14v-3z"/><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6"/>',
 hr:'<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
 analysis:'<path d="M3 3v18h18"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/>'};
/* The twelve hubs, each one a TRUSTED_CITIES id from src/lib/geo/cities.ts so the number under it comes from the
   same mapping /api/radar aggregates with. A pin whose id is not in that list shows no number rather than a made-up one. */
const M=[['sf-bay','tech','San Francisco',[37.7749,-122.4194]],['blr','tech','Bengaluru',[12.9716,77.5946]],['berlin','tech','Berlin',[52.52,13.405]],
 ['nyc','marketing','New York',[40.7128,-74.006]],['london','marketing','London',[51.5074,-0.1278]],['singapore','marketing','Singapore',[1.3521,103.8198]],
 ['toronto','hr','Toronto',[43.6532,-79.3832]],['sydney','hr','Sydney',[-33.8688,151.2093]],['mumbai','hr','Mumbai',[19.076,72.8777]],
 ['sao-paulo','analysis','São Paulo',[-23.5505,-46.6333]],['paris','analysis','Paris',[48.8566,2.3522]],['tokyo','analysis','Tokyo',[35.6895,139.6917]]];
box.innerHTML=M.map(([id,c,city])=>`<div class="gp" data-c="${c}"><span class="gp-ic"><svg viewBox="0 0 24 24" fill="none" stroke="url(#cmg-${c})" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">${I[c]}</svg></span><i></i><b>${city}</b></div>`).join('');
const pins=[...box.children],reduce=matchMedia('(prefers-reduced-motion:reduce)').matches;
/* Live counts. /api/radar already aggregates public.jobs through resolveLocation/TRUSTED_CITIES and is cached at the
   edge, so the globe reuses it rather than adding a second query path. One request, after the pins and the globe are
   already on screen. If it is slow, blocked or fails, the pins keep their names and simply carry no number - a zero
   from a failed request would be a worse lie than no number. */
const counts=new Map();
function paintCounts(){pins.forEach((p,i)=>{const n=counts.get(M[i][0]);if(typeof n!=='number'||!(n>0))return;const b=p.querySelector('b');if(b)b.textContent=M[i][2]+' · '+n.toLocaleString('en-US')})}
try{fetch('/api/radar',{headers:{accept:'application/json'}}).then(r=>r.ok?r.json():null).then(d=>{if(!d||!Array.isArray(d.cities))return;for(const c of d.cities){if(c&&typeof c.totalCount==='number')counts.set(c.id,c.totalCount)}paintCounts()}).catch(()=>{})}catch(e){}
let ro=null,io=null,globe=null,phi=-.6,theta=.25,drag=null,dPhi=0,dTheta=0,anchors=null,live=false,raf=0,cs=null,frames=0,dragMoved=false;
const clampT=v=>Math.max(-.6,Math.min(.8,v));
function tick(){
 /* Main, 20 Dec 2026: the globe renders on every other frame. Its own motion is unchanged - the same .0025 per update,
    at 30 updates a second - but the page between its frames gets its 60fps back. Measured on 6d14ee70: 30fps with the
    globe in view, 60fps with it out of view, and 60fps again with its canvas hidden while the loop kept running. */
 /* The advance stays OUTSIDE the gate: gating it too would halve the globe's own speed, which looks like a fix and is
    worse. One .0025 per frame as before; the render below happens on every other frame and draws two frames' worth. */
 if(!reduce&&!drag)phi+=.0025;
 if((frames=(frames+1)%2)===0){
  globe.update({phi:phi+dPhi,theta:clampT(theta+dTheta)});
  /* cobe drops one 1px anchor per marker next to the canvas; follow them (works with or without CSS anchor positioning) */
  if(!anchors){const a=[...cv.parentElement.children].filter(e=>e!==cv&&e.tagName==='DIV');if(a.length===M.length)anchors=a}
  if(anchors){
   /* One computed-style object, cached and dropped on resize: asking for it every frame is a style recalculation every
      frame. The marker visibility is read into an array first and written after, so the loop never interleaves a read
      with a write (each of those forces the recalc again). */
   const root=cs||(cs=getComputedStyle(D.documentElement)),on=[];
   for(let i=0;i<pins.length;i+=1)on[i]=root.getPropertyValue('--cobe-visible-'+M[i][0])!=='';
   for(let i=0;i<pins.length;i+=1){const p=pins[i],a=anchors[i],edge=Math.hypot(parseFloat(a.style.left)-50,parseFloat(a.style.top)-50)/50;
    p.style.left=a.style.left;p.style.top=a.style.top;p.classList.toggle('on',on[i]&&edge<.7)}
  }
 }
 raf=live?requestAnimationFrame(tick):0}
function start(){const w=cv.offsetWidth;if(!w)return;
 globe=createGlobe(cv,{devicePixelRatio:Math.min(devicePixelRatio||1,2),width:w,height:w,phi,theta,dark:0,diffuse:1.4,mapSamples:16000,mapBrightness:7,mapBaseBrightness:.02,
  baseColor:[.86,.9,1],markerColor:[.11,.25,.73],glowColor:[.93,.95,1],markerElevation:.05,markers:M.map(([id,,,location])=>({id,location,size:.035})),arcs:[],opacity:.9});
 requestAnimationFrame(()=>cv.classList.add('ready'));
 ro=new ResizeObserver(()=>{const s=cv.offsetWidth;if(s)globe.update({width:s,height:s});cs=null}).observe(cv)}
io=new IntersectionObserver(es=>{live=es[0].isIntersecting;if(live){if(!globe)start();if(globe&&!raf)raf=requestAnimationFrame(tick)}},{rootMargin:'200px'});io.observe(cv);
cv.addEventListener('pointerdown',e=>{drag={x:e.clientX,y:e.clientY};dragMoved=false;cv.classList.add('drag');cv.setPointerCapture(e.pointerId)});
cv.addEventListener('pointermove',e=>{if(!drag)return;if(Math.hypot(e.clientX-drag.x,e.clientY-drag.y)>6)dragMoved=true;dPhi=(e.clientX-drag.x)/220;dTheta=(e.clientY-drag.y)/700});
for(const n of ['pointerup','pointercancel'])cv.addEventListener(n,()=>{if(!drag)return;phi+=dPhi;theta=clampT(theta+dTheta);dPhi=dTheta=0;drag=null;cv.classList.remove('drag')});
/* Owner item 7 (20 Dec 2026): the copy says "tap to see every live open role there", so a tap opens that city's roles.
   The marker anchors are cobe's own 1px divs, one per hub, carrying the marker's screen position as a percentage of the
   canvas - the same values the pins are placed from. A tap picks the nearest one that is on the visible side of the
   globe and within 9% of the canvas, so a tap on empty space still does nothing. A drag is not a tap: the pointer has
   to stay within 6px, which is why pointermove records it. Keyboard: Enter or Space opens the hub nearest the centre,
   because the canvas is focusable and a mouse-only affordance is not an affordance. */
const taps=createCityTaps({
 canvas:cv,
 getPoints:()=>anchors?anchors.map((a,i)=>({x:parseFloat(a.style.left),y:parseFloat(a.style.top),city:M[i][2],id:M[i][0]})):[],
 isVisible:p=>{const root=cs||(cs=getComputedStyle(D.documentElement));return root.getPropertyValue('--cobe-visible-'+p.id)!==''},
 hasSession:()=>/(^|;\s*)sb-[^=;]*-auth-token(\.\d+)?=/.test(D.cookie||''),
 navigate:href=>{location.href=href},
 isDragging:()=>dragMoved});
cv.addEventListener('click',taps.click);
cv.addEventListener('keydown',taps.keyDown);
cv.addEventListener('keydown',e=>{const d={ArrowLeft:-.25,ArrowRight:.25}[e.key];if(d){e.preventDefault();phi+=d}});
return ()=>{live=false;cancelAnimationFrame(raf);raf=0;if(io)io.disconnect();if(ro)ro.disconnect();if(globe&&globe.destroy)globe.destroy();globe=null}
}

/* Owner item 7, the half that can be tested without a canvas.
 *
 * The globe's own render needs a WebGL context, so a test cannot start it; the behaviour a reader gets - which hub a
 * point is on, where a tap goes, and that letting go of a drag is not a tap - is kept out of the render so it can be
 * proven directly. initCmGlobe wires these to the real canvas; nothing here touches the DOM.
 */

/** The hub under a point, or null. `points` are {x,y,city,id} in canvas percentages, `rect` the canvas box. */
export function cityAtPoint(points, rect, clientX, clientY, isVisible, radius = 9) {
  if (!points || !points.length || !rect || !rect.width || !rect.height) return null;
  const x = ((clientX - rect.left) / rect.width) * 100;
  const y = ((clientY - rect.top) / rect.height) * 100;
  let best = -1;
  let bestDistance = Infinity;
  for (let i = 0; i < points.length; i += 1) {
    const point = points[i];
    if (!point || !isFinite(point.x) || !isFinite(point.y)) continue;
    const distance = Math.hypot(point.x - x, point.y - y);
    if (distance < bestDistance) { bestDistance = distance; best = i; }
  }
  if (best < 0 || bestDistance > radius) return null;
  if (isVisible && !isVisible(points[best])) return null;
  return points[best].city;
}

/** Where a hub goes: the jobs for that city, or the sign-up form carrying that city for a reader without a session. */
export function cityHref(city, signedIn) {
  const next = "/jobs?location=" + encodeURIComponent(city);
  return signedIn ? next : "/signup?next=" + encodeURIComponent(next);
}

/**
 * The wiring: a tap opens the hub under the pointer, Enter or Space opens the one nearest the centre, and a pointer
 * that moved before it came up is a drag, not a tap - letting go of a spin must never teleport the reader.
 */
export function createCityTaps({ canvas, getPoints, isVisible, hasSession, navigate, isDragging }) {
  const open = (city) => { if (city) navigate(cityHref(city, hasSession())); };
  return {
    click(event) {
      if (isDragging && isDragging()) return;
      const rect = canvas.getBoundingClientRect();
      open(cityAtPoint(getPoints(), rect, event.clientX, event.clientY, isVisible));
    },
    keyDown(event) {
      if (event.key !== "Enter" && event.key !== " " && event.key !== "Spacebar") return;
      event.preventDefault();
      const rect = canvas.getBoundingClientRect();
      open(cityAtPoint(getPoints(), rect, rect.left + rect.width / 2, rect.top + rect.height / 2, isVisible));
    },
  };
}
