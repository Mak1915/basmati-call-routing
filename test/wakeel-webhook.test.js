'use strict';
// Real server with signed webhook + local fake Twilio and Apps Script. No external API calls.
const {test}=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http'),crypto=require('node:crypto'),{spawn}=require('node:child_process');
const {createFakeSheets}=require('./fake-sheets');
const root=path.join(__dirname,'..');
if(fs.existsSync(path.join(root,'.env')))throw Error('Run against a clean checkout without live .env credentials.');
const script=['Code.gs','GroupEngine.gs','GroupWorkflow.gs','WakeelRouter.gs','WakeelRouterStore.gs'].map(f=>fs.readFileSync(path.join(root,'apps-script',f),'utf8')).join('\n').replace('PASTE_SECRET_HERE','test-only-secret');
const phone='+966500000001',from='whatsapp:+14155238886',token='test-only-twilio-token',secret='test-only-secret',date=new Date(Date.now()+120*86400000).toISOString().slice(0,10);
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn){for(let i=0;i<150;i++){const result=await fn();if(result)return result;await wait(50);}throw Error('Timed out');}
function listen(s){return new Promise((resolve,reject)=>{s.once('error',reject);s.listen(0,'127.0.0.1',()=>resolve(s.address().port));});}
async function close(s){await new Promise(r=>s.close(r));}
test('signed restricted pilot: 3 isolated requests, ambiguous yes, group shifts, replay, review auth, unchanged bookings',async()=>{
 const fake=createFakeSheets(script),sent=[],calls=[];
 const mock=http.createServer(async(req,res)=>{
   let b='';for await(const chunk of req)b+=chunk;res.setHeader('content-type','application/json');
   if(req.url==='/sheet'){calls.push(JSON.parse(b).action);return res.end(JSON.stringify(fake.doPost(b)));}
   if(req.url==='/2010-04-01/Accounts/ACtest/Messages.json'){sent.push(Object.fromEntries(new URLSearchParams(b)));return res.end(JSON.stringify({sid:'SMmock'+sent.length,status:'queued'}));}
   res.statusCode=404;res.end('{}');
 });
 const mockPort=await listen(mock),mockUrl='http://127.0.0.1:'+mockPort;
 const portProbe=http.createServer();const port=await listen(portProbe);await close(portProbe);
 const publicUrl='http://127.0.0.1:'+port,dir=fs.mkdtempSync(path.join(os.tmpdir(),'wakeel-test-'));
 let child;
 try{
  child=spawn(process.execPath,['server.js'],{cwd:root,env:{PATH:process.env.PATH,HOME:process.env.HOME,PORT:String(port),DATA_DIR:dir,TEST_CALLS:'0',AUTO_REMINDERS:'0',AUTO_RECOVER:'0',PUBLIC_URL:publicUrl,DASHBOARD_USER:'pilot',DASHBOARD_PASSWORD:'test-password',WA_BOOKING_AUTOMATION:'1',WA_ROUTER_PILOT:'1',WA_GROUP_WORKFLOW:'0',WA_AUTO_RESCHEDULE_DEMO:'0',DEMO_CUSTOMER_WHATSAPP:phone,TWILIO_ACCOUNT_SID:'ACtest',TWILIO_AUTH_TOKEN:token,TWILIO_WHATSAPP_FROM:from,TWILIO_API_BASE:mockUrl,SHEET_WEBHOOK_URL:mockUrl+'/sheet',SHEET_SECRET:secret,GEMINI_API_BASE:mockUrl},stdio:'pipe'});
  await until(async()=>{try{return (await fetch(publicUrl+'/healthz')).ok;}catch{return false;}});
  const auth='Basic '+Buffer.from('pilot:test-password').toString('base64');
  const sig=(params)=>crypto.createHmac('sha1',token).update(publicUrl+'/twilio/whatsapp'+Object.keys(params).sort().map(k=>k+params[k]).join('')).digest('base64');
  const msg=(n,Body,owner=phone,valid=true)=>{const p={From:'whatsapp:'+owner,To:from,MessageSid:'SM'+n.toString().padStart(32,'0'),Body};return fetch(publicUrl+'/twilio/whatsapp',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded','x-twilio-signature':valid?sig(p):'bad'},body:new URLSearchParams(p)});};
  a.equal((await msg(900,'Book hotel',phone,false)).status,403);
  a.equal((await msg(901,'Book hotel','+966500000002')).status,200);
  await wait(100);a.equal(sent.length,0);
  a.equal((await msg(1,'Book dental appointment '+date+' at 16:00')).status,200);
  await until(()=>sent.length===1);const dent=sent[0].Body.match(/CONFIRM (W-[A-F0-9]{12}-1)/)[1];
  await msg(2,'Book hotel '+date+' to '+new Date(Date.parse(date+'T12:00:00Z')+2*86400000).toISOString().slice(0,10)+' for 15 guests');
  await until(()=>sent.length===2);const hotel=sent[1].Body.match(/CONFIRM (W-[A-F0-9]{12}-1)/)[1];a.notEqual(dent,hotel);
  await msg(3,'yes');await until(()=>sent.length===3);a.match(sent[2].Body,/Which proposal/);
  await msg(4,'CONFIRM '+hotel);await until(()=>sent.length===4);a.match(sent[3].Body,/NOT a confirmed booking/);
  const beforeReplay=calls.filter(x=>x==='wakeelRouterInbound').length;
  await msg(4,'CONFIRM '+dent);await wait(200);a.equal(sent.length,4);a.equal(calls.filter(x=>x==='wakeelRouterInbound').length,beforeReplay);
  // Seed fictional bookings and registry via the same Apps Script state.
  for(let i=1;i<=15;i++){const id='B'+String(i).padStart(3,'0');a.equal(fake.doPost(JSON.stringify({secret,action:'upsertAppointment',appointment:{id,date,time:'08:00',status:'Booked',phone}})).ok,true);}
  fake.sheet('Group Registry').data.push(['G1',phone,Array.from({length:15},(_,i)=>'B'+String(i+1).padStart(3,'0')).join(','),'TRUE','TRUE','TRUE','TRUE']);
  const booked=JSON.stringify(fake.sheet('Appointments').data);
  await msg(5,'move B001 10 days earlier; B002 and B003 2 hours later');await until(()=>sent.length===5);const grp=sent[4].Body.match(/CONFIRM (W-[A-F0-9]{12}-1)/)[1];a.match(sent[4].Body,/B002/);
  await msg(6,'CONFIRM '+grp);await until(()=>sent.length===6);a.match(sent[5].Body,/NOT a confirmed booking/);
  a.equal(JSON.stringify(fake.sheet('Appointments').data),booked);
  const denied=await fetch(publicUrl+'/api/wakeel-review');a.equal(denied.status,401);
  a.equal((await fetch(publicUrl+'/wakeel-review')).status,401);
  const page=await fetch(publicUrl+'/wakeel-review',{headers:{authorization:auth}});a.equal(page.status,200);a.match(await page.text(),/Staff review queue/);
  const preview=await fetch(publicUrl+'/wakeel-preview',{headers:{authorization:auth}});a.equal(preview.status,200);a.match(await preview.text(),/Offline test console/);
  const review=await fetch(publicUrl+'/api/wakeel-review',{headers:{authorization:auth}});a.equal(review.status,200);const r=await review.json();a.equal(r.total,2);a.deepEqual(r.requests.map(x=>x.service).sort(),['group','hotel']);
  await msg(7,'STOP');await until(()=>sent.length===7);a.match(sent[6].Body,/stopped/);
 }finally{if(child){child.kill();await new Promise(r=>child.once('exit',r));}await close(mock);fs.rmSync(dir,{recursive:true,force:true});}
});

test('pilot fails closed when the sender or account is missing or legacy automation conflicts',()=>{
 const {spawnSync}=require('node:child_process');
 const env={PATH:process.env.PATH,HOME:process.env.HOME,WA_ROUTER_PILOT:'1',WA_BOOKING_AUTOMATION:'1',PUBLIC_URL:'http://127.0.0.1:1',TWILIO_AUTH_TOKEN:'test-token',TWILIO_ACCOUNT_SID:'ACtest',TWILIO_WHATSAPP_FROM:from,DASHBOARD_PASSWORD:'test-password',SHEET_WEBHOOK_URL:'http://127.0.0.1:1/sheet',SHEET_SECRET:'test-secret',DEMO_CUSTOMER_WHATSAPP:phone,WA_GROUP_WORKFLOW:'0',WA_AUTO_RESCHEDULE_DEMO:'0'};
 for(const extra of [{TWILIO_ACCOUNT_SID:''},{TWILIO_WHATSAPP_FROM:''},{WA_AUTO_RESCHEDULE_DEMO:'1'},{WA_GROUP_WORKFLOW:'1'},{DEMO_CUSTOMER_WHATSAPP:''}]){
  const r=spawnSync(process.execPath,['server.js'],{cwd:root,env:{...env,...extra},encoding:'utf8',timeout:2500});
  a.equal(r.status,1,r.stderr);
  a.match(r.stderr,/Wakeel router pilot requires/);
 }
});
