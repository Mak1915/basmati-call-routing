'use strict';
const assert=require('node:assert/strict');
const EventEmitter=require('events');
const {createVoiceReceptionist,requestData}=require('../lib/voice-receptionist');
class Socket extends EventEmitter {
  constructor(url,options){super();this.url=url;this.options=options;this.readyState=1;this.sent=[];Socket.instances.push(this);}
  send(s){this.sent.push(JSON.parse(s));}
  close(){if(this.readyState===3)return;this.readyState=3;this.emit('close');}
  event(e){this.emit('message',Buffer.from(JSON.stringify(e)));}
}
Socket.instances=[];
class WSS extends EventEmitter{constructor(){super();WSS.instance=this;} handleUpgrade(r,s,h,f){f(s);}}
Socket.WebSocketServer=WSS;
async function test(){
 const id='CA'+'a'.repeat(32), number='+15551234567';
 const call={id,from:number,steps:[]};
 let saved=0,requests=0;
 const env={AI_RECEPTIONIST:'1',GEMINI_API_KEY:'fake-test-key',PUBLIC_URL:'https://example.test',TWILIO_AUTH_TOKEN:'fake',DASHBOARD_PASSWORD:'fake',VOICE_TEST_CALLERS:number};
 const now=()=>Date.parse('2026-12-14T09:00:00+03:00');
 const deps={env,config:{clinicName:'Wakeel AI'},calls:new Map([[id,call]]),save:()=>saved++,onRequest:async()=>{requests++;},wsModule:Socket,clock:now};
 const data={patient:'Test patient',date:'2026-12-15',time:'15:30',treatment:'Consultation',language:'en',confirmed:true};
 assert(requestData(data,call,now).ok);
 assert(!requestData({...data,confirmed:false},call,now).ok);
 assert(!requestData({...data,date:'2025-12-10'},call,now).ok);
 assert(!requestData({...data,date:'2026-12-15junk'},call,now).ok);
 assert.equal(requestData({...data,patient:'=1+1'},call,now).fields.patientName,"'=1+1");
 assert(!createVoiceReceptionist({...deps,env:{...env,AI_RECEPTIONIST:'0'}}).ready);
 assert(!createVoiceReceptionist({...deps,env:{...env,VOICE_TEST_CALLERS:''}}).ready);
 assert(!createVoiceReceptionist({...deps,env:{...env,GEMINI_API_KEY:''}}).ready);
 const v=createVoiceReceptionist(deps);assert(v.ready);
 assert(v.canAnswer({CallSid:id,From:number}));assert(!v.canAnswer({CallSid:id,From:'+15557654321'}));
 const server=new EventEmitter();assert(v.attach(server));
 const xml=v.body(call);assert(xml.includes('/twilio/voice-ai-stream'));assert(xml.includes('/twilio/voice-ai-end'));
 const ticket=xml.match(/name="ticket" value="([a-f0-9]+)"/)[1];
 const bad=new Socket();WSS.instance.emit('connection',bad);
 bad.event({event:'start',start:{callSid:id,streamSid:'MZbad',customParameters:{ticket:'bad'}}});
 assert.equal(bad.readyState,3);
 const tw=new Socket();WSS.instance.emit('connection',tw);
 tw.event({event:'start',start:{callSid:id,streamSid:'MZtest',customParameters:{ticket}}});
 const ai=Socket.instances.at(-1);assert.match(ai.url,/wss:\/\/generativelanguage.googleapis.com/);
 ai.emit('open');assert.equal(ai.sent[0].setup.model,'models/gemini-4-live');assert.equal(ai.sent[0].setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName,'Rina');assert.equal(ai.sent[0].setup.generationConfig.thinkingConfig.thinkingLevel,'MINIMAL');
 ai.event({setupComplete:{}});assert.equal(call.answeredBy,'voice-ai');
 assert(ai.sent[1].clientContent.turnComplete);
 tw.event({event:'media',streamSid:'MZtest',media:{payload:'AAAA'}});
 assert.equal(ai.sent.at(-1).realtimeInput.audio.mimeType,'audio/pcm;rate=16000');assert.equal(Buffer.from(ai.sent.at(-1).realtimeInput.audio.data,'base64').length,12);
 ai.event({serverContent:{modelTurn:{parts:[{inlineData:{mimeType:'audio/pcm;rate=24000',data:Buffer.alloc(480).toString('base64')}},{text:'ignored text'}]}}});
 assert(tw.sent.some(m=>m.event==='media'));assert(tw.sent.some(m=>m.event==='mark'));
 ai.event({serverContent:{interrupted:true}});
 assert(tw.sent.some(m=>m.event==='clear'));
 const response={toolCall:{functionCalls:[{id:'tool1',name:'request_appointment',args:data}]}};
 ai.event(response);await new Promise(r=>setImmediate(r));assert.equal(requests,1);
 assert(ai.sent.some(m=>m.toolResponse?.functionResponses[0].response.status==='request_saved_for_staff_review_not_booked'));
 ai.event(response);await new Promise(r=>setImmediate(r));assert.equal(requests,1);
 ai.event({toolCall:{functionCalls:[{id:'tool2',name:'request_appointment',args:data}]}});await new Promise(r=>setImmediate(r));assert.equal(requests,1);
 ai.event({toolCall:{functionCalls:[{id:'tool3',name:'request_appointment',args:data}]}});ai.event({toolCallCancellation:{ids:['tool3']}});await new Promise(r=>setImmediate(r));assert(!ai.sent.some(m=>m.toolResponse?.functionResponses.some(f=>f.id==='tool3')));
 const replay=new Socket();WSS.instance.emit('connection',replay);
 replay.event({event:'start',start:{callSid:id,streamSid:'MZreplay',customParameters:{ticket}}});
 assert.equal(replay.readyState,3);
 tw.event({event:'dtmf',streamSid:'MZtest',dtmf:{digit:'0'}});assert.equal(call.voiceAI.exit,'transfer');assert.equal(tw.readyState,3);assert.equal(ai.readyState,3);
 assert(saved>0);
 const second=v.body(call).match(/name="ticket" value="([a-f0-9]+)"/)[1];
 const tw2=new Socket();WSS.instance.emit('connection',tw2);
 tw2.event({event:'start',start:{callSid:id,streamSid:'MZfallback',customParameters:{ticket:second}}});
 const ai2=Socket.instances.at(-1);ai2.emit('open');ai2.event({error:{message:'mock upstream rejected'}});
 assert.equal(call.voiceAI.exit,'fallback');assert.equal(tw2.readyState,3);

 console.log('PASS: allowlist, one-time tickets, PCM conversion, interruption, request validation, duplicate suppression, handoff');
}
test().catch(e=>{console.error(e);process.exitCode=1;});
