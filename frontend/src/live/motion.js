'use strict';
// та же граница, что у bear в mini_app/assets/home-light.js. y здесь направлена вниз
const LiveLight = (() => {
  const {sin, cos, exp, hypot, PI, abs, min, max} = Math;
  const tau = PI * 2;
  const clamp = x => min(1, max(0, x));
  function ellipse(x, y, a, b) {
    const u = x / a, v = y / b, d = hypot(u, v);
    return d * (d - 1) / max(hypot(u / a, v / b), .0001);
  }
  function distance(x, y) {
    const head = ellipse(x, y, 1, y < 0 ? .852 : .669);
    const ear = ellipse(abs(x) - .654, y + .62, .323, .30);
    const h = max(.05 - abs(head - ear), 0);
    return min(head, ear) - h * h / .2;
  }

  // положение границы для отрезков спектра, включая выемки ушей
  const rim = Array.from({length: 192}, (_, i) => {
    const a = i * tau / 192, x = cos(a), y = sin(a);
    let lo = 0, hi = 1.5;
    for (let k = 0; k < 15; k++) {
      const r = (lo + hi) / 2;
      if (distance(x * r, y * r - .125) < 0) lo = r;
      else hi = r;
    }
    return [lo * x * 100, lo * y * 100];
  });

  // статичная геометрия и шум считаются один раз. В кадре меняется только падающий свет
  const buffers = new Map();
  function buffer(ctx, id, n, prepare, rows=n) {
    // во время речи размер меняется каждый кадр. Геометрию перевычисляем только при смене холста
    const key = id + (ctx.canvas.width < 400 && ctx.canvas.height < 260 ? '-small' : '');
    const viewport = id==='live'?n:ctx.canvas.width * 4096 + ctx.canvas.height;
    if (buffers.get(key)?.viewport !== viewport) {
      const sheet = document.createElement('canvas');
      sheet.width = sheet.height = n;
      const pen = sheet.getContext('2d');
      const pixels = pen.createImageData(n, n);
      const field = new Float32Array(n * n * 4);
      buffers.set(key, {viewport, sheet, pen, pixels, field, next:0});
    }
    const entry=buffers.get(key);
    if(entry.next<entry.field.length){
      const {field,pixels}=entry;
      const end=min(entry.next+4*n*rows,field.length);
      for (let i = entry.next; i < end; i += 4) {
        const x = ((i / 4) % n + .5) * 2 / n - 1;
        const y = (Math.floor(i / 4 / n) + .5) * 2 / n - 1;
        prepare(x, y, i, field, pixels.data, n);
      }
      entry.next=end;
    }
    return entry;
  }
  function texture(ctx, id, size, prepare, paint) {
    const n = min(640,max(80,Math.round(ctx.getTransform().a * size / 8) * 8));
    const {sheet, pen, pixels, field} = buffer(ctx,id,n,prepare);
    paint(pixels.data, field, n);
    pen.putImageData(pixels, 0, 0);
    ctx.drawImage(sheet, -size / 2, -size / 2, size, size);
  }

  const palette = [[255,104,69],[255,73,137],[170,100,255],[60,108,255],[23,202,255],[34,240,186],[255,204,73]];
  const light = new Float32Array(1024 * 4);
  function shape(x, y, i, f, px, n) {
    const d = -distance(x, y - .125);
    px[i+3] = 255 * clamp(.5 + d * n / 2);
    if (!px[i+3]) return;
    f[i] = Math.floor(512 + Math.atan2(y, x) * 1023 / tau) * 4;
    f[i+1] = exp(-max(0,d) * 4.65);
    f[i+2] = .37 * exp(-max(0,d) * 18) + .52 * exp(-max(0,d) * 110);
    f[i+3] = Math.random() - .5;
  }
  function bear(ctx, {t, amp, white, x, y}) {
    for (let a = 0; a < 1024; a++) {
      const angle = a * tau / 1024;
      const hue = (a/1024 + t*.035 + .041*sin(t*.58 + angle*3) + .18 + 1) % 1 * palette.length;
      const first = Math.floor(hue), second = (first+1) % palette.length;
      let blend = hue-first;
      blend *= blend * (3 - 2*blend);
      for (let c = 0; c < 3; c++) {
        light[4*a+c] = palette[first][c]*(1-blend) + palette[second][c]*blend;
      }
      const lobe = .5 + .5*cos(angle*3 - 1.2*t + sin(angle*2 + .76*t));
      light[4*a+3] = .52 + .42*lobe + .19*sin(2*angle+1.38*t) + .13*cos(5*angle-t) +
        .34*(x*cos(angle) + y*sin(angle)) + .44*amp;
    }
    texture(ctx, 'bear', 200, shape, (px,f) => {
      for (let i = 0; i < px.length; i+=4) {
        if (!px[i+3]) continue;
        const a = f[i], g = f[i+1], w = light[a+3], noise = f[i+3];
        const halo = max(0, g * (.21 + w*w*(.74 + amp*.39)) + noise*.065);
        const edge = f[i+2] * (.26 + .98*w);
        const v = min(1.05, halo + edge + g*.12);
        const base = white ? 255*(1-min(1,v*.84)) : 18 + 140*edge + max(0,halo-1)*121 + noise*5;
        const tint = white ? min(1,v*.93) : min(1,halo + edge*.85);
        for (let c = 0; c < 3; c++) px[i+c] = base + (light[a+c] - (white?28:0))*tint;
      }
    });
  }

  // бесшовная карта турбулентности для слоёв облаков
  let noise;
  function makeNoise() {
    noise = new Float32Array(512*512);
    for (let n = 4; n <= 256; n*=2) {
      const random = Float32Array.from({length:n*n}, () => Math.random() - .5);
      const weight = (4/n)**.83;
      for (let y=0; y<512; y++) {
        const v = y*n/512, row = Math.floor(v), v0 = row*n, v1 = (row+1)%n*n;
        const sy = (v-row)**2 * (3-2*(v-row));
        for (let x=0; x<512; x++) {
          const u = x*n/512, a = Math.floor(u), b = (a+1)%n;
          const sx = (u-a)**2 * (3-2*(u-a));
          noise[y*512+x] += weight*((random[v0+a]*(1-sx)+random[v0+b]*sx)*(1-sy) +
            (random[v1+a]*(1-sx)+random[v1+b]*sx)*sy);
        }
      }
    }
  }
  function sample(u,v) {
    const x = Math.floor(u), y = Math.floor(v), a = x&511, b = (x+1)&511;
    const c = (y&511)*512, d = ((y+1)&511)*512;
    return (noise[c+a]*(x+1-u)+noise[c+b]*(u-x))*(y+1-v) + (noise[d+a]*(x+1-u)+noise[d+b]*(u-x))*(v-y);
  }
  function sphere(x,y,i,f,px,n) {
    const r = x*x+y*y, z = Math.sqrt(max(0,1-r));
    px[i+3] = 255*clamp((1-r)*n/4+.5);
    f[i] = x/(z+.88);
    f[i+1] = y/(z+.88);
    f[i+2] = z;
    f[i+3] = Math.random()*6;
  }
  function tide(ctx,{t,amp}) {
    if (!noise) makeNoise();
    const drift = t*22, swell = sin(t*.92)*.07 - .12*amp;
    texture(ctx,'tide',194,sphere,(px,f)=>{
      for(let i=0; i<px.length; i+=4) {
        if(!px[i+3]) continue;
        const x=f[i], y=f[i+1], z=f[i+2];
        const n=sample(x*244+drift,y*335+130);
        const cloud=sample(x*360+120-drift+n*72,y*420+drift*.5+n*105);
        const wave=y+n*.28+cloud*.13+.11*sin(x*5-t*.75)+swell;
        const mist=clamp(.62-wave*3.1+cloud*.81);
        const frost=clamp(.71-abs(wave+.08)*4+n*.4+cloud*.4);
        const gleam=clamp(1.2-z*1.6)*(.62+cloud*.25);
        const glow=clamp(.55+x*.82+n*.64);
        px[i]=10+147*mist+96*frost+57*gleam+f[i+3];
        px[i+1]=65+112*glow+120*mist+77*frost+57*gleam-33*y;
        px[i+2]=239-48*y+14*glow+23*frost+f[i+3];
      }
    });
  }

  function drops(ctx,{t,amp,white}) {
    const points=Array.from({length:5}, (_,i)=>[.48*cos(t*(.51+i*.12)+i*4),.49*sin(.77*t+sin(t*.72+i)+i*3.9)]);
    texture(ctx,'drops',232,(x,y,i,f)=>{ f[i]=x; f[i+1]=y; },(px,f)=>{
      for (let i=0; i<px.length; i+=4) {
        const x=f[i], y=f[i+1];
        let field=0, heat=0;
        for (let j=0; j<5; j++) {
          const u=x-points[j][0], v=y-points[j][1];
          const near=1/(.012+u*u+v*v);
          field+=near;
          heat+=near*j;
        }
        const d=field*(.052+.014*amp)-1;
        px[i+3]=255*clamp(d*34);
        if(d<=0) continue;
        const hot=heat/field*.25, rim=128/(d*9+1);
        px[i]=253-rim*.2-(white?15:0);
        px[i+1]=44+166*hot+rim*.88;
        px[i+2]=32+140*(1-hot)**3+rim+45*y;
      }
    });
  }

  // обе стороны силуэта используют одну карту расстояний. При ответе свет пересекает границу
  const iris=[[239,148,128],[226,132,169],[161,140,238],[117,154,240],[106,205,225],[111,217,184],[243,207,144]];
  const beams=new Float32Array(1024*8);
  const reach=1.29;
  function silhouette(x,y,i,f) {
    const d=distance(x*reach,y*reach-.125);
    f[i]=Math.floor(512+Math.atan2(y,x)*1023/tau)*8;
    f[i+1]=d;
    f[i+2]=exp(-max(0,-d)*4.65);
    f[i+3]=hypot(x*reach,y*reach*1.22)-1-d;
  }
  function illumination({t,amp,x,y},fold,inside) {
    for(let i=0;i<1024;i++) {
      const a=i*tau/1024, p=i*8;
      const drift=sin(a*2+t*.94)+.58*cos(a*3-t*1.17)+.26*sin(a*5-t*.68);
      const pointer=x*cos(a)+y*sin(a);
      const hue=((i/1024 - t*.034 + drift*.041 + .12)%1+1)%1 * iris.length;
      const l=Math.floor(hue), r=(l+1)%iris.length;
      const q=hue-l, mix=q*q*(3-2*q);
      const turn=a-t*.89;
      const flare=(.5+.5*cos(turn))**5, blue=(.5+.5*cos(2*turn+2.35))**3;
      const tint=fold;
      for(let k=0;k<3;k++) {
        const color=iris[l][k]*(1-mix)+iris[r][k]*mix;
        const sky=k===0 ? 136+101*flare : k===1 ? 148+42*blue+23*flare : 231-74*flare;
        const channel=sky+(color-sky)*inside;
        const base=k===0?95:k===1?227:217;
        beams[p+k]=base+(channel-base)*tint;
      }
      beams[p+3]=.23+.58*flare+.43*blue+.07*sin(turn*3-.54);
      beams[p+4]=.86+.17*drift+.16*pointer;
      // глубина и толщина каждого наплыва расходятся по фазе, как в «Лагуне»
      beams[p+5]=.5+.225*sin(3*a+t*1.08+drift*.62)+.068*drift;
      beams[p+6]=.29+.21*cos(2*a-t*1.23)+.09*sin(4*a+t*.71);
      beams[p+7]=.51+.23*drift+.15*pointer;
    }
  }
  const shifts=new Int32Array(512);
  function prepare(c,scale,rows) {
    const n=min(shifts.length,max(160,Math.round(2*reach*100*scale/8)*8));
    return buffer(c,'live',n,silhouette,rows);
  }

  function luminous(c,frame,{fold,inside,scale,bend,roundness,haze}) {
    const {amp,white}=frame;
    const {sheet,pen,pixels,field:f}=prepare(c,scale);
    const n=sheet.width, px=pixels.data;
    illumination(frame,fold,inside);
    const inner=inside*(.89+.45*amp);
    const crossing=4*inside*(1-inside);
    const outer=1-inside;
    const step=n/(2*reach);
    const feather=.106+.019*amp;
    const warp=roundness>.001;
    if(warp) {
      for(let j=0;j<n;j++) {
        const dy=bend(((j+.5)/n*2-1)*reach)*step;
        shifts[j]=Math.round(dy)*n*4;
      }
    }
    const fog=haze*.68;
    const span=n*4;
    for(let row=0;row<px.length;row+=span) {
      for(let i=row;i<row+span;i+=4) {
        const j=warp?i-shifts[(i-row)/4]:i;
        if(j<0 || j>=px.length) { px[i+3]=0; continue; }
        const d=f[j+1]+roundness*f[j+3];
        if(d>=.28 || (d>.084 && outer<.001 && !warp) || (d<-.026 && inside<.001 && !warp)) {
          px[i+3]=0; continue;
        }
        const p=f[j], sky=beams[p+3];
        // размягчаем обе стороны кромки, чтобы свет не обрывался ровно на границе маски
        const u=clamp(.42-d/feather), v=clamp(.38+d/.047);
        const mask=u*u*(3-2*u), halo=v*v*(3-2*v);
        const k=max(d,0)*(18-5*sky);
        const glow=outer*(sky+.32*crossing)*halo;
        let gain=glow*(1-max(0,d)/.28)/(1+k*k);
        let shine=glow*.48/(1+d*d*4700);
        const g=f[j+2];
        if(mask>0 && inside>0) {
          const edge=1/(1+d*d*350);
          const depth=(g-beams[p+5])*(5.6-amp*1.2);
          const plume=beams[p+6]/(1+depth*depth);
          const flow=g*(.81+.16*amp)+g*(1-g)*beams[p+7]*(1.5+amp)+plume*.75;
          const soft=clamp((g-.046)*5.35);
          const fade=soft*soft*(3-2*soft);
          gain+=mask*(clamp((flow*beams[p+4]+edge*.16)*inner)*fade+crossing*sky*g*.25);
          shine+=inside*(.22*edge+g*(.08+.21*amp)+plume*.21)*fade;
        }
        gain+=fog*(1-.34*g)/(1+k*k);
        const value=white?.9-.16*shine:1-min(.88,shine);
        const lift=white?-14:255*(1-value);
        px[i]=beams[p]*value+lift;
        px[i+1]=beams[p+1]*value+lift;
        px[i+2]=beams[p+2]*value+lift;
        px[i+3]=255*gain;
      }
    }
    pen.putImageData(pixels,0,0);
    c.drawImage(sheet,-reach*100,-reach*100,reach*200,reach*200);
  }
  return {bear,tide,drops,rim,prepare,luminous};
})();

