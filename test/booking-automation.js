'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
if(fs.existsSync(path.join(__dirname,'../.env')))throw Error('Run in a clean checkout without live credentials.');
process.env.GEMINI_API_KEY='';
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'wakeel-booking-test-'));
process.env.DATA_DIR=temp;
const util=require('../lib/util');
const {createFakeSheets}=require('./fake-sheets');
const {createBookingAutomation}=require('../lib/booking-automation');
const {createWhatsApp}=require('../lib/whatsapp');
const fake=createFakeSheets(fs.readFileSync(require('path').join(__dirname,'../apps-script/Code.gs'),'utf8').replace('PASTE_SECRET_HERE','secret'));
const req=(action,fields={})=>{const r=fake.doPost(JSON.stringify({secret:'secret',action,...fields}));assert.equal(r.ok,true,JSON.stringify(r));return Promise.resolve(r);};
const sheet={
  configured:true,listAppointments:()=>req('listAppointments'),
  claimWhatsApp:(id,fields)=>req('claimWhatsApp',{id,fields}),
  finishWhatsApp:(id,fields)=>req('finishWhatsApp',{id,fields}),
  applyWhatsAppReply:(id,fields)=>req('applyWhatsAppReply',{id,fields}),
  optOutWhatsApp:(phone,sid)=>req('optOutWhatsApp',{phone,sid})
};
const ids={confirmation_en:'HX'+'1'.repeat(32),confirmation_ar:'HX'+'2'.repeat(32),reminder_en:'HX'+'3'.repeat(32),reminder_ar:'HX'+'4'.repeat(32)};
const now=Date.now(); let simulated=now; const dateTime=util.stamp(now+12*3600000).split(' ');
const sent=[];let approved=false;
const originalFetch=global.fetch;
global.fetch=async (url,opts)=>{
  if(url==='https://sheet.example/test') {
    const data=fake.doPost(opts.body);
    return {text:async()=>JSON.stringify(data)};
  }
  if(url.includes('/ApprovalRequests'))return {ok:true,json:async()=>({whatsapp:{status:approved?'approved':'received'}})};
  const f=Object.fromEntries(opts.body);
  if('Body' in f){assert(!('ContentSid' in f));sent.push(f);return {ok:true,json:async()=>({sid:'SM'+'b'.repeat(32)})};}
  assert(!('MediaUrl' in f));
  assert.equal(Object.keys(JSON.parse(f.ContentVariables)).length,4);
  assert(!f.ContentVariables.includes('private treatment'));
  sent.push(f);
  return {ok:true,json:async()=>({sid:'SM'+'a'.repeat(32)})};
};
const wa=createWhatsApp({sid:'ACexample',token:'token',from:'+12174961882'});
const make=demoPhone=>createBookingAutomation({sheet,wa,templates:ids,business:'Wakeel AI',demoPhone,clock:()=>simulated});
const upsert=(id,phone,lang,consent,extra={})=>req('upsertAppointment',{appointment:{id,phone,patient:'Muqadam',status:'Booked',language:lang,date:dateTime[0],time:dateTime[1],waConsentPhone:consent?phone:'',treatment:'private treatment',...extra}});
const get=async id=>(await sheet.listAppointments()).rows.find(r=>r.id===id);
const inbound=(phone,body,n,to=wa.from)=>({From:'whatsapp:'+phone,To:'whatsapp:'+to,Body:body,MessageSid:'SM'+n.toString(16).padStart(32,'0')});
(async()=>{
 const a=make();
 const en='+12025550101', ar='+12025550102', no='+12025550103';
 await upsert('EN',en,'English',true);
 await upsert('AR',ar,'Arabic',true);
 await upsert('NO',no,'English',false);
 await upsert('TEST-1','+12025550104','English',true);
 await upsert('CANCELLED','+12025550105','English',true,{status:'Cancelled'});
 assert.equal((await a.scan()).sent,0,'unapproved blocked');
 approved=true;
 assert.equal((await a.scan({reminders:false})).sent,2);
 assert.equal(sent[0].ContentSid,ids.confirmation_en);
 assert.equal(sent[1].ContentSid,ids.confirmation_ar);
 assert.equal(JSON.parse(sent[0].ContentVariables)['2'],'Wakeel AI');
 assert.equal((await a.scan({reminders:false})).sent,0,'repeat no duplicate');
 assert.equal((await make().scan()).sent,0,'no immediate reminder after a confirmation');
 simulated+=3600000;
 assert.equal((await make().scan()).sent,2,'reminders survive new service instance');
 assert.equal((await make().scan()).sent,0,'repeat reminder blocked');
 assert.equal(await a.inbound(inbound(en,'CONFIRM',1,'+12170000000')),'','wrong destination');
 assert.match(await a.inbound(inbound(en,'CONFIRM',1)),/confirmed/);
 assert.equal((await get('EN')).reply,'Approved');
 assert.equal(await a.inbound(inbound(en,'CONFIRM',1)),'','duplicate webhook');
 assert.match(await a.inbound(inbound(ar,'تعديل',2)),/تغيير الموعد/);
 assert.equal((await get('AR')).reply,'Reschedule requested');
 assert.match(await a.inbound(inbound(en,'hi',3)),/Welcome to Wakeel AI/);
 assert.equal((await get('EN')).reply,'Approved','a greeting cannot modify an appointment');
 assert.match(await a.inbound(inbound(en,'CANCEL',4)),/cancellation request/);
 assert.equal((await get('EN')).reply,'Cancel requested');
 assert.equal(await a.inbound(inbound(en,'CONFIRM',1)),'','older replay ignored');
 assert.match(await a.inbound(inbound(en,'STOP',5)),/stopped/);
 assert.equal((await get('EN')).waConsentPhone,'');
 await upsert('DEMO_NOT','+12025550107','English',true);
 assert.equal((await make(en).scan()).sent,0,'demo mode never redirects to other number');
 assert.equal((await get('NO')).confirmation,'');
 // Verify that the real HTTP route rejects unsigned and accepts signed Twilio callbacks.
 await upsert('SIG','+12025550108','English',true);
 await make().scan({reminders:false});
 Object.assign(process.env,{WA_BOOKING_AUTOMATION:'1',PUBLIC_URL:'https://wakeel.example',TWILIO_ACCOUNT_SID:'ACexample',TWILIO_AUTH_TOKEN:'token',DASHBOARD_PASSWORD:'secret',TWILIO_WHATSAPP_FROM:wa.from,SHEET_WEBHOOK_URL:'https://sheet.example/test',SHEET_SECRET:'secret',DEMO_CUSTOMER_WHATSAPP:'',AUTO_RECOVER:'0'});
 const {server}=require('../server');
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try {
   const route='/twilio/whatsapp', target='http://127.0.0.1:'+server.address().port+route;
   const params=inbound('+12025550108','CONFIRM',6);
   const form=new URLSearchParams(params);
   const sign=require('node:crypto').createHmac('sha1','token').update('https://wakeel.example'+route+Object.keys(params).sort().map(k=>k+params[k]).join('')).digest('base64');
   assert.equal((await originalFetch(target,{method:'POST',body:form})).status,403);
   const r=await originalFetch(target,{method:'POST',body:form,headers:{'X-Twilio-Signature':sign}});
   assert.equal(r.status,200);
   assert.doesNotMatch(await r.text(),/<Message>/,'webhook acknowledges immediately; reply uses REST');
   const deadline=Date.now()+3000;while((await get('SIG')).reply!=='Approved'&&Date.now()<deadline)await new Promise(r=>setTimeout(r,20));
   assert.equal((await get('SIG')).reply,'Approved');
   const replies=sent.filter(x=>x.To==='whatsapp:+12025550108'&&x.Body);
   assert.equal(replies.length,1);assert.match(replies[0].Body,/confirmed/);
 }finally{await new Promise(resolve=>server.close(resolve));}
 console.log('PASS: pending approval blocked, correct bilingual ContentSid and variables, opt-in, no clinical detail, persistent send claims, reminders, authenticated sender fields, bilingual replies, requests, STOP, replay and demo isolation.');
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{global.fetch=originalFetch;fs.rmSync(temp,{recursive:true,force:true});});
