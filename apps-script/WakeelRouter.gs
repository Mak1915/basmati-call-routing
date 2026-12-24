/* Wakeel AI pilot: shared pure router. No booking or payment mutation. */
var WakeelRouter = (function(){
'use strict';
const TTL=30*60*1000, LIMIT=16;
const SERVICES={
 dental:/\b(?:dent(?:al|ist)|teeth|tooth|orthodontic)\b|اسنان|طبيب اسنان|عيادة اسنان/,
 hotel:/\b(?:hotel|hotels|room|rooms|accommodation|resort)\b|فندق|فنادق|غرفة|غرف/,
 ticketing:/\b(?:flight|flights|airline|ticket|tickets|airfare)\b|تذاكر|تذكرة|طيران|رحلة/,
 real_estate:/\b(?:real estate|property|apartment|villa|viewing)\b|عقار|عقارات|شقة|فيلا|معاينة/,
 salon:/\b(?:salon|saloon|barber|haircut|spa)\b|صالون|حلاق|حلاقة/,
 home_service:/\b(?:electrician|plumber|carpenter|technician|repair)\b|كهربائي|سباك|نجار|فني|صيانة/,
 restaurant:/\b(?:restaurant|dinner|table reservation)\b|مطعم|حجز طاولة/
};
const clone=x=>JSON.parse(JSON.stringify(x));
const normal=s=>String(s||'').normalize('NFKC').replace(/[٠-٩]/g,c=>String(c.charCodeAt(0)-1632)).replace(/[۰-۹]/g,c=>String(c.charCodeAt(0)-1776)).replace(/[أإآ]/g,'ا').replace(/[\u064b-\u065f\u0640]/g,'').replace(/\s+/g,' ').trim().toLowerCase();
const arabic=s=>/[\u0600-\u06ff]/.test(s);
const labels={dental:'Dental',hotel:'Hotel',ticketing:'Ticketing',real_estate:'Real estate',salon:'Salon',home_service:'Home service',restaurant:'Restaurant',group:'Group change'};
const arLabels={dental:'الأسنان',hotel:'الفندق',ticketing:'التذاكر',real_estate:'العقارات',salon:'الصالون',home_service:'الخدمات المنزلية',restaurant:'المطعم',group:'تغيير المجموعة'};
const ref=s=>/^W-[A-F0-9]{12}$/.test(s);
const ymd=s=>/^20\d\d-\d\d-\d\d$/.test(s)&&!isNaN(Date.parse(s+'T12:00:00Z'))&&new Date(s+'T12:00:00Z').toISOString().slice(0,10)===s;
const hm=s=>/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(s);
const dt=(d,t='00:00')=>Date.parse(d+'T'+t+':00+03:00');
const saudi=now=>new Date(now+3*3600000).toISOString().slice(0,10);
function offset(date,time,amount,unit){
 if(!ymd(date)||!hm(time)||!Number.isInteger(amount)||!amount)return null;
 const d=new Date(date+'T'+time+':00Z');
 if(unit==='months'){
   const day=d.getUTCDate();d.setUTCDate(1);d.setUTCMonth(d.getUTCMonth()+amount);
   const last=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,0)).getUTCDate();d.setUTCDate(Math.min(day,last));
 } else d.setTime(+d+amount*(unit==='hours'?3600000:unit==='days'?86400000:NaN));
 if(!Number.isFinite(+d))return null;
 const iso=d.toISOString();return {date:iso.slice(0,10),time:iso.slice(11,16)};
}
const unitMap={hour:'hours',hours:'hours',ساعة:'hours',ساعات:'hours',ساعه:'hours',day:'days',days:'days',يوم:'days',ايام:'days',month:'months',months:'months',شهر:'months',اشهر:'months',شهور:'months'};
const nums={one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10,a:1};
const bounded=(n,u)=>Number.isInteger(n)&&n>=1&&n<=({hours:168,days:365,months:12}[u]||0);
function shiftParse(s){
 s=normal(s);
 if(/\b(?:not|don't|dont|or|instead|example|maybe)\b|(?:^| )(?:لا|او|ربما)(?: |$)/.test(s))return null;
 let m=/(\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten|a)\s+(hours?|days?|months?|ساعة|ساعه|ساعات|يوم|ايام|شهر|اشهر|شهور)\s+(earlier|later|before|after|ahead|back|قبل|بعد)/.exec(s);
 let n,u,sign;
 if(m){n=nums[m[1]]||Number(m[1]);u=unitMap[m[2]];sign=/earlier|before|قبل/.test(m[3])?-1:/later|after|بعد/.test(m[3])?1:0;}
 else {m=/(earlier|later|before|after|تقديم|تاجيل)\s+(\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten|a)\s+(hours?|days?|months?|ساعة|ساعه|ساعات|يوم|ايام|شهر|اشهر|شهور)/.exec(s);if(m){n=nums[m[2]]||Number(m[2]);u=unitMap[m[3]];sign=/earlier|before|تقديم/.test(m[1])?-1:1;}}
 if(!m){m=/(تقديم|تاجيل)\s+(?:b\d{3,12}\s+)?(ساعتين|يومين|شهرين)/.exec(s);if(m){n=2;u={ساعتين:'hours',يومين:'days',شهرين:'months'}[m[2]];sign=m[1]==='تقديم'?-1:1;}}
 return bounded(n,u)&&sign?{unit:u,amount:n*sign}:null;
}
function services(s){return Object.keys(SERVICES).filter(k=>SERVICES[k].test(s));}
function newState(){return {requests:[]};}
function parseFields(s,now){
 const f={}, dates=[...s.matchAll(/\b20\d\d-\d\d-\d\d\b/g)].map(m=>m[0]);
 if(dates.length>2||dates.some(d=>!ymd(d)))return {error:'date'};
 if(dates.length){f.date=dates[0];if(dates.length===2)f.endDate=dates[1];}
 else if(/\btomorrow\b|غدا|بكرة/.test(s))f.date=offset(saudi(now),'12:00',1,'days').date;
 else if(/\btoday\b|اليوم/.test(s))f.date=saudi(now);
 else {const rel=/\bin\s+(\d{1,3})\s+(days?|months?)\b|بعد\s+(\d{1,3})\s+(يوم|ايام|شهر|اشهر|شهور)/.exec(s);if(rel){const n=Number(rel[1]||rel[3]),u=unitMap[rel[2]||rel[4]];if(!bounded(n,u))return {error:'date'};f.date=offset(saudi(now),'12:00',n,u).date;}}
 const clock=[...s.matchAll(/\b([01]?\d|2[0-3]):([0-5]\d)\s*(am|pm)?\b/g)];
 if(clock.length>1)return {error:'time'};
 if(clock.length){let h=+clock[0][1];const mer=clock[0][3];if(mer){if(h<1||h>12)return {error:'time'};h=(h%12)+(mer==='pm'?12:0);}f.time=String(h).padStart(2,'0')+':'+clock[0][2];}
 else {const c=/\b(1[0-2]|[1-9])\s*(am|pm)\b/.exec(s);if(c)f.time=String((+c[1]%12)+(c[2]==='pm'?12:0)).padStart(2,'0')+':00';}
 // JS word boundaries do not apply to Arabic; match the explicit count noun instead.
 const q=s.match(/(?:\bfor\s+|لعدد\s+)?(\d{1,3})\s*(?:guests?\b|people\b|persons?\b|passengers?\b|patients?\b|adults?\b|pax\b|اشخاص|شخص|ضيوف|افراد|مسافرين|ركاب)/);
 if(q){f.count=+q[1];if(f.count<1||f.count>100)return {error:'count'};}
 const budget=s.match(/(?:under|below|budget(?: of)?|up to|ميزانية|اقل من)\s*(\d{1,6})\s*(?:sar|riyals?|ريال)?/);if(budget)f.budget=+budget[1];
 return {fields:f};
}
function validDetails(r,now){
 const f=r.details;
 if(f.date&&(!ymd(f.date)||f.date<saudi(now)))return false;
 if(f.endDate&&(!f.date||!ymd(f.endDate)||f.endDate<=f.date))return false;
 if(f.time&&(!hm(f.time)||!f.date||dt(f.date,f.time)<=now))return false;
 return true;
}
function missing(r){
 const f=r.details;
 if(r.service==='hotel')return [!f.date?'check-in':null,!f.endDate?'check-out':null,!f.count?'guest count':null].filter(Boolean);
 if(r.service==='ticketing')return [!f.date?'travel date':null,!f.count?'passenger count':null].filter(Boolean);
 return [!f.date?'date':null,!f.time?'time':null].filter(Boolean);
}
function recap(r,l){
 const f=r.details, name=(l?arLabels:labels)[r.service]||r.service;
 if(r.service==='group'){return name+' '+r.id+'\n'+f.plan.map(p=>p.id+': '+p.oldDate+' '+p.oldTime+' → '+p.newDate+' '+p.newTime).join('\n')+'\n'+(l?'الخدمات المرتبطة: مراجعة الفريق.':'Linked services: staff review.');}
 return [name+' '+r.id,f.date&&(l?'التاريخ: ':'Date: ')+f.date,f.endDate&&(l?'المغادرة: ':'Checkout: ')+f.endDate,f.time&&(l?'الوقت: ':'Time: ')+f.time,(l?'العدد: ':'People: ')+(f.count||1),f.budget&&(l?'الميزانية: ':'Budget: ')+f.budget+' SAR',r.summary].filter(Boolean).join('\n');
}
const openPhase=r=>['collecting','awaiting_confirmation'].includes(r.phase);
function searchDirectory(service,s,dir){
 const results=(Array.isArray(dir)?dir:[]).filter(x=>x&&x.active===true&&x.verified===true&&x.service===service&&typeof x.name==='string'&&/^https:\/\/[a-z0-9.-]+(?:\/[^\s]*)?$/i.test(x.url||'')).slice();
 const price=parseFields(s,Date.now()).fields?.budget;
 const cityMap={jeddah:/\bjeddah\b|جدة|جده/,riyadh:/\briyadh\b|الرياض/,makkah:/\b(?:makkah|mecca)\b|مكة|مكه/,madinah:/\b(?:madinah|medina)\b|المدينة|المدينه/,dammam:/\bdammam\b|الدمام/,khobar:/\bkhobar\b|الخبر/};
 const city=Object.keys(cityMap).find(c=>cityMap[c].test(s));
 return results.filter(x=>(!city||cityMap[city].test(normal(x.city)))&&(!price||Number(x.price)>0&&Number(x.price)<=price)).sort((a,b)=>Number(b.priority||0)-Number(a.priority||0)||a.name.localeCompare(b.name)).slice(0,3);
}
function run({state,raw,now=Date.now(),newId,groups=[],directory=[]}){
 const t=clone(state||newState()), s=normal(raw),l=arabic(raw),msg=(en,ar)=>l?ar:en;
 const out=(code,reply)=>({state:t,code,reply});
 const pending=()=>t.requests.filter(openPhase);
 for(const r of t.requests)if(r.phase==='awaiting_confirmation'&&now>=r.expiresAt)r.phase='expired';
 const find=id=>t.requests.find(r=>r.id===id);
 const finish=r=>{
  if(!validDetails(r,now))return out('clarify',msg('That date/time is invalid or in the past. Update '+r.id+' with an exact future date/time.','التاريخ أو الوقت غير صالح. حدّث '+r.id+' بتاريخ مستقبلي.'));
  const need=r.service==='group'?[]:missing(r);
  if(need.length){r.phase='collecting';return out('collecting',msg('Request '+r.id+' saved separately. Still needed: '+need.join(', ')+'. Reply UPDATE '+r.id+' with the details.','تم حفظ الطلب '+r.id+' بشكل مستقل. أرسل UPDATE '+r.id+' مع التاريخ والوقت أو عدد الأشخاص والتفاصيل المطلوبة.'));}
  r.revision++;r.token=r.id+'-'+r.revision;r.phase='awaiting_confirmation';r.updatedAt=now;r.expiresAt=now+TTL;
  return out('proposal',recap(r,l)+'\n'+msg('Availability NOT verified. Reply CONFIRM '+r.token+' to send this exact request to staff, or WITHDRAW '+r.token+'. No booking changed.','لم يتم التحقق من التوفر. أرسل تأكيد '+r.token+' لإرسال الطلب للفريق، أو سحب '+r.token+'. لم يتم تغيير أي حجز.'));
 };
 if(!s||s.length>1800)return out('clarify',msg('Please send a short request in English or Arabic.','أرسل طلباً مختصراً بالإنجليزية أو العربية.'));
 let m=/^(confirm|withdraw|تاكيد|سحب)\s+(w-[0-9a-f]{12}-[1-9]\d*)[.!؟]*$/.exec(s);
 if(m){const r=t.requests.find(x=>x.token===m[2].toUpperCase());if(!r||r.phase!=='awaiting_confirmation'||now<r.updatedAt)return out('invalid_token',msg('No matching current proposal. Nothing changed.','لا يوجد اقتراح مطابق. لم يتغير شيء.'));
   if(r.service==='group'){const fresh=verifyGroup(r.details,groups,now);if(!fresh){r.phase='expired';return out('stale',msg('Group records changed; start again. No booking changed.','تغيرت سجلات المجموعة. ابدأ من جديد. لم يتغير أي حجز.'));}}
   else if(!validDetails(r,now)){r.phase='expired';return out('stale',msg('The requested date/time is no longer valid. No booking changed.','الوقت أو التاريخ لم يعد صالحاً. لم يتغير حجز.'));}
   r.phase=/withdraw|سحب/.test(m[1])?'withdrawn':'staff_review';r.updatedAt=now;
   return out(r.phase,msg(r.phase==='withdrawn'?'Request withdrawn: '+r.id:'Request '+r.id+' queued for staff verification. This is NOT a confirmed booking.',r.phase==='withdrawn'?'تم سحب الطلب '+r.id:'تم إرسال '+r.id+' لمراجعة الفريق. هذا ليس حجزاً مؤكداً.'));
 }
 if(/^(?:yes|yeah|ok|okay|confirm|haan|han|ji|نعم|ايوا|تمام|موافق|اكد|تاكيد)[.!؟\s]*$/.test(s)){
  const a=t.requests.filter(r=>r.phase==='awaiting_confirmation');return out('clarify_confirmation',msg('Which proposal? Send the exact CONFIRM token.','أي طلب تقصد؟ أرسل رمز التأكيد المحدد.')+'\n'+a.map(r=>(l?arLabels:labels)[r.service]+': '+r.token).join('\n'));
 }
 if(/^(?:list|my requests|طلبات|طلباتي)$/.test(s))return out('list',pending().map(r=>r.id+' · '+(l?arLabels:labels)[r.service]+' · '+r.phase).join('\n')||msg('No active requests.','لا توجد طلبات نشطة.'));
 m=/^(?:update|تحديث)\s+(w-[0-9a-f]{12})\s+(.+)$/.exec(s);
 if(m){const r=find(m[1].toUpperCase());if(!r||!openPhase(r)||r.service==='group')return out('invalid_reference',msg('No editable request with that reference. Start a new request if needed.','لا يوجد طلب قابل للتعديل بهذا المرجع.'));
  const sv=services(m[2]);if(sv.some(k=>k!==r.service))return out('clarify',msg('This reference belongs to '+labels[r.service]+'. Start a separate request for a different service.','المرجع لخدمة أخرى؛ ابدأ طلباً منفصلاً.'));
  const p=parseFields(m[2],now);if(p.error||!Object.keys(p.fields||{}).length)return out('clarify',msg('Please give a date as YYYY-MM-DD, a time as HH:MM, or a number of guests.','أرسل التاريخ YYYY-MM-DD أو الوقت HH:MM أو عدد الأشخاص.'));
  const updated={...r,details:{...r.details,...p.fields}};if(!validDetails(updated,now))return out('clarify',msg('Invalid or past date/time; previous proposal unchanged.','التاريخ أو الوقت غير صالح؛ لم يتغير الاقتراح السابق.'));
  r.details=updated.details;return finish(r);
 }
 if(/^(?:find|search|show|where|recommend|ابحث|اوجد|وين|اريد البحث)\b/.test(s)||/^(?:ابحث|وين|اوجد|اريد البحث)/.test(s)){
   const sv=services(s);if(sv.length!==1)return out('clarify',msg('Which service should I search for?','ما الخدمة التي تريد البحث عنها؟'));
   const hits=searchDirectory(sv[0],s,directory), link='https://www.google.com/search?q='+encodeURIComponent(String(raw).slice(0,150)+' Saudi Arabia');
   return out('search',msg('Onboarded, verified directory entries first (not live availability):','الشركات المسجلة والمتحقق منها أولاً (التوفر غير مؤكد):')+'\n'+(hits.map(x=>x.name+' — '+x.url).join('\n')||msg('No matching onboarded businesses.','لا توجد شركات مسجلة مطابقة.'))+'\n'+msg('External search — choose a provider and book directly: ','بحث خارجي — اختر مزود الخدمة واحجز مباشرة: ')+link);
 }
 if(t.requests.length>=LIMIT||!ref(newId)||find(newId))return out('limit',msg('Request limit reached; contact the team. Nothing changed.','تم بلوغ حد الطلبات. تواصل مع الفريق.'));
 if(/\b(?:moved?|reschedul(?:e|ed|ing)|shift(?:ed)?|change(?:d)?|postpone(?:d)?)\b|تقديم|تاجيل|تعديل|تغيير/.test(s)||(/\bb\d{3,12}\b/.test(s)&&shiftParse(s))){
   const plan=makeGroupPlan(String(raw),groups,now);
   if(plan.error)return out('clarify_group',msg('To change registered bookings, specify exact references and unambiguous shifts, e.g. move B001 and B002 2 hours later; B003 10 days earlier. No records changed.','لتعديل الحجوزات المسجلة، حدد المراجع والتقديم أو التأجيل بوضوح. مثال: تقديم B001 يومين. لم تتغير أي سجلات.'));
   const r={id:newId,service:'group',summary:'Group change',details:plan.details,phase:'collecting',revision:0,createdAt:now,updatedAt:now};t.requests.push(r);return finish(r);
 }
 const sv=services(s);
 if(sv.length!==1){return out('clarify',msg(sv.length>1?'I detected multiple services. Send each service in a separate message so nothing gets mixed.':'Please specify a service and your booking request, or send UPDATE plus its reference.','حدد خدمة واحدة في كل رسالة أو أرسل UPDATE مع مرجع الطلب.'));}
 if(!/\b(?:book|booking|reserve|reservation|appointment|need|want|schedule|arrange)\b|حجز|احجز|موعد|اريد|احتاج/.test(s))return out('clarify',msg('Do you want to book or search for '+labels[sv[0]]+'?','هل تريد الحجز أو البحث عن الخدمة؟'));
 if(/\b(?:don't|dont|do not|not|never|maybe|example|or)\b|(?:^| )(?:لا|او|ربما)(?: |$)/.test(s))return out('clarify',msg('Please state one clear booking request. Nothing changed.','يرجى تحديد طلب حجز واضح. لم يتغير شيء.'));
 const p=parseFields(s,now);
 if(p.error)return out('clarify',msg('Please specify exact dates, times and counts.','حدد التاريخ والوقت والعدد بدقة.'));
 const r={id:newId,service:sv[0],summary:String(raw).trim().slice(0,240),details:p.fields,phase:'collecting',revision:0,createdAt:now,updatedAt:now};
 if(!validDetails(r,now))return out('clarify',msg('That date/time is invalid or past. Nothing changed.','التاريخ أو الوقت غير صالح. لم يتغير شيء.'));
 t.requests.push(r);return finish(r);
}
function makeGroupPlan(raw,groups,now){
 const s=normal(raw), parts=s.split(/[;؛]/).filter(Boolean);if(!parts.length||parts.length>20)return {error:true};
 const selected=[], owners=new Set();
 for(const part of parts){
  const mentions=part.match(/(?:\b(?:\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten|a)\s+(?:hours?|days?|months?)\b|\d{1,3}\s+(?:ساعة|ساعه|ساعات|يوم|ايام|شهر|اشهر|شهور)|ساعتين|يومين|شهرين)/g)||[];
  const shift=shiftParse(part);if(!shift||mentions.length!==1)return {error:true};
  const explicitGroup=part.match(/(?:group|مجموعة)\s+([a-z0-9_-]{1,40})/i);
  const eligible=explicitGroup?groups.filter(g=>String(g.id).toLowerCase()===explicitGroup[1].toLowerCase()):groups;
  const whole=/\b(?:all|everyone|whole group)\b|الكل|الجميع/.test(part);
  if(whole&&/\bb\d{3,12}\b/.test(part))return {error:true};
  let ids=whole&&eligible.length===1?eligible[0].members:[...part.matchAll(/\bb\d{3,12}\b/g)].map(x=>x[0].toUpperCase());
  if(!ids.length||ids.length>20||new Set(ids).size!==ids.length)return {error:true};
  for(const id of ids){
    const matched=eligible.filter(g=>g.members.includes(id));if(matched.length!==1||selected.some(x=>x.id===id))return {error:true};
    const g=matched[0], rows=g.rows.filter(x=>x.id===id&&x.status==='Booked');
    if(rows.length!==1)return {error:true};const r=rows[0];
    if(!ymd(r.date)||!hm(r.time)||dt(r.date,r.time)<=now)return {error:true};
    const next=offset(r.date,r.time,shift.amount,shift.unit);
    if(!next||dt(next.date,next.time)<=now)return {error:true};
    selected.push({id,groupId:g.id,oldDate:r.date,oldTime:r.time,newDate:next.date,newTime:next.time,shift});owners.add(g.id);
  }
 }
 if(selected.length>20||owners.size!==1)return {error:true};
 return {details:{groupId:[...owners][0],plan:selected}};
}
function verifyGroup(d,groups,now){
 const g=groups.filter(x=>x.id===d.groupId);if(g.length!==1)return false;
 return d.plan.every(p=>g[0].members.includes(p.id)&&g[0].rows.filter(r=>r.id===p.id&&r.status==='Booked'&&r.date===p.oldDate&&r.time===p.oldTime).length===1&&dt(p.newDate,p.newTime)>now&&dt(p.oldDate,p.oldTime)>now);
}
return {run,newState,offset,shiftParse,makeGroupPlan,parseFields,searchDirectory};
})();
if(typeof module==='object'&&module.exports)module.exports=WakeelRouter;