'use strict';
// в центре кадра одна система координат. Верхняя и нижняя кромки волны расходятся до контура мишки
const Conversation = (() => {
  const {min,max,sin,cos,PI,exp}=Math;
  const list=[{name:'Перламутр',layout:'live'}];
  function smooth(a,b,x) {
    const u=min(1,max(0,(x-a)/(b-a)));
    return u*u*(3-2*u);
  }
  const curve=(u,t,i)=>3.12*u+t*.89+i*2.22;
  function crest(u,t,strength,i) {
    const a=curve(u,t,i);
    return (11+63*strength)*(.45*sin(a)+.21*cos(a*2.24+t)+.22*(i-1)+strength*.09*sin(11*u+2.7*t));
  }

  // у гребня, рассеянного света и дымки своя ширина. Дальние хвосты плавно сходят к нулю
  const ribbon=document.createElement('canvas');
  ribbon.width=512;
  ribbon.height=240;
  const pen=ribbon.getContext('2d');
  const film=pen.createImageData(ribbon.width,ribbon.height);
  const falloff=Float32Array.from({length:2048},(_,i)=>{
    const d=(i/256)**2;
    return .36*exp(-d*5.2)+.43*exp(-d*.73)+.21*exp(-d*.089);
  });
  const ends=Float32Array.from({length:ribbon.height},(_,i)=>smooth(1,.52,Math.abs((i+.5)*2/ribbon.height-1)));
  function waves(c,{t,amp,white},wide,fold) {
    const strength=amp*(1-fold);
    const {width:w,height:h,data}=film;
    const center=[],width=[],green=[],blue=[];
    for(let j=0;j<w;j++) {
      const u=(j+.5)*2/w-1;
      const fade=cos(u*PI/2)**2;
      for(let i=0;i<3;i++) {
        const a=curve(u,t,i);
        center[i]=crest(u,t,strength,i);
        const size=.96+.12*sin(u*13+t)+.14*cos(2*a)+.06*strength*sin(u*25+t);
        width[i]=256/((3.4+11.8*strength)*size);
        const hue=i*.61+.35*cos(.71*a);
        green[i]=1-.66*max(0,hue-.75);
        blue[i]=min(1,.68+hue*.54);
      }
      for(let row=0;row<h;row++) {
        const y=((row+.5)/h-.5)*218;
        let intensity=0,g=0,b=0;
        for(let i=0;i<3;i++) {
          const delta=y-center[i];
          const d=Math.floor(Math.abs(delta)*width[i]*(delta<0?.63:1));
          if(d>=falloff.length) continue;
          const energy=falloff[d];
          intensity+=energy;
          g+=green[i]*energy;
          b+=blue[i]*energy;
        }
        const idx=(row*w+j)*4;
        if(!intensity) { data[idx+3]=0; continue; }
        const light=fade*intensity*ends[row];
        const peak=1-.86/(.86+1.55*light+.47*light*light);
        data[idx]=white?9:24+peak*65;
        data[idx+1]=g/intensity*(white?161:247)+10*peak;
        data[idx+2]=b/intensity*(white?197:245)+20*peak;
        data[idx+3]=255*peak;
      }
    }
    pen.putImageData(film,0,0);
    c.save();
    c.globalAlpha*=1-smooth(.11,.6,fold);
    c.transform(1,0,-.17,1,0,0);
    c.drawImage(ribbon,-wide,-109,2*wide,218);
    c.restore();
  }

  // при перебивании движемся к новой цели из текущей точки, не сбрасывая скорость
  function axis(initial) {
    let v=0, p=initial;
    return (target,dt,rate,instant)=>{
      if(instant) { p=target; v=0; }
      const offset=p-target, b=v+rate*offset, decay=exp(-rate*dt);
      p=target+(offset+b*dt)*decay;
      v=(v-rate*b*dt)*decay;
      return min(1,max(0,p));
    };
  }
  // готовые блики: при вращении меняются только положение, яркость и размер
  function pearl(hue,white){
    const sheet=document.createElement('canvas');
    sheet.width=sheet.height=96;
    const pen=sheet.getContext('2d');
    const ink=(light,alpha)=>'hsla('+hue+',84%,'+light+'%,'+alpha+')';
    const glow=pen.createRadialGradient(48,48,0,48,48,48);
    glow.addColorStop(0,ink(white?33:95,1));
    glow.addColorStop(.105,ink(white?38:81,1));
    glow.addColorStop(.171,ink(white?42:74,.9));
    glow.addColorStop(.24,ink(white?53:64,.34));
    glow.addColorStop(.49,ink(white?52:63,.10));
    glow.addColorStop(1,ink(56,0));
    pen.fillStyle=glow;
    pen.fillRect(0,0,96,96);
    return sheet;
  }
  const beads=new Map();
  function orbit(c,{t,white},progress,span,strength){
    const count=26;
    if(!beads.has(white))beads.set(white,Array.from({length:count},(_,i)=>
      pearl(Math.round(206+47*cos(2*PI*i/count)),white)));
    const gather=smooth(0,.52,progress);
    const spread=smooth(.31,.96,progress);
    const radius=(33+1.4*sin(2.6*t))*(1-.79*gather);
    const fade=1-smooth(.5,.91,progress);
    c.save();
    c.globalCompositeOperation=white?'source-over':'lighter';
    // блик обгоняет точки и мягко меняет скорость независимо от поворота кольца
    const highlight=3.45*t+.45*sin(1.7*t);
    beads.get(white).forEach((bead,i)=>{
      const angle=2*PI*i/count+.76*t+.63*gather;
      const glint=(.5+.5*cos(angle-highlight))**4;
      // обе половинки кольца ложатся на гребни той же ленты, что реагирует на голос
      const u=cos(angle)*.76;
      const x=radius*cos(angle)*(1-spread)+span*u*spread;
      const strand=sin(angle)>0?0:2;
      const y=radius*sin(angle)*(1-spread)+crest(u,t,strength,strand)*spread;
      const r=(9.4+8.8*glint)*(1-.42*gather+.18*spread);
      c.globalAlpha=fade*(.54+.46*glint)*(1-.5*gather);
      c.drawImage(bead,x-r,y-r,2*r,2*r);
    });
    c.restore();
  }
  const shape=axis(0), light=axis(0), size=axis(0), entrance=axis(1);
  function paint(canvas,scene,frame) {
    const {t,amp,phase,dt,instant}=frame;
    const c=canvas.getContext('2d');
    const scale=min(canvas.width/275,canvas.height/219);
    c.clearRect(0,0,canvas.width,canvas.height);
    c.save();
    c.translate(canvas.width/2,canvas.height/2);
    c.scale(scale,scale);
    const speaking=phase==='speaking';
    const open=entrance(phase==='connecting'?0:1,dt,6.6,instant);
    const fold=shape(speaking||phase==='thinking'?1:0,dt,7.6,instant);
    const inside=light(speaking?1:0,dt,8.2,instant);
    const volume=size(speaking?amp:0,dt,17,instant);
    const radius=.86+.015*sin(2.6*t)*(1-inside)+.02*inside+.25*volume;
    const wide=min(211+amp*34,canvas.width*.47/scale);
    // сначала лента собирается в мягкую каплю, затем проявляются уши
    const haze=sin(fold*PI)**2;
    const span=wide+(radius*100-wide)*smooth(0,.82,fold)-26*haze;
    const blur=8.4*haze+2.7*sin(inside*PI)**2;
    const cssBlur=blur*scale*canvas.clientWidth/canvas.width;
    const filter=cssBlur>.08?'blur('+cssBlur.toFixed(2)+'px)':'';
    if(canvas.style.filter!==filter) canvas.style.filter=filter;
    const reveal=smooth(.31,.96,open);
    const strength=amp*reveal;
    if(fold<.6&&open>.31){
      c.save();
      c.globalAlpha=smooth(.31,.8,open);
      c.scale(1,.28+.72*reveal);
      waves(c,{...frame,amp:strength},9+(span-9)*reveal,fold);
      c.restore();
    }
    if(open<.91)orbit(c,frame,open,span,strength);
    if(fold>.105) {
      const height=radius*(.085+.915*smooth(.28,.99,fold));
      const roundness=1-smooth(.55,.95,fold);
      const bend=u=>roundness*(1-fold)**2*crest(u,t,amp*(1-fold),1)/(100*height);
      c.scale(span/100,height);
      c.globalAlpha=smooth(.105,.47,fold)*smooth(.33,.79,open);
      LiveLight.luminous(c,{...frame,amp:volume},{fold,inside,scale,bend,roundness,haze});
    }
    c.restore();
    return scale;
  }
  function prepare(canvas,rows) {
    const entry=LiveLight.prepare(canvas.getContext('2d'),min(canvas.width/275,canvas.height/219),rows);
    return entry.next===entry.field.length;
  }
  return {list,paint,prepare};
})();

export { Conversation };
