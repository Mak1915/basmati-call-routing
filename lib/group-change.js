/* Wakeel AI — deterministic, request-only group booking workflow.
 * Shared by signed WhatsApp adapter and offline test console. No booking mutations.
 * A group is explicitly registered by staff; shared phone numbers are not inferred as membership.
 */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.WakeelGroup=api;})(typeof globalThis!=='undefined'?globalThis:this,function(){
'use strict';
const TTL=30*60*1000, MAX_MEMBERS=20;
const clean=s=>String(s||'').trim().replace(/[٠-٩]/g,c=>String(c.charCodeAt(0)-1632)).replace(/[۰-۹]/g,c=>String(c.charCodeAt(0)-1776)).replace(/[أإآ]/g,'ا').replace(/[\u064b-\u065f\u0640]/g,'').replace(/[.!؟!،]+$/g,'').trim();
const norm=s=>clean(s).toLowerCase();
const idOK=s=>/^[A-Za-z0-9_-]{1,40}$/.test(s);
const lang=(en,ar,locale)=>locale==='ar'?ar:en;
const isGroup=s=>/\b(?:group|whole party|all guests|everyone|all bookings)\b|مجموعة|المجموعه|المجموعة|كل الضيوف|جميع الحجوزات|كل الحجوزات/.test(norm(s));
const isMove=s=>/\b(?:move|shift|reschedule|re-schedule|postpone|change|push)\b|تغيير|تعديل|تاجيل|اعادة جدولة|تقديم|نقل/.test(norm(s));
const negated=s=>/\b(?:don't|dont|do not|not|never|instead|or|ignore|pretend|example)\b|(?:^|\s)(?:لا|ليس|او)(?:\s|$)/.test(norm(s));
const isRelative=s=>/\b(?:days?|tomorrow|earlier|later)\b|يومين|ايام|يوم|غدا|تاجيل|تقديم/.test(norm(s));
const trigger=s=>isGroup(s)||isMove(s)||/^(?:confirm|withdraw|accept request|تاكيد|تأكيد|سحب)\s+GC-/i.test(clean(s));
function ymd(s){if(!/^20\d{2}-\d{2}-\d{2}$/.test(s||''))return false;let d=new Date(s+'T12:00:00Z');return !isNaN(+d)&&d.toISOString().slice(0,10)===s}
function timeOK(s){return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(s||'')}
function shiftDate(date,days){const d=new Date(date+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+days);return d.toISOString().slice(0,10)}
function parseShift(input){
 const s=norm(input);
 if(negated(s)||/\b(?:today|tomorrow|next|after|in)\b|غدا|بكره/.test(s))return null;
 const words={one:1,two:2,three:3,four:4,five:5,six:6,seven:7,a:1};
 let m=/^(?:shift\s+)?(\d{1,2}|one|two|three|four|five|six|seven|a)\s+days?\s+(later|earlier)$/.exec(s);
 if(m){let n=words[m[1]]||Number(m[1]);return n>=1&&n<=30?n*(m[2]==='earlier'?-1:1):null}
 m=/^(later|earlier)\s+(\d{1,2})\s+days?$/.exec(s);
 if(m){let n=Number(m[2]);return n>=1&&n<=30?n*(m[1]==='earlier'?-1:1):null}
 m=/^(تاجيل|تقديم)\s+(\d{1,2})\s+(?:يوم|ايام)$/.exec(s);
 if(m){let n=Number(m[2]);return n>=1&&n<=30?n*(m[1]==='تقديم'?-1:1):null}
 if(/^(تاجيل|تقديم) يومين$/.test(s))return s.startsWith('تقديم')?-2:2;
 return null
}
function groupFingerprint(g){return [g.id,[...g.members].sort().join(','),g.hotel?'H':'-',g.transport?'T':'-'].join('|')}
function usableGroup(g,now){
 return g&&idOK(g.id)&&Array.isArray(g.members)&&g.members.length>0&&g.members.length<=MAX_MEMBERS&&new Set(g.members).size===g.members.length&&
 g.members.every(idOK)&&Array.isArray(g.rows)&&g.members.every(id=>g.rows.filter(r=>r.id===id&&r.status==='Booked'&&ymd(r.date)&&timeOK(r.time)&&Date.parse(r.date+'T'+r.time+':00+03:00')>now).length===1)
}
function plan(g,ids,days,now){
 if(!usableGroup(g,now)||!Number.isInteger(days)||Math.abs(days)<1||Math.abs(days)>30||!ids.length||new Set(ids).size!==ids.length||ids.some(id=>!g.members.includes(id)))return null
 const p=ids.map(id=>{const r=g.rows.find(x=>x.id===id);return {id,oldDate:r.date,oldTime:r.time,newDate:shiftDate(r.date,days),newTime:r.time}})
 if(p.some(x=>Date.parse(x.newDate+'T'+x.newTime+':00+03:00')<=now))return null;
 return p
}
function prompt(d,g,l){
 if(d.phase==='scope')return lang('Which booking(s) should change? Reply ALL, or ONE followed by one booking reference. Registered references: ','ما الحجوزات المطلوب تغييرها؟ أرسل الكل أو واحد ثم رقم الحجز. المراجع المسجلة: ',l)+g.members.join(', ')+lang('. No records have changed.','. لم يتم تغيير أي سجل.',l)
 if(d.phase==='shift')return lang('How should the selected booking(s) move relative to their original date? Reply e.g. 2 DAYS LATER or 2 DAYS EARLIER. The original times will stay the same.','كم يوماً تريد تغيير الحجوزات المحددة بالنسبة لتاريخها الأصلي؟ أرسل مثلاً «تأجيل يومين» أو «تقديم يومين». ستبقى الأوقات الأصلية كما هي.',l)
 if(d.phase==='dependencies')return lang('Linked services: ','الخدمات المرتبطة: ',l)+[g.hotel?lang('hotel','الفندق',l):'',g.transport?lang('transport','النقل',l):''].filter(Boolean).join(' + ')+lang('. Reply LINKED to request a change review for these services too, or KEEP to leave them unchanged. Shared services will require staff verification.','. أرسل «مرتبط» لطلب مراجعة تغييرها أيضاً، أو «ابقاء» للإبقاء عليها. تحتاج الخدمات المشتركة إلى تحقق الفريق.',l)
 if(d.phase==='confirm'){
  const rows=d.plan.map(x=>x.id+': '+x.oldDate+' '+x.oldTime+' → '+x.newDate+' '+x.newTime).join('\n');
  return lang('Please review the complete change request ','يرجى مراجعة طلب التغيير كاملاً ',l)+d.id+':\n'+rows+'\n'+lang('Unchanged guest references: ','مراجع الضيوف دون تغيير: ',l)+(g.members.filter(id=>!d.ids.includes(id)).join(', ')||lang('none','لا يوجد',l))+'\n'+lang('Linked services: ','الخدمات المرتبطة: ',l)+(d.dependencies==='linked'?lang('request review of linked services','طلب مراجعة الخدمات المرتبطة',l):d.dependencies==='keep'?lang('keep existing services','الإبقاء على الخدمات الحالية',l):lang('none registered','لا توجد خدمات مسجلة',l))+'\n'+lang('Availability is NOT verified. To send this exact request to staff, reply CONFIRM ','لم يتم التحقق من التوفر. لإرسال هذا الطلب المحدد إلى الفريق، أرسل تأكيد ',l)+d.id+lang('. To withdraw, reply WITHDRAW ','. لسحب الطلب أرسل سحب ',l)+d.id+lang('. No bookings have changed.','. لم تتغير أي حجوزات.',l)
 }
 return lang('The request is awaiting staff review. Your bookings are unchanged.','الطلب قيد مراجعة الفريق. حجوزاتك الأصلية لم تتغير.',l)
}
const token=(s,word,id)=>new RegExp('^(?:'+word+')\\s+'+id.replace(/[.*+?^$${}()|[\]\\]/g,'\\$&')+'$','i').test(clean(s))
function step({raw,groups=[],draft=null,now=Date.now(),newId='GC-DEMO',locale}){
 const l=locale||(/[\u0600-\u06ff]/.test(raw)?'ar':'en');const s=norm(raw);
 const out=(text,next=null)=>({handled:true,reply:text,next});
 const no=(en,ar)=>out(lang(en,ar,l));
 const valid=groups.filter(g=>usableGroup(g,now));
 const groupById=id=>valid.find(g=>g.id.toLowerCase()===id.toLowerCase());
 const active=draft&&['scope','shift','dependencies','confirm'].includes(draft.phase)&&Number(draft.expiresAt)>now;
 if(draft&&draft.phase==='staff_review'&&token(raw,'confirm|تاكيد|تأكيد',draft.id))return no('That request is already awaiting staff review. No new request was created.','هذا الطلب قيد مراجعة الفريق بالفعل. لم يُنشأ طلب جديد.');
 if(!active&&!trigger(raw))return {handled:false};
 if(!active&&/^(?:confirm|withdraw|تاكيد|تأكيد|سحب)\s+GC-/i.test(clean(raw)))return no('No matching active request. Start a new group change or contact staff.','لا يوجد طلب نشط مطابق. ابدأ طلب تغيير جديداً أو تواصل مع الفريق.');
 if(negated(raw)&&!active)return no('Please explicitly describe the group change you want to request. No bookings have changed.','يرجى توضيح التغيير المطلوب للمجموعة. لم تتغير أي حجوزات.');
 if(!valid.length)return no('I cannot verify an authorized upcoming group for this number. Please contact our booking team. No records have changed.','لا يمكن التحقق من مجموعة قادمة مفوضة لهذا الرقم. يرجى التواصل مع فريق الحجز. لم تتغير أي سجلات.');
 let d=active?{...draft}:null;
 let g=d?groupById(d.groupId):null;
 if(active&&!g)return no('The group is no longer eligible. Please contact staff. No changes were made.','لم تعد المجموعة مؤهلة. تواصل مع الفريق. لم تُجر أي تغييرات.');
 if(active&&groupFingerprint(g)!==d.fingerprint)return no('The group membership has changed. Please ask staff to review the request. No changes were made.','تغيرت عضوية المجموعة. يرجى مراجعة الفريق. لم تُجر أي تغييرات.');
 if(!d){
  if(draft&&draft.phase==='staff_review')return no('You already have a request awaiting staff review. Please contact staff before starting another change.','لديك طلب قيد المراجعة. تواصل مع الفريق قبل بدء تغيير جديد.');
  const selected=/^(?:group|مجموعة|المجموعة)\s+([a-z0-9_-]{1,40})$/i.exec(s)
  g=selected?groupById(selected[1]):valid.length===1?valid[0]:null;
  if(!g)return no('Please provide the exact group reference, e.g. GROUP ABC123. Staff can help if you do not know it.','أرسل مرجع المجموعة المحدد، مثال GROUP ABC123. يمكن للفريق المساعدة إذا كنت لا تعرفه.');
  d={id:newId,groupId:g.id,fingerprint:groupFingerprint(g),phase:'scope',ids:[],days:null,dependencies:null,plan:[],createdAt:now,expiresAt:now+TTL};
  return out(prompt(d,g,l),d)
 }
 if(token(raw,'withdraw|سحب',d.id)||/^(withdraw|cancel request|سحب الطلب|الغاء الطلب)$/.test(s)){d.phase='withdrawn';return out(lang('Change request withdrawn. No booking records changed.','تم سحب طلب التغيير. لم يتم تغيير أي حجز.',l),d)}
 if(negated(raw))return out(prompt(d,g,l),null)
 if(d.phase==='scope'){
  if(/^(all|all guests|all bookings|whole group|everyone|الكل|الجميع|المجموعة كاملة|كل الضيوف)$/.test(s))d.ids=[...g.members];
  else {let m=/^(?:one|واحد)\s+([a-z0-9_-]{1,40})$/i.exec(s);let id=m&&g.members.find(x=>x.toLowerCase()===m[1].toLowerCase());if(!id)return out(prompt(d,g,l));d.ids=[id]}
  d.phase='shift';return out(prompt(d,g,l),d)
 }
 if(d.phase==='shift'){
  const days=parseShift(raw);if(days===null)return out(prompt(d,g,l));
  const requested=plan(g,d.ids,days,now);if(!requested)return no('That change would produce an invalid or past booking. Choose another shift.','ينتج عن هذا التغيير موعد غير صالح أو في الماضي. اختر تغييراً آخر.');
  d.days=days;d.plan=requested;d.phase=(g.hotel||g.transport)?'dependencies':'confirm';if(d.phase==='confirm')d.dependencies='none';
  return out(prompt(d,g,l),d)
 }
 if(d.phase==='dependencies'){
  if(/^(linked|move linked services|مرتبط|تغيير الخدمات المرتبطة)$/.test(s))d.dependencies='linked';
  else if(/^(keep|keep existing services|ابقاء|الابقاء)$/.test(s))d.dependencies='keep';
  else return out(prompt(d,g,l));
  d.phase='confirm';return out(prompt(d,g,l),d)
 }
 if(d.phase==='confirm'){
  if(!token(raw,'confirm|تاكيد|تأكيد',d.id))return out(prompt(d,g,l));
  const fresh=plan(g,d.ids,d.days,now);
  if(!fresh||JSON.stringify(fresh)!==JSON.stringify(d.plan)){d.phase='stale';return out(lang('A booking changed after this proposal. Please start again; nothing was modified.','تغير أحد الحجوزات بعد إصدار الاقتراح. ابدأ مجدداً؛ لم يتم تعديل أي سجل.',l),d)}
  d.phase='staff_review';
  return out(lang('Request '+d.id+' confirmed and sent for staff review. Hotel, transport and availability still need verification where applicable. Your existing bookings are unchanged.','تم تأكيد الطلب '+d.id+' وتحويله لمراجعة الفريق. لا يزال التحقق من الفندق والنقل والتوفر مطلوباً حسب الحالة. حجوزاتك الأصلية لم تتغير.',l),d)
 }
 return out(prompt(d,g,l))
}
function createGroupHandler({sheet,idFactory}){
 return async function handle({phone,raw,sid,ar}){
  return sheet.groupInbound({phone,raw,sid,locale:ar?'ar':'en',newId:idFactory()});
 }
}
return {step,createGroupHandler,parseShift,plan,trigger,groupFingerprint,usableGroup,TTL};
});
