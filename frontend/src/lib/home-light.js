// свет в форме головы мишки за новым чатом, тот же, что на первом экране лендинга (landing/src/light.mjs).
// проявляется, немного живёт, гаснет и после этого ничего не рисует
const FRAG=`precision highp float;uniform vec2 r;uniform float t;uniform vec3 m;uniform float k;uniform vec2 c;uniform float s;uniform float v;
float h(vec2 p){return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453);}
vec3 pal(float a){a=fract(a);vec3 c[6];c[0]=vec3(.20,.55,1.);c[1]=vec3(.22,.85,.95);c[2]=vec3(.42,.88,.50);c[3]=vec3(1.,.82,.36);c[4]=vec3(1.,.46,.26);c[5]=vec3(.72,.40,1.);
float x=a*6.;vec3 o=vec3(0.);for(int i=0;i<6;i++){float d=abs(x-float(i));d=min(d,6.-d);o+=c[i]*max(0.,1.-d);}return o;}
// d - расстояние до края, o - то же снаружи со сглаженной формой, g - куда смотрит край, M - где свет
vec3 rim(float d,float o,vec2 g,vec2 p,vec2 M,float a){
vec2 L=M/sqrt(dot(M,M)+.16),B=vec2(-L.x,-L.y*.4+.5*length(L));B/=sqrt(dot(B,B)+.02);float calm=1.-length(L),D=length((p-M)*vec2(.85,1.)),near=exp(-D*D*1.5);
float w=pow(max(0.,dot(g,L)*.5+.5),3.2)+calm*.22+near*.55,e=pow(max(0.,dot(g,B)*.5+.5),6.)*.6*(1.-calm);vec3 c1=pal(a),c2=pal(a+.45);float i=max(-d,0.);
if(d>0.)return c1*w*(exp(-o*2.4)*.55+exp(-o*9.)*.5+exp(-o*60.)*.6)+c2*e*(exp(-o*3.4)*.4+exp(-o*20.)*.4);
return (c1*w+c2*e)*(exp(-i*120.)*1.1+exp(-i*22.)*.16)+c1*exp(-D*D*1.6)*.02;}
float el(vec2 p,vec2 q){float a=length(p/q),b=length(p/(q*q));return a*(a-1.)/max(b,1e-4);}
float sm(float a,float b,float s){float f=max(s-abs(a-b),0.)/s;return min(a,b)-f*f*s*.25;}
float bear(vec2 p){float d=el(p,vec2(1.,p.y>0.?.852:.669));float e=.02*sin(t*9.)*smoothstep(.96,1.,sin(t*.7));
d=sm(d,el(p-vec2(-.654,.62+e),vec2(.323,.30)),.05);return sm(d,el(p-vec2(.654,.62-e*.6),vec2(.323,.30)),.05);}
void main(){vec2 u=(gl_FragCoord.xy-.5*r)/s-c,M=m.xy*.5*r/s-c,p=u+m.xy*vec2(.04,.028);
float d=bear(p);vec2 g=normalize(vec2(bear(p+vec2(.004,0.))-d,bear(p+vec2(0.,.004))-d)+1e-5);g=normalize(mix(g,normalize(p-vec2(0.,.12)),smoothstep(.0,.34,d)*.92));
float far=length((p-vec2(0.,.12))/vec2(1.04,.93))-1.,o=mix(max(d,0.),max(far,0.)+.02,smoothstep(.04,.4,d));
vec3 q=rim(d,o,g,p,M,atan(p.y,p.x)/6.2832+t*.016+m.x*.16-m.y*.10+v);
// зерно прячет полосы на тёмном, к краям панели свет сходит на нет сам
q+=(h(gl_FragCoord.xy+fract(t))-.5)*.035*smoothstep(0.,.2,length(q));q=pow(clamp(q*k,0.,1.),vec3(.9));
vec2 e=min(gl_FragCoord.xy,r-gl_FragCoord.xy)/m.z;float f=smoothstep(0.,min(240.,r.x/m.z*.20),e.x)*smoothstep(0.,min(205.,r.y/m.z*.23),e.y);
gl_FragColor=vec4(q,max(q.r,max(q.g,q.b)))*f;}`;

