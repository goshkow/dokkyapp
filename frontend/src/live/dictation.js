// в сеть до остановки уходят только запросы доступа и загрузки модели
  const asset=name=>'/ui/voice/'+name;
  const names=['tinyasr.wasm','en-ru-uk.tzf.gz','silero_vad.onnx.gz'];
  const usedKey='dokky-dictation-used';
  let engine=null, current=null, serial=0;
  let account=null, client=null, warming=null, timer=0, familiar=false;

  function supported(){
    return Boolean(window.Worker&&window.WebAssembly&&window.DecompressionStream&&
      window.ResizeObserver&&window.crypto?.subtle&&window.AudioWorkletNode&&
      window.MediaRecorder&&navigator.mediaDevices?.getUserMedia)&&
      !(location.protocol==='dokky:'&&window.webkit?.messageHandlers?.dokkyVoice);
  }

  function idle(pool){
    if(!pool||pool!==engine||current?.pool===pool)return;
    clearTimeout(pool.idle);
    // в открытом чате модель нужна для следующих фраз, в фоне быстро освобождаем память
    pool.idle=setTimeout(()=>discard(pool),document.hidden?45000:600000);
  }

  function fastWasm(){
    // проверяем i8x16.relaxed_swizzle до загрузки, чтобы скачать только одну сборку
    return WebAssembly.validate(new Uint8Array([
      0,97,115,109,1,0,0,0,1,5,1,96,0,1,123,3,2,1,0,10,15,1,13,0,65,0,253,15,65,0,253,15,253,128,2,11
    ]));
  }

  async function access(api,query,signal){
    const resp=await api('/api/dictation/access'+query,{signal,cache:'no-store'});
    const files=await resp.json();
    const hashes=names.map(name=>files[name]);
    if(files['tinyasr-relaxed.wasm']&&fastWasm())hashes[0]=files['tinyasr-relaxed.wasm'];
    if(files['tinylid.bin.gz']&&files['tinypar.tpar.gz']){
      hashes.push(files['tinylid.bin.gz'],files['tinypar.tpar.gz']);
    }
    return hashes.every(hash=>typeof hash==='string'&&/^[a-f0-9]{64}$/.test(hash))?hashes:null;
  }

  function canWarm(){
    const net=navigator.connection;
    return client&&!current&&!document.hidden&&navigator.onLine!==false&&!net?.saveData&&
      !['slow-2g','2g','3g'].includes(net?.effectiveType)&&!(navigator.deviceMemory<=2);
  }

  async function warm(intent=false){
    if(!canWarm()||warming)return;
    if(engine){idle(engine);return;}
    const task=warming=new AbortController();
    const timeout=setTimeout(()=>task.abort(),10000);
    try{
      if(!intent&&!familiar){
        // только проверка выданного разрешения, микрофон не запрашиваем
        const status=await navigator.permissions?.query({name:'microphone'});
        if(status?.state!=='granted')return;
      }
      if(task.signal.aborted||!canWarm()||engine)return;
      const hashes=await access(client,'',task.signal);
      if(!hashes||task.signal.aborted||!canWarm()||engine)return;
      const pool=load(client,hashes,'');
      idle(pool);
      await pool.ready;
    }catch{
      // при нажатии запись сможет запуститься обычным путём
    }finally{
      clearTimeout(timeout);
      if(warming===task)warming=null;
    }
  }

  function schedule(){
    clearTimeout(timer);
    if(!canWarm())return;
    timer=setTimeout(()=>void warm(),350);
  }

  function reset(){
    clearTimeout(timer);
    warming?.abort();
    warming=null;
    current?.close();
    if(engine)discard(engine);
  }

  function configure(api,owner){
    const next=owner&&supported()?owner:null;
    if(account===next)return;
    reset();
    account=next;
    client=next?api:null;
    try{familiar=localStorage.getItem(usedKey)==='1';}catch{familiar=false;}
    schedule();
  }

  function discard(pool) {
    if(engine!==pool)return;
    engine=null;
    clearTimeout(pool.idle);
    clearTimeout(pool.timeout);
    pool.controller.abort();
    pool.worker.terminate();
    pool.reject();
    if(current?.pool===pool)current.close();
  }

  function load(api,hashes,query) {
    const key=hashes.join('.');
    if(engine?.key===key)return engine;
    if(engine)discard(engine);
    const worker=new Worker(asset('dictation-worker.js'));
    const controller=new AbortController();
    const pool=engine={worker,key,controller,canFinish:hashes.length===5};
    pool.ready=new Promise((resolve,reject)=>{
      pool.reject=reject;
      worker.onerror=()=>discard(pool);
      worker.onmessageerror=()=>discard(pool);
      worker.onmessage=({data})=>{
        if(engine!==pool)return;
        if(data.type==='ready'){
          clearTimeout(pool.timeout);
          resolve();
          return;
        }
        if(data.type==='error'){discard(pool);return;}
        if(!current||data.id!==current.id)return;
        if(data.type==='ack'){current.pending--;current.pump();}
        if(data.type==='partial'&&!current.finishing&&typeof data.text==='string')current.paint(data.text);
        if(data.type==='final'&&current.finishing)current.complete(data.text);
      };
    });
    pool.timeout=setTimeout(()=>discard(pool),45000);
    Promise.all(hashes.map(async hash=>{
      const response=await api('/api/dictation/assets/'+hash+query,{signal:controller.signal,cache:'force-cache'});
      return new Uint8Array(await response.arrayBuffer());
    })).then(files=>{
      const [wasm,asr,vad,languages,paragraph]=files;
      if(engine===pool)worker.postMessage({type:'init',hashes,wasm,asr,vad,languages,paragraph},files.map(file=>file.buffer));
    }).catch(()=>discard(pool));
    return pool;
  }

  function start({paint,api,context,source}) {
    if(!context?.audioWorklet||!source||!supported())return;
    familiar=true;
    try{localStorage.setItem(usedKey,'1');}catch{}
    current?.close();
    const controller=new AbortController(),buffer=[];
    const run=current={id:++serial,close,paint,pending:0};
    const deadline=setTimeout(close,18000);
    const began=performance.now();
    let tap,ready=false,late=false,samples=0;
    let finishingTimer,resolveFinal,abortSignal,finalText='';
    function pump(){
      if(!ready||current!==run)return;
      while(buffer.length&&run.pending<6)send(buffer.shift());
    }
    run.pump=pump;
    run.complete=text=>{
      if(typeof text==='string')finalText=text.trim();
      close();
    };
    close.finish=signal=>{
      if(current!==run||!ready||!tap||late||!run.pool||signal.aborted||run.finishing||
          !run.pool.canFinish||buffer.length>4||context.state!=='running')return;
      // при потере начала или пропусках в аудиографе повторяем по полной записи
      if(Math.abs(performance.now()-began-samples/16)>240)return;
      run.finishing=true;
      abortSignal=signal;
      signal.addEventListener('abort',close,{once:true});
      const result=new Promise(resolve=>{resolveFinal=resolve;});
      finishingTimer=setTimeout(close,120);
      try{tap.port.postMessage('finish');}catch{close();}
      return result;
    };
    function close(){
      if(current!==run)return;
      current=null;
      clearTimeout(deadline);
      clearTimeout(finishingTimer);
      abortSignal?.removeEventListener('abort',close);
      resolveFinal?.(finalText);
      controller.abort();
      if(tap){
        tap.port.onmessage=null;
        tap.port.close();
        tap.disconnect();
        try{source.disconnect(tap);}catch{}
      }
      buffer.length=0;
      if(run.pool&&engine===run.pool){
        const pool=run.pool;
        if(ready&&!finalText)pool.worker.postMessage({type:'cancel',id:run.id});
        idle(pool);
      }
    }
    function send(pcm){
      run.pending++;
      run.pool.worker.postMessage({type:'audio',id:run.id,pcm},[pcm.buffer]);
    }
    async function listen(){
      await context.audioWorklet.addModule(asset('dictation-audio.js'));
      if(current!==run)return;
      late=performance.now()-began>120;
      tap=new AudioWorkletNode(context,'dokky-dictation',{outputChannelCount:[1]});
      tap.onprocessorerror=close;
      tap.port.onmessage=({data})=>{
        if(current!==run)return;
        if(data==='flushed'&&run.finishing){
          // канал Worker сохраняет порядок команд, лишний обмен подтверждениями не нужен
          while(buffer.length)send(buffer.shift());
          run.pool.worker.postMessage({type:'finish',id:run.id});
          clearTimeout(finishingTimer);
          finishingTimer=setTimeout(()=>discard(run.pool),1400);
          return;
        }
        // максимум 18 секунд PCM, в том числе при медленной первой загрузке
        if(!(data instanceof Float32Array)||buffer.length>=450){close();return;}
        samples+=data.length;
        buffer.push(data);
        pump();
      };
      source.connect(tap);
      tap.connect(context.destination);
    }
    async function prepare(){
      const query='';
      // даже с готовой моделью сверяем права текущего чата и версию перед каждой записью
      const hashes=await access(api,query,controller.signal);
      if(current!==run)return;
      if(!hashes){close();return;}
      const pool=run.pool=load(api,hashes,query);
      clearTimeout(pool.idle);
      await pool.ready;
      if(current!==run||pool!==engine)return;
      clearTimeout(deadline);
      ready=true;
      const language=(document.documentElement.lang||'ru').split('-')[0];
      pool.worker.postMessage({type:'start',id:run.id,lang:['uk','en'].includes(language)?language:'ru'});
      pump();
    }
    Promise.all([listen(),prepare()]).catch(close);
    return close;
  }

  document.addEventListener('visibilitychange',()=>{
    if(document.hidden){clearTimeout(timer);idle(engine);}
    else if(engine)idle(engine);
    else schedule();
  });
  window.addEventListener('pagehide',reset);
  window.addEventListener('pageshow',event=>{if(event.persisted)schedule();});
  export {start,configure,warm};
