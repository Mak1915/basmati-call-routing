'use strict';

// Headerless G.711 mu-law (8 kHz) <-> signed PCM16 LE for Gemini Live.
// Input interpolation preserves timing. Output uses a streaming low-pass FIR
// before decimation from 24 kHz to 8 kHz, avoiding chunk-boundary artifacts.
function decodeMuLaw(b) {
  const u=(~b)&255;
  const n=(((u&15)<<3)+132)<<((u>>4)&7);
  return (u&128)?132-n:n-132;
}
function encodeMuLaw(sample) {
  let x=Math.max(-32635,Math.min(32635,Math.round(sample)));
  const mask=x<0?0x7f:0xff;
  x=Math.abs(x)+132;
  let exponent=0;
  for(let v=x>>7;v>1;v>>=1)exponent++;
  const mantissa=(x>>(exponent+3))&15;
  return ((exponent<<4)|mantissa)^mask;
}
const taps=Array.from({length:31},(_,i)=>{
  const x=i-15, fc=3300/24000;
  return (x===0?2*fc:Math.sin(2*Math.PI*fc*x)/(Math.PI*x))*(0.54-0.46*Math.cos(2*Math.PI*i/30));
});
const sum=taps.reduce((a,b)=>a+b,0);
for(let i=0;i<taps.length;i++)taps[i]/=sum;
function createAudioBridge(){
  let prev=null, history=new Float64Array(taps.length), pos=0, phase=0, leftover=null;
  return {
    toGemini(base64){
      const data=Buffer.from(base64,'base64'), pcm=Buffer.alloc(data.length*4);
      for(let i=0;i<data.length;i++){
        const cur=decodeMuLaw(data[i]);
        pcm.writeInt16LE(prev===null?cur:Math.round((prev+cur)/2),i*4);
        pcm.writeInt16LE(cur,i*4+2);
        prev=cur;
      }
      return pcm.toString('base64');
    },
    toTwilio(base64){
      let bytes=Buffer.from(base64,'base64');
      if(leftover!==null){bytes=Buffer.concat([Buffer.from([leftover]),bytes]);leftover=null;}
      if(bytes.length%2){leftover=bytes[bytes.length-1];bytes=bytes.subarray(0,-1);}
      const output=Buffer.alloc(Math.ceil(bytes.length/6));let written=0;
      for(let i=0;i<bytes.length;i+=2){
        history[pos]=bytes.readInt16LE(i);pos=(pos+1)%history.length;
        if(++phase!==3)continue;
        phase=0;let sample=0;
        for(let j=0;j<taps.length;j++)sample+=history[(pos+j)%history.length]*taps[j];
        output[written++]=encodeMuLaw(sample);
      }
      return output.subarray(0,written).toString('base64');
    },
    resetOutput(){history.fill(0);pos=0;phase=0;leftover=null;}
  };
}
module.exports={createAudioBridge,decodeMuLaw,encodeMuLaw};