function engine(canvas){
  const gl=canvas.getContext('webgl',{antialias:false,alpha:true,premultipliedAlpha:true,powerPreference:'low-power'});if(!gl)return null;
  // шейдер собирается в стороне и страницу не держит: готовность спрашиваем перед каждым кадром
  const side=gl.getExtension('KHR_parallel_shader_compile'),program=gl.createProgram();
  if(!program)return null;
  for(const [type,text] of [[gl.VERTEX_SHADER,'attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}'],[gl.FRAGMENT_SHADER,FRAG]]){const shader=gl.createShader(type);if(!shader)return null;gl.shaderSource(shader,text);gl.compileShader(shader);gl.attachShader(program,shader);gl.deleteShader(shader);}
  gl.linkProgram(program);let at=null,buffer=null;
  return {
    // потеря контекста при скрытии даёт белый кадр в WebView
    release(){
      if(gl.isContextLost())return;
      gl.clearColor(0,0,0,0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(null);
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
    },
    get lost(){return gl.isContextLost();},
    // 'wait' - ещё собирается, 'fail' - не собрался, иначе кадр нарисован
    draw(w,h,time,x,y,scale,power,cx,cy,size,hue){
      if(!at){
        if(side&&!gl.getProgramParameter(program,side.COMPLETION_STATUS_KHR))return 'wait';
        if(!gl.getProgramParameter(program,gl.LINK_STATUS))return 'fail';
        gl.useProgram(program);buffer=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,buffer);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),gl.STATIC_DRAW);
        const a=gl.getAttribLocation(program,'a');gl.enableVertexAttribArray(a);gl.vertexAttribPointer(a,2,gl.FLOAT,false,0,0);
        at=Object.fromEntries(['r','t','m','k','c','s','v'].map(name=>[name,gl.getUniformLocation(program,name)]));
      }
      if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}
      gl.viewport(0,0,w,h);gl.uniform2f(at.r,w,h);gl.uniform1f(at.t,time);gl.uniform3f(at.m,x,y,scale);gl.uniform1f(at.k,power);gl.uniform2f(at.c,cx,cy);gl.uniform1f(at.s,size);gl.uniform1f(at.v,hue);gl.drawArrays(gl.TRIANGLES,0,3);return 'done';
    },
  };
}

