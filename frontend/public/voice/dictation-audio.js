'use strict';

// как в web/index.html TinyASR, только без временных массивов на каждом вызове
class DictationInput extends AudioWorkletProcessor {
  constructor() {
    super();
    this.step=sampleRate/16000;
    this.phase=0;
    this.older=0;
    this.last=0;
    this.previous=0;
    this.block=new Float32Array(640);
    this.offset=0;
    this.done=false;
    this.port.onmessage=({data})=>{
      if(data!=='finish'||this.done)return;
      this.done=true;
      // остаток меньше кадра тоже нужен для последнего слога
      if(this.offset){
        const tail=this.block.slice(0,this.offset);
        this.port.postMessage(tail,[tail.buffer]);
      }
      this.port.postMessage('flushed');
    };
  }
  process(inputs) {
    if(this.done)return false;
    const channel=inputs[0]?.[0];
    if (!channel) return true;
    for (let i=0;i<channel.length;i++) {
      const sample=channel[i];
      // сглаживаем на частотах от 32 кГц, на 44,1 кГц сохраняем дробную позицию между блоками
      const value=this.step>=2?(this.older+this.last+sample)/3:sample;
      this.older=this.last;
      this.last=sample;
      while (this.phase<1) {
        this.block[this.offset++]=this.previous+(value-this.previous)*this.phase;
        this.phase+=this.step;
        if (this.offset===this.block.length) {
          this.port.postMessage(this.block,[this.block.buffer]);
          this.block=new Float32Array(640);
          this.offset=0;
        }
      }
      this.previous=value;
      this.phase--;
    }
    return true;
  }
}
registerProcessor('dokky-dictation',DictationInput);
