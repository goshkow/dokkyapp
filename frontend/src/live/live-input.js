const BACKGROUND_FRAMES=16;

// ослабляем низкие частоты, чтобы гул и шумный выдох не приняли за гласную
function emphasis(frame,samples){
  let power=0,previous=(frame[0]+frame[1])*.5;
  for(let i=0;i<samples.length;i++){
    const value=(frame[2*i]+frame[2*i+1])*.5;
    samples[i]=value-.95*previous;
    power+=samples[i]*samples[i];
    previous=value;
  }
  return power;
}

function voiced(frame,samples,power,history,level){
  if(power<1e-6)return false;
  // устойчивый фон за последние 640 мс сам по себе не должен прерывать ответ
  const known=history.length===BACKGROUND_FRAMES;
  if(known&&history.every(f=>level<f.level*1.13))return false;
  // если после фильтра остаётся почти один фон, ищем тихую речь в исходном сигнале
  if(known&&history.every(f=>power<f.power*3)){
    let mean=0;
    power=0;
    for(let i=0;i<samples.length;i++){
      samples[i]=(frame[i*2]+frame[i*2+1])*.5;
      mean+=samples[i];
    }
    mean/=samples.length;
    for(let i=0;i<samples.length;i++){
      samples[i]-=mean;
      power+=samples[i]*samples[i];
    }
  }
  // нормированная автокорреляция на 8 кГц в диапазоне основного тона речи
  for(let lag=18;lag<=114;lag++){
    let dot=0;
    for(let i=lag;i<samples.length;i++)dot+=samples[i]*samples[i-lag];
    if(dot>power*.44)return true;
  }
  return false;
}

export function interruptionGuard(){
  const pending=[],history=[],silence=new Float32Array(640),samples=new Float32Array(320);
  let open=false,quiet=0,background=0;
  return function guard(data,level,playing,muted=false){
    if(!playing||muted){
      // короткую реплику на границе ответа не отрезаем
      const frames=pending.map(f=>muted?silence:f.data);
      pending.length=0;
      open=false;
      history.length=0;
      background=quiet=0;
      frames.push(muted?silence:data);
      return {frames,speech:false};
    }
    const active=level>Math.max(.065,background*1.7);
    background+=(level-background)*(level<background?.28:active?.012:.035);
    quiet=active?0:quiet+1;
    if(open){
      if(quiet>=8)open=false;
      return {frames:[data],speech:active};
    }
    const power=emphasis(data,samples);
    pending.push({data,active,voiced:active&&voiced(data,samples,power,history,level)});
    history.push({power,level});
    if(history.length>BACKGROUND_FRAMES)history.shift();
    const first=pending.findIndex(f=>f.active);
    if(first>=0&&pending.length-first>=5&&pending.filter(f=>f.active).length>=4&&
       pending.filter(f=>f.voiced).length>=2){
      open=true;
      const frames=pending.map(f=>f.data);
      pending.length=0;
      return {frames,speech:true};
    }
    // храним 200 мс перед началом слова, чтобы не потерять глухие согласные.
    // вместо отброшенного шума отправляем тишину для синхронизации с расшифровкой
    const frames=[];
    const keep=quiet>=4?5:9;
    while(pending.length>keep){
      pending.shift();
      frames.push(silence);
    }
    return {frames,speech:false};
  };
}