const RISE=1050,IN=620,HOLD=1050,OUT=1130,LIFE=IN+HOLD+OUT;
const ease=value=>value*value*(3-2*value);
// как свет обходит голову, пока горит: p - доля жизни, ответ - точка в полуширинах головы от её середины
const PATHS=[
  (p,turn,side)=>{const a=turn+side*p*7;return [Math.cos(a)*.95,Math.sin(a)*.9];}, // по кругу
  (p,turn,side)=>[side*Math.sin(p*5)*.5,1.05-2.1*ease(p)], // сверху вниз
  (p,turn,side)=>[side*Math.cos(p*4)*.6,-1+2.05*ease(Math.min(1,p*1.35))], // снизу вверх, к ушам
  (p,turn,side)=>{const a=Math.PI/2+side*1.35*Math.cos(p*8.5);return [Math.cos(a),Math.sin(a)*.95];}, // от уха к уху и обратно
];
// host - слой на всю панель, place - где стоит голова: {x,y,size,rise,roam} в пикселях слоя, size - половина её ширины, rise - насколько ниже она появляется, roam - свет каждый раз идёт своим путём
export function createHomeLight(host,{place,surface=host,software=false}){
  // На WARP сразу берём бюджет уменьшенного буфера, не дожидаясь пропущенных кадров.
  // Меняется только разрешение размытого света. Геометрия, текст и SVG остаются в CSS-пикселях.
  const pixels=software?600000:2400000;
  let canvas=null,render=null,broken=false,frame=0,born=0,last=0,done=null,x=0,y=0,tx=0,ty=0,vx=0,vy=0,turn=0,mouse=0,path=-1,begin=0,side=1;
  const seed=Math.random()*4e4;
  let started=0,slowFrames=0,resolution=1;
  function ready(){
    if(broken)return false;
    if(render&&!render.lost)return true;
    canvas?.remove();canvas=document.createElement('canvas');canvas.className='home-light';canvas.setAttribute('aria-hidden','true');canvas.hidden=true;host.prepend(canvas);
    render=engine(canvas);if(!render){broken=true;canvas.remove();canvas=null;}
    return !broken;
  }
  function end(failed=false){
    cancelAnimationFrame(frame);frame=0;
    canvas?.remove();
    canvas=null;
    surface.removeEventListener('pointermove',follow);
    render?.release();
    render=null;
    const tell=done;done=null;tell?.(failed);
  }
  const follow=event=>{if(event.pointerType!=='mouse'||!canvas)return;const b=canvas.getBoundingClientRect();tx=Math.max(-1.2,Math.min(1.2,(event.clientX-b.left)/b.width*2-1));ty=Math.max(-1.2,Math.min(1.2,1-(event.clientY-b.top)/b.height*2));mouse=performance.now();};
  function step(now){
    const w=canvas.clientWidth,h=canvas.clientHeight,age=born?now-born:0;
    if(!canvas.isConnected||!w||!h||document.hidden||born&&age>=LIFE)return end();
    // на программном рендерере бережём время кадра для ввода текста и движения панелей
    if(born && now-last>42 && resolution>.5 && ++slowFrames>=3){
      resolution=Math.max(.5,resolution*.7);
      slowFrames=0;
    }
    const dt=Math.min(.05,last?(now-last)/1000:.016);last=now;
    // без мыши свет сам обходит голову, за мышью идёт мягкой пружиной
    if(!mouse||now-mouse>3200){turn+=dt*.5;tx=Math.cos(turn)*.9;ty=.35+Math.sin(turn)*.75;}
    const pull=mouse&&now-mouse<3200?5.2:1.5;for(let i=0;i<3;i++){const q=dt/3;vx+=((tx-x)*pull*pull-2*pull*vx)*q;vy+=((ty-y)*pull*pull-2*pull*vy)*q;x+=vx*q;y+=vy*q;}
    if(w&&h){
      const scale=Math.min(devicePixelRatio||1,1.25,Math.sqrt(pixels/(w*h)))*resolution,spot=place(w,h),size=spot.size*scale,roam=spot.roam&&!mouse;
      if(roam){const [px,py]=PATHS[path](age/LIFE,begin,side);x=(px*spot.size+spot.x-w/2)/(w/2);y=(py*spot.size+h/2-spot.y)/(h/2);vx=vy=0;}
      const climb=1-Math.min(1,age/RISE),low=(spot.rise||0)*climb*climb*climb*climb;
      const power=age<IN?ease(age/IN):age>IN+HOLD?1-ease((age-IN-HOLD)/OUT):1;
      const state=render.draw(Math.round(w*scale),Math.round(h*scale),(now+seed)/1000,x,y,scale,power,(spot.x-w/2)*scale/size,(h/2-spot.y-low)*scale/size,size,roam?side*age/LIFE*.75:0);
      if(state==='fail'||render.lost||(state==='wait'&&now-started>2000)){broken=state==='fail';return end(!born);}
      if(state==='done')born||=now;
    }
    frame=requestAnimationFrame(step);
  }
  return {
    // false - видеокарта не даёт рисовать: тогда остаётся прежний слой
    play(after){
      if(frame)return true;if(!ready())return false;
      done=after;started=performance.now();born=last=mouse=0;
      // два раза подряд одним путём свет не ходит
      path=(path+1+Math.floor(Math.random()*(path<0?PATHS.length:PATHS.length-1)))%PATHS.length;begin=Math.random()*6.283;side=Math.random()<.5?-1:1;turn=.9;x=tx=Math.cos(turn)*.9;y=ty=.35+Math.sin(turn)*.75;vx=vy=0;
      canvas.hidden=false;canvas.style.opacity='';surface.addEventListener('pointermove',follow,{passive:true});frame=requestAnimationFrame(step);return true;
    },
    destroy(){done=null;end();},
  };
}
