'use strict';
const assert=require('node:assert/strict');
const {decodeMuLaw,encodeMuLaw,createAudioBridge}=require('../lib/voice-audio');
assert.equal(decodeMuLaw(0xff),0);
assert.equal(decodeMuLaw(0x7f),0);
assert.equal(decodeMuLaw(0x80),32124);
assert.equal(decodeMuLaw(0x00),-32124);
assert.equal(encodeMuLaw(0),0xff);
for(let i=0;i<256;i++){
  const x=decodeMuLaw(i);
  assert.equal(decodeMuLaw(encodeMuLaw(x)),x);
}
const a=createAudioBridge();
let p=Buffer.from(a.toGemini(Buffer.alloc(160,255).toString('base64')),'base64');
assert.equal(p.length,640);assert(p.every(x=>x===0));
const tone=Buffer.alloc(2400*2);
for(let i=0;i<2400;i++)tone.writeInt16LE(Math.round(12000*Math.sin(i*2*Math.PI*400/24000)),i*2);
const out=Buffer.from(a.toTwilio(tone.toString('base64')),'base64');
assert.equal(out.length,800);
assert(out.some(x=>decodeMuLaw(x)>10000));assert(out.some(x=>decodeMuLaw(x)<-10000));
const b=createAudioBridge();
const chunks=[tone.subarray(0,401),tone.subarray(401,1702),tone.subarray(1702)];
assert.deepEqual(Buffer.concat(chunks.map(x=>Buffer.from(b.toTwilio(x.toString('base64')),'base64'))),out);
b.resetOutput();assert(Buffer.from(b.toTwilio(Buffer.alloc(480).toString('base64')),'base64').every(x=>x===255));
console.log('PASS: G.711 known values, 8k to 16k, 24k to 8k, filter continuity, interruption reset');
