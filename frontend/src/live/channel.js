// аудиотракт Докки Live, компактный режим Code
import {interruptionGuard} from './live-input.js';
import {Conversation} from './motion.js';
const worklet='/ui/voice/dictation-audio.js';
  const names={connecting:'Подключаюсь',listening:'Слушаю',thinking:'Думаю',speaking:'Отвечаю'};
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  const rate=24000;
  function level(data){
    let energy=0;
    for(const sample of data)energy+=sample*sample;
    return Math.min(1,Math.sqrt(Math.max(0,Math.sqrt(energy/data.length)-.006)*5));
  }

  // второй вход получает именно воспроизведённый звук, без ещё не сыгравшей очереди
  function echoGuard(){
    // сводим оба потока с 16 до 4 кГц, ищем задержку динамика по последним 640 мс
    const size=160,reference=new Float32Array(size*17),mic=new Float32Array(size);
    let tail=0,delay=-1;
    function reduce(frame,out,start){
      let energy=0;
      for(let i=0;i<size;i++){
        const k=i*4;
        const value=(frame[k]+frame[k+1]+frame[k+2]+frame[k+3])*.25;
        out[start+i]=value;
        energy+=value*value;
      }
      return energy;
    }
    function played(frame){
      reference.copyWithin(0,size);
      if(reduce(frame,reference,reference.length-size)>1e-6)tail=17;
      else if(tail>0){
        tail--;
        if(!tail)delay=-1;
      }
    }
    function matches(frame){
      if(!tail)return false;
      const energy=reduce(frame,mic,0);
      if(energy<1e-8)return false;
      let power=0,best=0,lag=0;
      for(let i=0;i<size;i++)power+=reference[i]*reference[i];
      for(let start=0;start<=reference.length-size;start++){
        if(start){
          const enter=reference[start+size-1],leave=reference[start-1];
          power+=enter*enter-leave*leave;
        }
        if(power<1e-6)continue;
        let dot=0;
        for(let i=0;i<size;i++)dot+=mic[i]*reference[start+i];
        const score=dot*dot/(energy*power);
        if(score>best){best=score;lag=reference.length-size-start;}
      }
      // слабое совпадение учитываем только при уже известной задержке. При двойной речи пропускаем микрофон
      if(best>.62){delay=lag;return true;}
      return delay>=0&&Math.abs(lag-delay)<=8&&best>.50;
    }
    return {played,matches};
  }

  // в историю попадает только подтверждённая часть звука
  function playback(context,send,settle){
    let cursor=0,quiet=Infinity,paused=null,held=false;
    const queue=[],offsets=new Map();
    const meter=context.createAnalyser();
    meter.fftSize=1024;
    meter.connect(context.destination);
    const samples=new Float32Array(meter.fftSize);
    function schedule(part,from=part.start){
      const node=context.createBufferSource();
      part.node=node;
      node.buffer=part.buffer;
      node.connect(meter);
      node.onended=()=>{node.disconnect();progress();};
      node.start(Math.max(part.start,from),Math.max(0,from-part.start));
    }
    function silence(){
      for(const part of queue){
        if(!part.node)continue;
        part.node.onended=null;
        part.node.stop();
        part.node.disconnect();
        part.node=null;
      }
    }
    // локальный детектор может услышать эхо. Только совпадение с hold останавливает ответ
    function listen(speech,muted=false){
      quiet=muted?Infinity:speech?0:quiet+1;
      if(!queue.length||quiet>=80)held=false;
      const pause=held&&(paused!==null||quiet<7);
      if(paused===null&&pause){
        progress();
        if(!queue.length)return;
        paused=context.currentTime;
        silence();
      }else if(paused!==null&&!pause){
        // если Qwen не подтвердил перебивание, продолжаем с того же сэмпла
        const from=context.currentTime+.012,shift=from-paused;
        paused=null;
        cursor+=shift;
        for(const part of queue){part.start+=shift;schedule(part,from);}
      }
    }
    function progress(stopping=false){
      const now=paused??context.currentTime;
      while(queue.length&&queue[0].start<=now){
        const {id,start,length,offset}=queue[0];
        const played=Math.min(length,Math.floor((now-start)*rate));
        if(played>0&&(played!==queue[0].reported||stopping)){
          send({type:'played',id,samples:offset+played,stopping});
          queue[0].reported=played;
        }
        if(played<length)break;
        queue.shift();
      }
      if(!queue.length)settle();
    }
    function clear(stopping=false){
      progress(stopping);
      silence();
      paused=null;
      held=false;
      quiet=Infinity;
      cursor=0;
      offsets.clear();
      queue.length=0;
    }
    function add({id,data}){
      const bytes=Uint8Array.from(atob(data),c=>c.charCodeAt(0));
      const pcm=new Int16Array(bytes.buffer);
      if(!pcm.length)return;
      const buffer=context.createBuffer(1,pcm.length,rate),out=buffer.getChannelData(0);
      for(let i=0;i<pcm.length;i++)out[i]=pcm[i]/32768;
      const now=paused??context.currentTime;
      const start=cursor>now?cursor:now+.035;
      if(start+buffer.duration>now+151||(!offsets.has(id)&&offsets.size>=6))throw new Error('backlog');
      const offset=offsets.get(id)||0;
      offsets.set(id,offset+pcm.length);
      const part={buffer,start,id,length:pcm.length,offset};
      queue.push(part);
      if(paused===null)schedule(part);
      cursor=start+buffer.duration;
    }
    return {add,clear,listen,progress,output:meter,hold:value=>{held=value;},done:id=>offsets.delete(id),busy:()=>queue.length>0,paused:()=>paused!==null,
      endedSpeech:()=>paused!==null&&quiet>=7,
      volume:()=>{meter.getFloatTimeDomainData(samples);return level(samples);}};
  }

  export async function open({dialog,notify,current,onCode,signal,closed}){
    if(signal.aborted)return;
    const get=selector=>dialog.querySelector(selector);
    const mic=get('[data-mic]'),cc=get('[data-cc]'),stopSearch=get('[data-stop-search]');
    const status=get('[data-phase]'),clock=get('time'),caption=get('.live-caption'),canvas=get('canvas');
    const line=status.parentElement;
    let lookupLabel='';

    const lifetime=new AbortController(),options={signal:lifetime.signal};
    let context,stream,track,source,tap,silent,reference,socket,player,watch,frame,timeout;
    const pendingAudio=[],handoffs=[],guard=interruptionGuard(),echo=echoGuard();
    let warming=false,hasSpeech=false,reconnecting=false;
    let lastFrame=0,audioLost=0,lastResume=0,rebound=false;
    let muted=false,subtitles=false,ready=false,ending=false,finished=false,waiting=false,generating=false;
    let requesting=false,wantMic=true;
    let interrupting=false,searching=false;
    let started=null,phase='connecting',input=0,t=0,amp=0,last=0;
    let voiced=0,pause=0,previewUntil=0,noise=0;
    const online=()=>socket?.readyState===WebSocket.OPEN;
    const send=event=>{if(online())socket.send(JSON.stringify(event));};
    function flushAudio(){
      // сервер ограничивает темп с учётом времени подключения. Не ждём новых кадров микрофона
      while(ready&&pendingAudio.length&&online()&&socket.bufferedAmount<48000)socket.send(pendingAudio.shift());
    }
    function audioActive(now){
      return context.state==='running'&&(muted||(
        track?.readyState==='live'&&!track.muted&&lastFrame>0&&now-lastFrame<800));
    }
    function resumeAudio(){
      if(ending||context.state==='running'||context.state==='closed')return;
      lastFrame=0;
      lastResume=performance.now();
      void context.resume().catch(()=>{});
    }
    function disconnectInput(){
      source?.disconnect();
      source?.stop?.();
      source=null;
      if(tap){
        // старый блок может содержать начало кадра до выключения микрофона
        tap.port.onmessage=tap.onprocessorerror=null;
        tap.port.postMessage('finish');
        tap.disconnect();
        tap=null;
      }
    }
    function releaseMic(){
      disconnectInput();
      stream?.getTracks().forEach(t=>t.stop());
      stream=track=null;
      lastFrame=audioLost=input=0;
      rebound=false;
    }
    function connectMic(){
      resetPreview();
      disconnectInput();
      tap=new AudioWorkletNode(context,'dokky-dictation',{outputChannelCount:[1]});
      tap.port.onmessage=onFrame;
      tap.onprocessorerror=()=>stop('Не удалось обработать звук микрофона.');
      tap.connect(silent);
      if(muted){
        // нулевые кадры завершают последнюю фразу на сервере, устройство для этого не нужно
        source=context.createConstantSource();
        source.offset.value=0;
        source.start();
      }else source=context.createMediaStreamSource(stream);
      source.connect(tap);
      lastResume=performance.now();
    }
    async function acquireMic(){
      if(requesting||ending)return;
      requesting=true;
      let media;
      try{
        media=await navigator.mediaDevices.getUserMedia({audio:{
          echoCancellation:true,noiseSuppression:true,autoGainControl:true,channelCount:1,
        }});
      }catch(error){
        if(!ending&&wantMic)throw error;
        return;
      }finally{requesting=false;}
      // пока браузер ждал разрешение, пользователь мог передумать или закрыть разговор
      if(ending||!wantMic){
        media.getTracks().forEach(t=>t.stop());
        return;
      }
      stream=media;
      try{
        track=media.getAudioTracks()[0];
        if(track?.getCapabilities?.().echoCancellation?.includes?.('all')){
          await track.applyConstraints({...track.getConstraints(),echoCancellation:{ideal:'all'}}).catch(()=>{});
          if(stream!==media)return;
        }
        if(track?.readyState!=='live')throw new Error('microphone');
        track.addEventListener('ended',()=>{
          if(stream===media)stop('Микрофон отключён.');
        },options);
        track.addEventListener('unmute',resumeAudio,options);
        muted=false;
        lastFrame=0;
        if(silent)connectMic();
        syncMic();
        resumeAudio();
      }catch(error){
        if(stream!==media)return;
        releaseMic();
        throw error;
      }
    }
    function clearLabelMotion(){
      line.getAnimations?.().forEach(a=>a.cancel());
    }
    function setPhase(value,label=names[value]){
      phase=value;
      stopSearch.disabled=value!=='thinking'||!searching;
      if(value==='connecting'&&reconnecting)label='Восстанавливаю связь';
      const silent=muted&&value==='listening';
      if(silent)label='Микрофон выключен';
      const progress=!silent&&value!=='connecting'&&(searching&&lookupLabel);
      if(progress)label=progress;
      if(status.textContent===label)return;
      if(!reduced.matches)line.animate?.([{opacity:0,transform:'translateY(4px)'},{opacity:1,transform:'none'}],{duration:165});
      line.dataset.state=silent?'muted':progress?'thinking':value;
      status.textContent=label;
    }
    function resetPreview(){
      voiced=pause=previewUntil=0;
    }
    // только подсказка для интерфейса. Решение о конце реплики остаётся за сервером
    function previewPause(){
      if(!ready||muted||!track||track.muted||waiting||generating||interrupting||player.busy()){
        resetPreview();
        return;
      }
      // кадры по 40 мс. Пропускаем короткие шумы и паузы между слогами
      if(input>Math.max(.12,noise*1.6)){
        if(previewUntil&&pause)voiced=0;
        pause=0;
        if(++voiced>=2&&previewUntil){
          previewUntil=0;
          settle();
        }
        return;
      }
      noise+=(input-noise)*.15;
      if(!voiced||++pause<7)return;
      if(voiced>=6){
        previewUntil=performance.now()+2400;
        settle();
      }
      voiced=pause=0;
    }
    function settle(){
      if(ready&&!generating&&!ending&&!player.busy()){
        if(phase==='connecting'&&!audioActive(performance.now()))return;
        started??=performance.now();
        if(previewUntil&&performance.now()>=previewUntil)previewUntil=0;
        const next=waiting||previewUntil?'thinking':'listening';
        if(next!==phase)setPhase(next);
        else stopSearch.disabled=phase!=='thinking'||!searching;
      }
    }
    function draw(now){
      const dt=last?Math.min(.06,(now-last)/1000):0;
      const instant=reduced.matches||!last;
      last=now;
      const target=ending?0:phase==='speaking'?player.volume():phase==='listening'?input:0;
      amp+=(target-amp)*(1-Math.exp(-dt*(target>amp?16:7)));
      if(!reduced.matches)t+=dt*(.8+amp*.75);
      if(canvas.width&&canvas.height)Conversation.paint(canvas,null,{t,amp:reduced.matches?0:amp,phase,dt,instant,x:0,y:0,
        white:document.documentElement.dataset.theme==='light'});
      // готовим геометрию мишки небольшими полосами, чтобы не задержать первый кадр
      if(warming&&!ending&&!reduced.matches)warming=!Conversation.prepare(canvas,24);
      if(!reduced.matches)frame=requestAnimationFrame(draw);
    }
    const observer=new ResizeObserver(()=>{
      const w=canvas.clientWidth,h=canvas.clientHeight;
      if(!w||!h)return;
      const density=Math.min(2,devicePixelRatio||1,2000/w,1200/h);
      canvas.width=Math.round(w*density);
      canvas.height=Math.round(h*density);
      warming=true;
      if(reduced.matches)draw(performance.now());
    });
    function tick(){
      if(!current()){stop();return;}
      const now=performance.now();
      if(audioActive(now)){audioLost=0;rebound=false;}
      else{
        if(!audioLost)audioLost=now;
        if(now-lastResume>=600){
          if(context.state!=='running')resumeAudio();
          else if(!rebound&&!muted&&track&&!track.muted){
            // после resume контекст иногда уже running, но вход перестаёт давать кадры
            rebound=true;
            try{connectMic();}catch{stop('Не удалось восстановить микрофон. Начните разговор заново.');return;}
          }
        }
        if(now-audioLost>5000){
          stop('Не удалось восстановить звук. Проверьте микрофон и начните разговор заново.');
          return;
        }
      }
      flushAudio();
      player?.progress();
      if(reduced.matches)draw(performance.now());
      const elapsed=started===null?0:Math.max(0,Math.floor((now-started)/1000));
      const hours=Math.floor(elapsed/3600);
      const value=(hours?hours+':':'')+[Math.floor(elapsed/60)%60,elapsed%60].map(n=>String(n).padStart(2,'0')).join(':');
      if(clock.textContent!==value)clock.textContent=value;
    }
    function showText(value){
      caption.textContent=value;
      caption.hidden=!subtitles||!value;
      caption.scrollTop=caption.scrollHeight;
    }
    function disconnect(){
      if(!socket)return;
      socket.onopen=socket.onmessage=socket.onclose=null;
      socket.close();
      socket=null;
    }
    function finish(reason){
      if(finished)return;
      finished=true;
      clearTimeout(timeout);
      disconnect();
      if(reason)notify(reason);
    }
    function dismiss(){
      cancelAnimationFrame(frame);
      clearLabelMotion();
      showText('');
      closed();
    }
    function stop(reason='',remote=false){
      if(ending){if(remote)finish(reason);return;}
      ending=true;
      clearInterval(watch);
      clearTimeout(timeout);
      lifetime.abort();
      observer.disconnect();
      releaseMic();
      mic.removeAttribute('aria-busy');
      if(reference){reference.port.onmessage=null;reference.disconnect();}
      pendingAudio.length=0;
      player?.clear(true);
      if(context)void context.close().catch(()=>{});
      dismiss();
      if(!remote&&online()){
        send({type:'end'});
        timeout=setTimeout(()=>finish('Не удалось подтвердить сохранение разговора.'),18000);
        if(reason)notify(reason);
      }else finish(reason);
    }
    async function connect(){
      if(ending||!current()){stop();return;}
      const ws=socket=new WebSocket('ws://'+location.host+'/api/dokky/coding/live');
      ws.onmessage=({data})=>{
        if(ws!==socket)return;
        try{receive(JSON.parse(data));}catch{stop('Не удалось воспроизвести ответ.');}
      };
      ws.onclose=()=>{if(ws===socket)stop(ending?'':'Связь прервалась. Начните разговор заново.',true);};
    }
    function reconnect(){
      if(reconnecting)return;
      reconnecting=true;
      resetPreview();
      ready=generating=waiting=interrupting=searching=false;
      // оставляем только ещё не отправленные кадры, включая начало слова
      hasSpeech=pendingAudio.length>0;
      player.clear();
      setPhase('connecting');
      showText('');
      clearTimeout(timeout);
      timeout=setTimeout(()=>stop('Не удалось восстановить связь.'),25000);
    }
    function handoff(){
      // при выкладке возможны два переезда подряд. Закрытие старого сокета не завершает звонок
      disconnect();
      const now=performance.now();
      while(handoffs.length&&now-handoffs[0]>=60000)handoffs.shift();
      if(handoffs.length>=2){stop('Не удалось восстановить связь. Начните разговор заново.');return;}
      handoffs.push(now);
      reconnect();
      void connect().catch(error=>{
        if(!ending)stop(error.status?error.message:'Не удалось восстановить связь. Начните разговор заново.');
      });
    }
    function receive(event){
      if(ending&&event.type==='warning')notify(event.message);
      if(ending&&event.type!=='closed'&&event.type!=='error')return;
      // до подтверждения clear в сети ещё могут быть звук и субтитры перебитой реплики
      if(interrupting&&['thinking','audio','done','caption','saved'].includes(event.type))return;
      switch(event.type){
        case 'listening':
          // билет принят, но голосовая модель ещё подключается
          break;
        case 'reconnecting':reconnect();break;
        case 'handoff':handoff();break;
        case 'progress':
          lookupLabel=event.label||'';
          searching=true;
          setPhase(phase);
          break;
        case 'code': {
          const connection=socket;
          if(ready&&current())onCode(event,(stage)=>{
            if(online()&&!ending&&socket===connection)send({type:'code_progress',id:event.id,stage});
          });
          break;
        }
        case 'ready':
          clearTimeout(timeout);
          reconnecting=false;
          ready=true;
          flushAudio();
          settle();
          break;
        case 'hold':
        case 'resume':
          player.hold(!muted&&event.type==='hold');
          break;
        case 'clear':{
          const afterPause=player.endedSpeech();
          resetPreview();
          interrupting=false;
          generating=waiting=searching=false;lookupLabel='';
          player.clear();
          if(afterPause)previewUntil=performance.now()+2400;
          setPhase(afterPause?'thinking':'listening');
          showText('');
          break;
        }
        case 'thinking':
          resetPreview();
          waiting=true;
          searching=!!event.searching;
          lookupLabel=searching?event.label||lookupLabel:'';
          setPhase(phase);
          settle();
          break;
        case 'audio':
          resetPreview();
          generating=true;
          searching=waiting=event.waiting;
          if(!searching&&lookupLabel){lookupLabel='';setPhase(phase);}
          player.add(event);
          if(!player.paused()&&phase!=='speaking')setPhase('speaking');
          break;
        case 'done':
          resetPreview();
          generating=false;
          searching=waiting=event.waiting;
          if(!searching&&lookupLabel){lookupLabel='';setPhase(phase);}
          player.done(event.id);
          settle();
          break;
        case 'caption':showText(event.text);break;
        case 'saved':
          if(event.role==='user'&&event.current!==false&&phase==='thinking'&&!caption.textContent)showText(event.text);
          break;
        case 'warning':showText(event.message);caption.hidden=false;break;
        case 'error':stop(event.message,true);break;
        case 'closed':stop(event.reason==='idle'&&!ending?'Разговор завершён после 5 минут тишины.':'',true);break;
      }
    }
    for(const button of dialog.querySelectorAll('[data-finish]'))button.addEventListener('click',()=>stop(),options);
    signal.addEventListener('abort',()=>stop(),options);
    window.addEventListener('pagehide',()=>stop(),options);
    document.addEventListener('visibilitychange',()=>{if(document.hidden)stop();},options);
    reduced.addEventListener('change',()=>{
      if(reduced.matches){clearLabelMotion();}
      cancelAnimationFrame(frame);
      frame=requestAnimationFrame(draw);
    },options);
    cc.setAttribute('aria-pressed','false');
    cc.addEventListener('click',()=>{
      subtitles=!subtitles;
      cc.setAttribute('aria-pressed',String(subtitles));
      showText(caption.textContent);
    },options);
    function syncMic(){
      resetPreview();
      const pending=muted&&wantMic;
      if(pending)mic.setAttribute('aria-busy','true');
      else mic.removeAttribute('aria-busy');
      mic.setAttribute('aria-pressed',String(muted));
      mic.setAttribute('aria-label',pending?'Отменить включение микрофона':muted?'Включить микрофон':'Выключить микрофон');
      settle();
      setPhase(phase);
    }
    mic.addEventListener('click',async()=>{
      wantMic=!wantMic;
      if(wantMic){
        syncMic();
        try{await acquireMic();}
        catch(error){
          if(ending)return;
          wantMic=false;
          muted=true;
          if(silent&&!tap)connectMic();
          syncMic();
          notify(error.name==='NotAllowedError'?'Разрешите доступ к микрофону в настройках системы.':'Не удалось включить микрофон.');
        }
        return;
      }
      muted=true;
      releaseMic();
      pendingAudio.length=0;
      hasSpeech=false;
      guard(new Float32Array(640),0,false,true);
      if(silent)connectMic();
      syncMic();
    },options);
    stopSearch.addEventListener('click',()=>{
      if(!searching||phase!=='thinking'||interrupting||ending||!online())return;
      interrupting=true;
      generating=waiting=searching=false;
      player.clear(true);
      send({type:'interrupt'});
      showText('');
      setPhase('listening');
    },options);
    try{
      clock.textContent='00:00';
      syncMic();
      timeout=setTimeout(()=>stop('Не удалось подключиться к голосовому разговору.'),25000);
      observer.observe(canvas);
      frame=requestAnimationFrame(draw);
      context=new AudioContext({latencyHint:'interactive'});
      player=playback(context,send,settle);
      // после выдачи доступа к микрофону iOS может прервать уже запущенный контекст
      context.addEventListener('statechange',resumeAudio,options);
      dialog.addEventListener('pointerdown',resumeAudio,options);
      resumeAudio();
      await Promise.all([acquireMic(),context.audioWorklet.addModule(worklet)]);
      if(ending)return;
      silent=context.createGain();
      silent.gain.value=0;
      silent.connect(context.destination);
      connectMic();
      reference=new AudioWorkletNode(context,'dokky-dictation',{outputChannelCount:[1]});
      player.output.connect(reference).connect(silent);
      reference.port.onmessage=({data})=>echo.played(data);
      watch=setInterval(tick,100);
      await connect();
    }catch(error){
      if(!ending)stop(error.name==='NotAllowedError'?'Разрешите доступ к микрофону в настройках системы.':
        error.status?error.message:stream?'Не удалось подключиться. Попробуйте ещё раз.':'Не удалось включить микрофон.');
    }

    function onFrame({data}){
      if(ending)return;
      if(!muted&&track&&!track.muted){
        lastFrame=performance.now();
        // первый кадр может прийти между двумя проверками после пробуждения
        if(context.state==='running')audioLost=0;
      }
      if(ready&&phase==='connecting')settle();
      if(socket?.bufferedAmount>64000){stop('Соединение слишком медленное для разговора.');return;}
      // нулевой кадр сохраняет часы VAD и расшифровки
      const quiet=muted||echo.matches(data);
      input=quiet?0:level(data);
      previewPause();
      if(quiet)data.fill(0);
      const {frames,speech}=guard(data,input,player.busy(),muted);
      const paused=player.paused();
      player.listen(speech,muted);
      if(player.paused()&&!paused)setPhase('listening');
      else if(paused&&!player.paused())setPhase('speaking');
      for(const samples of frames){
        const pcm=new Int16Array(samples.length);
        for(let i=0;i<samples.length;i++)pcm[i]=Math.round(32767*Math.min(1,Math.max(-1,samples[i])));
        // до ready звук остаётся на устройстве. Убираем только начальную тишину, оставляя 320 мс перед голосом
        if(!ready&&!hasSpeech){
          hasSpeech=pcm.some(sample=>Math.abs(sample)>15);
          if(!hasSpeech&&pendingAudio.length>=8)pendingAudio.shift();
        }
        if(pendingAudio.length>=250){stop('Подключение заняло слишком много времени. Попробуйте ещё раз.');return;}
        pendingAudio.push(pcm.buffer);
      }
      flushAudio();
    }
  }
