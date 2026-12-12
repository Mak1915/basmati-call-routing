'use strict';
// Manual, authenticated WhatsApp desk. Twilio is the source of truth for incoming
// replies and delivery status; no new inbound webhook or persistent local copy needed.
const {toLatinDigits}=require('./util');
const {createWhatsApp}=require('./whatsapp');
function phone(raw){
 const s=toLatinDigits(raw).trim();
 if(!/^[+\d\s()-]+$/.test(s))return null;
 let d=s.replace(/\D/g,'');
 if(/^05\d{8}$/.test(d))d='966'+d.slice(1);
 else if(s.startsWith('+')){}
 else if(d.startsWith('00'))d=d.slice(2);
 else return null;
 return /^[1-9]\d{7,14}$/.test(d)?'+'+d:null;
}
const endpoint=(base,sid)=>base+'/2010-04-01/Accounts/'+encodeURIComponent(sid)+'/Messages.json';
function createWhatsAppDesk(opts={}){
 const demo=!!opts.demo, sid=opts.sid||'', token=opts.token||'';
 const from=phone(String(opts.from||'').replace(/^whatsapp:/i,''));
 const configured=!!(sid&&token&&from);
 const sender=from?'whatsapp:'+from:'';
 const base=(opts.base||'https://api.twilio.com').replace(/\/+$/,'');
 const wa=createWhatsApp({sid,token,from,base});
 const fetcher=opts.fetcher||fetch, seen=new Map(), records=[];
 const status=()=>({configured:configured||demo,mode:demo?'local-demo':from==='+14155238886'||opts.demoCustomer?'sandbox/test':'business',sender:demo?'Demo only':from||'',draftAvailable:demo||!!opts.aiKey,automaticReminders:!!opts.autoReminders,demoRecipient:phone(opts.demoCustomer)});
 const bad=(msg,code=400)=>Object.assign(new Error(msg),{status:code});
 const assertReady=()=>{if(!configured&&!demo)throw bad('WhatsApp sender is not configured.',503)};
 function normalizeMessage(row){
  const f=String(row.from||''),t=String(row.to||'');
  if(!f.startsWith('whatsapp:')||!t.startsWith('whatsapp:')||!(f===sender||t===sender))return null;
  const incoming=t===sender, peer=phone((incoming?f:t).slice(9));
  if(!peer)return null;
  return {id:String(row.sid||''),phone:peer,direction:incoming?'incoming':'outgoing',text:String(row.body||'').slice(0,1600),status:String(row.status||''),at:row.date_sent||row.date_created||'',media:Number(row.num_media)||0,errorCode:row.error_code||null};
 }
 async function list(raw){
  assertReady();const peer=raw?phone(raw):null;if(raw&&!peer)throw bad('Enter a valid phone number with country code.');
  if(demo)return {items:records.filter(m=>!peer||m.phone===peer).slice(-100).reverse(),demo:true,hasMore:false};
  const get=async(filter)=>{
   const p=new URLSearchParams({...filter,PageSize:'50'});
   const r=await fetcher(endpoint(base,sid)+'?'+p,{headers:{Authorization:'Basic '+Buffer.from(sid+':'+token).toString('base64')},redirect:'error',signal:AbortSignal.timeout(15000)});
   if(!r.ok)throw bad('Twilio could not load message history (HTTP '+r.status+').',502);
   const data=await r.json();return {rows:Array.isArray(data.messages)?data.messages:[],more:!!data.next_page_uri};
  };
  const [out,inc]=await Promise.all([get({From:sender,...(peer?{To:'whatsapp:'+peer}:{})}),get({To:sender,...(peer?{From:'whatsapp:'+peer}:{})})]);
  const unique=new Map();
  for(const row of [...out.rows,...inc.rows]){const m=normalizeMessage(row);if(m&&m.id&&(!peer||m.phone===peer))unique.set(m.id,m);}
  return {items:[...unique.values()].sort((a,b)=>Date.parse(b.at)-Date.parse(a.at)),hasMore:out.more||inc.more,demo:false};
 }
 async function send(input){
  assertReady();const to=phone(input.to),body=typeof input.body==='string'?input.body.trim():'';
  if(!to||to===from)throw bad('Enter a valid customer WhatsApp number, including country code.');
  if(!body||body.length>1500)throw bad('Message must contain 1–1500 characters.');
  if(input.confirm!==true||input.consent!==true)throw bad('Confirm the exact recipient and that they have agreed to WhatsApp contact.');
  const id=String(input.requestId||'');if(!/^[A-Za-z0-9_-]{16,100}$/.test(id))throw bad('Missing message request ID. Refresh and try again.');
  if(seen.has(id))throw bad('This request was already submitted. Refresh history before sending again.',409);
  if(seen.size>=2000)seen.delete(seen.keys().next().value);seen.set(id,Date.now());
  if(demo){records.push({id:'DEMO-'+id,phone:to,direction:'outgoing',text:body,status:'demo — not sent',at:new Date().toISOString(),media:0});return {ok:true,demo:true,status:'demo — not sent'};}
  // No silent rerouting to a demo number: the operator confirms the exact destination.
  // For sandbox delivery Twilio enforces the joined recipient and service window.
  const result=await wa.send(to,body);
  if(!result.ok)throw bad(result.error||'Twilio rejected message. Check message history before retrying.',502);
  return {ok:true,demo:false,sid:result.sid,status:'submitted to Twilio'};
 }
 async function draft(input){
  const instruction=typeof input.instruction==='string'?input.instruction.trim():'';
  const lang=input.language==='ar'?'Arabic':'English';
  if(!instruction||instruction.length>1000)throw bad('Enter a short draft instruction (1–1000 characters).');
  if(demo)return {draft:lang==='Arabic'?'مرحباً، شكراً لتواصلك مع وكيل. يسعدنا مساعدتك. يرجى إخبارنا كيف يمكننا خدمتك.':'Hello, thank you for contacting Wakeel AI. Please let us know how we can help you.',demo:true};
  if(!opts.aiKey)throw bad('AI drafting is not configured. You can still write your message manually.',503);
  const aiBase=(opts.aiBase||'https://generativelanguage.googleapis.com').replace(/\/+$/,'');
  const model=opts.aiModel||'gemini-3.8-flash';
  const prompt='Draft one short professional WhatsApp message in '+lang+' for a business. Output only message text, no headings. Do not invent booking details, promises, medical advice, discounts, links or names. Use placeholders for missing details. This is a draft for human review and never sends anything. Instruction: '+instruction;
  const r=await fetcher(aiBase+'/v1beta/models/'+encodeURIComponent(model)+':generateContent',{method:'POST',headers:{'Content-Type':'application/json','x-goog-api-key':opts.aiKey},body:JSON.stringify({contents:[{parts:[{text:prompt}]}],generationConfig:{maxOutputTokens:500}}),signal:AbortSignal.timeout(25000),redirect:'error'});
  if(!r.ok)throw bad('AI drafting unavailable (HTTP '+r.status+'). You can write manually.',502);
  const data=await r.json();const text=(data.candidates?.[0]?.content?.parts||[]).filter(p=>!p.thought&&typeof p.text==='string').map(p=>p.text).join('').trim().slice(0,1500);
  if(!text)throw bad('AI returned no draft. Try a shorter instruction.',502);
  return {draft:text,demo:false};
 }
 return {status,list,send,draft};
}
module.exports={createWhatsAppDesk,phone};
