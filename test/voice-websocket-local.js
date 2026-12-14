'use strict';
const assert=require('node:assert/strict');
const {once,EventEmitter}=require('node:events');
const http=require('node:http');
const RealWS=require('ws');
const {createVoiceReceptionist}=require('../lib/voice-receptionist');
class MockAI extends EventEmitter {
  constructor(){super();this.readyState=0;MockAI.opened++;setImmediate(()=>{this.readyState=1;this.emit('open')});}
  send(raw){const e=JSON.parse(raw);if(e.setup)setImmediate(()=>this.emit('message',JSON.stringify({setupComplete:{}})));
  if(e.clientContent)setImmediate(()=>this.emit('message',JSON.stringify({serverContent:{modelTurn:{parts:[{inlineData:{mimeType:'audio/pcm;rate=24000',data:Buffer.alloc(480).toString('base64')}}]}}})));}
  close(){this.readyState=3;this.emit('close');}
}
MockAI.opened=0;MockAI.WebSocketServer=RealWS.WebSocketServer;
(async()=>{
 const id='CA'+'b'.repeat(32), from='+15551234567', call={id,from,steps:[]};
 const env={AI_RECEPTIONIST:'1',GEMINI_API_KEY:'fake-no-network',PUBLIC_URL:'https://example.test',TWILIO_AUTH_TOKEN:'fake',DASHBOARD_PASSWORD:'fake',VOICE_TEST_CALLERS:from};
 const v=createVoiceReceptionist({env,config:{clinicName:'Wakeel AI'},calls:new Map([[id,call]]),save(){},onRequest:async()=>{},wsModule:MockAI});
 const s=http.createServer((req,res)=>res.end('ok'));v.attach(s);s.listen(0,'127.0.0.1');await once(s,'listening');
 const url='ws://127.0.0.1:'+s.address().port+'/twilio/voice-ai-stream';
 const token=v.body(call).match(/name="ticket" value="([a-f0-9]+)"/)[1];
 try {
  let c=new RealWS(url);await once(c,'open');c.send(JSON.stringify({event:'start',start:{callSid:id,streamSid:'MZbad',customParameters:{ticket:'wrong'}}}));await once(c,'close');assert.equal(MockAI.opened,0);
  c=new RealWS(url);await once(c,'open');
  const received=once(c,'message');c.send(JSON.stringify({event:'start',start:{callSid:id,streamSid:'MZlocal',customParameters:{ticket:token}}}));
  const [raw]=await received;assert.equal(JSON.parse(raw).event,'media');assert.equal(call.answeredBy,'voice-ai');assert.equal(MockAI.opened,1);
  c.send(JSON.stringify({event:'dtmf',streamSid:'MZlocal',dtmf:{digit:'0'}}));await once(c,'close');assert.equal(call.voiceAI.exit,'transfer');
  console.log('PASS: real local WebSocket upgrade, unauthorized ticket denied, mocked upstream audio, DTMF transfer');
 } finally {s.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
