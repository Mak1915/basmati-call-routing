'use strict';

const util = require('./util');
const {parseSlot,followup,forbidden,optionIndex,affirmative,periodReply}=require('./reschedule-slot');
const {createWhatsAppReceptionist}=require('./whatsapp-receptionist');
const KEY = r => [r.date, r.time, util.normalizePhone(r.phone)].join('|');
const when = r => Date.parse(r.date + 'T' + r.time + ':00' + util.OFFSET);
const language = r => /^ar/i.test(r.language) ? 'ar' : 'en';
const clean = s => String(s || '').replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, 100);
const HOUR = 3600000;


// Accept common, explicit rescheduling requests without guessing the intended appointment.
function isRescheduleRequest(body) {
  if (/^(reschedule|تعديل|تغيير|تغيير الموعد)$/.test(body)) return true;
  const normalized = body.replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim()
    .replace(/[?!؟.،]+$/g, '').trim();
  if (normalized.length > 300) return false;
  // Date/time suggestions are captured as requests ONLY; staff still reviews the original WhatsApp message.
  const enCore = /^(?:(?:i (?:want|would like|need) to|i'd like to|can (?:i|we|you)|could (?:i|we|you)|please) )?(?:reschedule|re-schedule|change|move)(?: (?:it|(?:(?:my|the|our|this) )?(?:appointment|appoinmtent)))?(?=\s|$)/;
  const enMatch = enCore.exec(normalized);
  if (enMatch) {
    const suffix = normalized.slice(enMatch[0].length).trim().replace(/(?:^|,? )please$/, '').trim();
    const month = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
    const day = '(?:[0-9]{1,2}(?:st|nd|rd|th)?)';
    const date = '(?:tomorrow|today|(?:next )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|'+day+' '+month+'(?: [0-9]{4})?|'+month+' '+day+'(?:,? [0-9]{4})?|[0-9]{1,4}[-/][0-9]{1,2}(?:[-/][0-9]{1,4})?)';
    const time = '(?:[0-9]{1,2}(?::[0-9]{2})?\\s*(?:am|pm)|[0-9]{1,2}:[0-9]{2}|noon|midnight)';
    const schedule = new RegExp('^(?:(?:(?:on|to|for) )?'+date+'(?:,? (?:at )?'+time+')?|(?:to|for|at) '+time+')$');
    // A bare "change" or "move" is not enough; it must explicitly refer to the appointment.
    if ((/\b(?:reschedule|re-schedule|appointment|appoinmtent)\b/.test(enMatch[0]) || (/\bit\b/.test(enMatch[0]) && !!suffix)) && (!suffix || schedule.test(suffix))) return true;
  }
  const ar = normalized.replace(/[أإآ]/g, 'ا').replace(/ـ/g, '')
    .replace(/[٠-٩]/g, c=>String(c.charCodeAt(0)-0x660));
  const arMatch = /^(?:(?:اريد(?: ان)?|اود(?: ان)?|احتاج(?: الى)?|هل يمكنني|هل يمكن|ممكن|يرجى|ارجو|ابغى|ابي) )?(?:اعادة جدولة|تغيير|تعديل) (?:موعدي الحالي|موعد الحجز|موعدي|الموعد)(?=\s|$)/.exec(ar);
  if (!arMatch) return false;
  const suffix = ar.slice(arMatch[0].length).trim().replace(/(?:^| )(?:من فضلك|لو سمحت)$/, '').trim();
  if (!suffix) return true;
  const arMonth = '(?:يناير|فبراير|مارس|ابريل|مايو|يونيو|يوليو|اغسطس|سبتمبر|اكتوبر|نوفمبر|ديسمبر)';
  const arDate = '(?:غدا|بكرة|بكره|اليوم|(?:يوم )?(?:السبت|الاحد|الاثنين|الثلاثاء|الاربعاء|الخميس|الجمعة)|[0-9]{1,2} '+arMonth+'(?: [0-9]{4})?|[0-9]{1,4}[-/][0-9]{1,2}(?:[-/][0-9]{1,4})?)';
  const arTime = '(?:[0-9]{1,2}(?::[0-9]{2})?(?: ?(?:صباحا|مساء|مساءا|ص|م))?)';
  const arSchedule = new RegExp('^(?:(?:(?:الى|في|ليوم|يوم) )?'+arDate+'(?:[،,]? (?:الساعة |الساعه |عند الساعة |عند )?'+arTime+')?|(?:الى |في )?(?:الساعة|الساعه) '+arTime+')$');
  return arSchedule.test(suffix);
}

function createBookingAutomation({sheet, wa, templates, business, demoPhone, autoRescheduleDemo=false, onRescheduled=()=>{}, clock = Date.now, receptionist = createWhatsAppReceptionist({business,clock})}) {
  // Persist dedupe for linked bookings as before; for general chats use a bounded in-memory cache.
  const recentInbound=new Map();
  const awaitingSlot=new Map();
  function markAwaiting(phone,row,extra={}){if(!awaitingSlot.has(phone)&&awaitingSlot.size>=250)awaitingSlot.delete(awaitingSlot.keys().next().value);awaitingSlot.set(phone,{id:row.id,at:clock(),...extra});}
  function pendingPreference(r){const m=/\[WA reschedule request: (\d{4}-\d{2}-\d{2}|\?) (\d{2}:\d{2}|\?)\]/.exec(String(r.notes||''));return m?{date:m[1]==='?'?'':m[1],time:m[2]==='?'?'':m[2]}:{date:'',time:''};}
  function rememberSid(sid) {
    if(recentInbound.size>=2500)recentInbound.delete(recentInbound.keys().next().value);
    recentInbound.set(sid,clock());
  }
  function naturalReply(body) {
    if (/^(?:confirm(?:ed)?|(?:yes[, ]+)?(?:please )?confirm (?:my |the )?appointment|i confirm(?: my appointment)?|i will (?:attend|be there)|keep (?:my|the) original appointment|احتفظ بموعدي الاصلي|احتفظ بموعدي الأصلي|تأكيد|تاكيد|أؤكد|اكد|أكد|أؤكد موعدي|اؤكد موعدي|سأحضر)$/.test(body)) return 'Approved';
    if (isRescheduleRequest(body)) return 'Reschedule requested';
    if (/^(?:cancel|cancel appointment|(?:i (?:want|need|would like) to |please )?cancel (?:my |the )?appointment|إلغاء|الغاء|(?:اريد |أريد |ارجو |أرجو )?(?:الغاء|إلغاء) (?:موعدي|الموعد))$/.test(body)) return 'Cancel requested';
    return '';
  }
  function explicitAIReschedule(body) {
    // A model can recognise alternate clear phrasing, but may not itself select a slot
    // or confirm/cancel a booking. Reject negation, alternatives and instruction attacks.
    if (/\b(?:not|don['’]?t|never|or|ignore|instruction|pretend|system|example)\b|لا اريد|لا أريد|لا تغير|او الغاء|أو إلغاء/.test(body))return false;
    return (/\b(?:reschedule|re-schedule|change|move|push|postpone|different|another)\b/.test(body)&&/\b(?:appointment|booking|slot|visit)\b/.test(body)&&(/\b(?:want|need|please|could|can|would|request)\b/.test(body)||/^(?:reschedule|move|change|postpone)\b/.test(body))) ||
      (/(?:تغيير|تعديل|اعادة جدولة|إعادة جدولة|تأجيل|تأجيل)/.test(body)&&/موعد|الحجز/.test(body)&&/اريد|أريد|ممكن|ارجو|أرجو|ابغى|ابي|هل يمكن/.test(body));
  }
  let chain = Promise.resolve();
  const demo = util.normalizePhone(demoPhone);
  function serial(fn) {
    const p = chain.then(fn);
    chain = p.catch(() => {});
    return p;
  }
  function eligible(r) {
    const phone = util.normalizePhone(r.phone);
    return r.status === 'Booked' && !/^TEST/i.test(r.id) && phone &&
      phone === r.waConsentPhone && (!demoPhone || phone === demo) &&
      when(r) > clock() && !['Not approved', 'Reschedule requested', 'Cancel requested'].includes(r.reply);
  }
  async function scan({reminders = true} = {}) {
    return serial(async () => {
      if (!sheet.configured || !wa.configured) throw Error('Sheet or WhatsApp not configured.');
      const {rows} = await sheet.listAppointments();
      const out = {date: util.todayYmd(), found: 0, sent: 0, failed: 0, details: []};
      const approval = new Map();
      for (const r of rows) {
        if (!eligible(r)) continue;
        const lang = language(r);
        const key = KEY(r);
        for (const kind of ['confirmation','reminder']) {
          if (kind === 'reminder' && (!reminders || when(r) - clock() > 24 * HOUR || when(r) - clock() < HOUR || r.waConfirmationKey !== key || !/^Submitted/i.test(r.confirmation || '') || !Number(r.waConfirmationAt) || clock()-Number(r.waConfirmationAt)<HOUR)) continue;
          if (r[kind === 'confirmation' ? 'waConfirmationKey' : 'waReminderKey'] === key) continue;
          const sid = templates[kind + '_' + lang];
          if (!/^HX[0-9a-f]{32}$/i.test(sid || '')) continue;
          if (!approval.has(sid)) approval.set(sid, await wa.approval(sid));
          if (!approval.get(sid)) continue; // no free-text fallback
          out.found++;
          const phone = util.normalizePhone(r.phone);
          const name = clean(r.patient);
          const vars = {1: name, 2: clean(business), 3: r.date.split('-').reverse().join('/'), 4: util.timeLabel(r.time, lang)};
          if (Object.values(vars).some(v => !v)) continue;
          // Persist the claim BEFORE calling Twilio, so crashes never result in blind resend.
          const claim = await sheet.claimWhatsApp(r.id, {kind, key, phone});
          if (!claim.claimed) continue;
          const result = await wa.sendTemplate(phone, sid, vars);
          const message = result.ok ? 'Submitted ' + (result.sid || '') : 'Failed — review before retry';
          await sheet.finishWhatsApp(r.id, {kind,key,message,at:clock()});
          if (result.ok) out.sent++; else out.failed++;
          out.details.push({id:r.id, kind, ok:result.ok, error:result.error || ''});
        }
      }
      return out;
    });
  }
  async function inbound(p) {
      if (!/^whatsapp:\+/i.test(p.From || '') || p.To !== 'whatsapp:' + wa.from || !/^(?:SM|MM)[\da-f]{32}$/i.test(p.MessageSid || '')) return '';
      const phone = util.normalizePhone(p.From);
      if (!phone || (demoPhone && phone !== demo)) return '';
      const raw = String(p.Body || '').trim().slice(0,1800);
      const body = raw.toLowerCase().replace(/[.!؟،!?]+$/g, '').replace(/[\u064b-\u065f]/g, '').trim();
      const ar = /[\u0600-\u06ff]/.test(body);
      const msg = (en, arabic) => ar ? arabic : en;
      const answer=(text)=>{if(text){rememberSid(p.MessageSid);receptionist.remember(phone,raw,text);}return text;};
      if(recentInbound.has(p.MessageSid))return '';
      const stop=/^(stop|unsubscribe|opt out|stop (?:sending|messaging)(?: me)?|ايقاف|إيقاف|توقف)$/.test(body);
      let reply=naturalReply(body),understood=null;
      const parsedSlot=parseSlot(raw,clock);
      const recentPrompt=awaitingSlot.get(phone);
      const prompt=recentPrompt&&clock()-recentPrompt.at<30*60000?recentPrompt:null;
      const choice=optionIndex(raw);
      const options=prompt&&Array.isArray(prompt.options)?prompt.options:[];
      const choiceAsHour=!options.length&&parsedSlot.hour&&!/option|number|choice|خيار|رقم/i.test(raw);
      const selected=choice>=0&&!choiceAsHour?options[choice]||null:null;
      const period=prompt&&prompt.partialHour?periodReply(raw):'';
      const accepted=period?{date:prompt.partialDate||'',time:String(prompt.partialHour%12+(period==='pm'?12:0)).padStart(2,'0')+':00'}:prompt&&prompt.proposed&&affirmative(raw)?prompt.proposed:null;
      const repeatOptions=options.length&&/^(?:can you |could you |please )?(?:show|repeat|send|list)(?: me)? (?:the )?options(?: again)?[.!?]*$|^what (?:are|were) (?:the |my )?options(?: again)?[.!?]*$|^(?:ما هي الخيارات|اعرض الخيارات|ارسل الخيارات مرة اخرى)[.!؟?]*$/i.test(body);
      // Route conversational slot selections before calling the general-purpose AI.
      const slotFollowup=Boolean(sheet.rescheduleWhatsApp&&(followup(raw)||selected||accepted));
      const optionWithoutContext=Boolean(sheet.rescheduleWhatsApp&&choice>=0&&!selected&&!choiceAsHour);
      const slotClarification=Boolean(sheet.rescheduleWhatsApp&&!reply&&!slotFollowup&&!forbidden(raw)&&!parsedSlot.ambiguous&&(parsedSlot.date||parsedSlot.time)&&/\b(?:can i|could i|what about|how about|available|would .*work|is .*free|prefer|suits|works|perfect)\b|هل|ممكن|يناسب|مناسب/.test(body));
      if(sheet.rescheduleWhatsApp&&!reply&&!forbidden(raw)&&explicitAIReschedule(body)&&(parsedSlot.date||parsedSlot.time||parsedSlot.hour))reply='Reschedule requested';

      // Ordinary conversations and verified profile questions do not need the appointments sheet.
      // Avoid blocking the whole receptionist while a sheet request or reminder scan is slow.
      if(!stop&&!reply&&!slotFollowup&&!slotClarification&&!optionWithoutContext&&!repeatOptions){
        understood=await receptionist.understand(phone,raw,ar);
        if(recentInbound.has(p.MessageSid))return '';
        if(understood.intent==='reschedule_request'&&explicitAIReschedule(body))reply='Reschedule requested';
        if(!reply&&['chat','business_info'].includes(understood.intent))return answer(understood.reply);
      }
      return serial(async()=>{
      if(recentInbound.has(p.MessageSid))return '';
      if(!sheet.configured)return answer(msg('I can chat, but I cannot verify the booking system right now. Please try again later.','يمكنني مساعدتك، لكن لا يمكنني التحقق من نظام الحجز حالياً. يرجى المحاولة لاحقاً.'));
      const {rows} = await sheet.listAppointments();
      const own = rows.filter(r => util.normalizePhone(r.phone) === phone);
      if (own.some(r => String(r.waLastReplySid || '').split(',').includes(p.MessageSid))) return '';
      if (stop) {
        awaitingSlot.delete(phone);
        await sheet.optOutWhatsApp(phone, p.MessageSid);
        return answer(msg('Your automatic WhatsApp booking updates have been stopped.', 'تم إيقاف رسائل المواعيد التلقائية عبر واتساب.'));
      }
      const candidates = own.filter(r => r.status === 'Booked' && when(r) > clock() &&
        r.waConsentPhone === phone && (r.waConfirmationKey === KEY(r) || r.waReminderKey === KEY(r)));
      const row=candidates.length===1?candidates[0]:null;
      const pendingContext=row&&(row.reply==='Reschedule requested'||(prompt&&prompt.id===row.id));
      if(repeatOptions&&pendingContext&&prompt.id===row.id){
        return answer(msg('Here are the available demo options again: ','هذه الخيارات التجريبية مرة أخرى: ')+options.map((x,i)=>(i+1)+'. '+util.dayLabel(x.date,ar?'ar':'en')+' '+util.timeLabel(x.time,ar?'ar':'en')).join('; '));
      }
      if(optionWithoutContext||repeatOptions){
        return answer(pendingContext?msg('Please tell me the date and time you prefer, so I can check the exact slot.','يرجى إرسال التاريخ والوقت المناسبين لك حتى أتمكن من التحقق من الموعد بدقة.'):msg('Are you choosing an appointment option? Please tell me what you would like to do.','هل تختار أحد خيارات المواعيد؟ يرجى توضيح ما تريد القيام به.'));
      }
      // Ambiguous natural availability questions get a specific clarification, not a blind update.
      if(slotClarification){
        if(!pendingContext)return answer(msg('Are you asking to change an existing appointment? I can check a requested time if you tell me that explicitly.','هل ترغب في تعديل موعد قائم؟ يمكنني التحقق من الوقت المطلوب إذا أكدت رغبتك بالتعديل.'));
        const prev=pendingPreference(row), date=parsedSlot.date||prev.date, time=parsedSlot.time||prev.time;
        if(!date||!time)return answer(msg('What '+(!date?'date':'time')+' would you prefer? Your original appointment is unchanged.','ما '+(!date?'التاريخ':'الوقت')+' المناسب لك؟ لم يتغير موعدك الأصلي.'));
        markAwaiting(phone,row,{proposed:{date,time}});
        const slot=util.dayLabel(date,ar?'ar':'en')+' '+util.timeLabel(time,ar?'ar':'en');
        return answer(msg('Do you want me to move your appointment to '+slot+' if it is available? Reply yes and I’ll check before making any change.','هل تريد نقل موعدك إلى '+slot+' إذا كان متاحاً؟ أرسل نعم وسأتحقق من التوفر قبل أي تغيير.'));
      }
      // A date/time-only message is an actionable follow-up only to a known, uniquely linked request.
      if(slotFollowup){
        if(!pendingContext){
          return answer(msg('Are you asking to reschedule an existing appointment? Please tell me explicitly so I can verify it.','هل ترغب في إعادة جدولة موعدك الحالي؟ يرجى توضيح ذلك حتى أتمكن من التحقق.'));
        }
        reply='Reschedule requested';
      }
      // Never let the model choose a booking on a shared number or silently commit a slot.
      if(reply) {
        if(!row)return answer(candidates.length>1
          ? msg('I found more than one eligible booking. Please contact our booking team so we can identify the correct one.', 'هناك أكثر من موعد محتمل. يرجى التواصل مع فريق الحجز لتحديد الموعد الصحيح.')
          : msg('I couldn’t find a matching upcoming booking for this number. Please contact our team so they can help with your appointment.', 'لم أجد موعداً قادماً مطابقاً لهذا الرقم. يرجى التواصل مع فريقنا لمساعدتك في موعدك.'));
        if(reply==='Reschedule requested'&&sheet.rescheduleWhatsApp){
          if(row.reply==='Cancel requested')return answer(msg('You have a pending cancellation. Please contact our team before changing this appointment.','لديك طلب إلغاء قيد المراجعة. يرجى التواصل مع فريقنا قبل تغيير الموعد.'));
          if((selected||accepted)&&(!prompt||prompt.id!==row.id))return answer(msg('Please send your preferred date and time again so I can verify the correct appointment.','يرجى إرسال التاريخ والوقت مرة أخرى للتحقق من الموعد الصحيح.'));
          let parsed=selected||accepted||parsedSlot;
          const prev=pendingPreference(row);
          if(!parsed.ambiguous&&!parsed.date&&parsed.time&&options.length&&!selected&&!accepted){
            const matching=options.filter(o=>o.time===parsed.time);
            if(matching.length===1)parsed=matching[0];
            else if(matching.length>1)return answer(msg('That time appears on more than one date. Which date would you prefer?','هذا الوقت متاح في أكثر من تاريخ. ما التاريخ الذي تفضله؟'));
          }
          // Retain a partial preference across messages, but never choose between multiple dates/times.
          const date=parsed.ambiguous?'':parsed.date||((slotFollowup||!parsed.date&&!parsed.time)?prev.date:'');
          const time=parsed.ambiguous||parsed.hour?'':parsed.time||((slotFollowup||!parsed.date&&!parsed.time)?prev.time:'');
          if(parsed.ambiguous){markAwaiting(phone,row);return answer(msg('I see conflicting date or time details. Please send one exact date and time so I do not change the wrong slot.','وجدت تفاصيل متعارضة في التاريخ أو الوقت. أرسل تاريخاً ووقتاً محددين حتى لا أغيّر الموعد بشكل خاطئ.'));}
          const result=(await sheet.rescheduleWhatsApp(row.id,{key:KEY(row),phone,sid:p.MessageSid,date,time,mode:autoRescheduleDemo&&demoPhone&&phone===demo?'demo':'review',demoPhone:demo||''})).result;
          if(!result||result.state==='stale')return answer(msg('I could not safely verify this request. Your original appointment has not changed. Please try again.','تعذر التحقق من الطلب بأمان. لم يتغير موعدك الأصلي. يرجى المحاولة مرة أخرى.'));
          const label=(d,t)=>util.dayLabel(d,ar?'ar':'en')+' '+util.timeLabel(t,ar?'ar':'en');
          if(result.state==='rescheduled'){
            awaitingSlot.delete(phone);
            try{await onRescheduled(row.id,result.date,result.time);}catch(err){console.warn('[whatsapp-reschedule] Dashboard cache refresh failed:',String(err.message||err).slice(0,100));}
            return answer(msg('Your demo appointment has been rescheduled to '+label(result.date,result.time)+'. Your previous time has been replaced. Thank you!','تم تعديل موعدك التجريبي إلى '+label(result.date,result.time)+' بدلاً من الموعد السابق. شكراً لك!'));
          }
          if(result.state==='unchanged'){awaitingSlot.delete(phone);return answer(msg('Your appointment is already scheduled for '+label(result.date,result.time)+'. No change was needed.','موعدك محدد بالفعل في '+label(result.date,result.time)+'، ولم يلزم أي تغيير.'));}
          markAwaiting(phone,row);
          if(result.state==='incomplete'&&parsed.hour){
            markAwaiting(phone,row,{partialHour:parsed.hour,partialDate:date});
            return answer(msg('Did you mean '+parsed.hour+' AM or '+parsed.hour+' PM? Your original appointment is unchanged.','هل تقصد الساعة '+parsed.hour+' صباحاً أم مساءً؟ لم يتغير موعدك الأصلي.'));
          }
          if(result.state==='incomplete')return answer(msg('I can help reschedule your appointment. '+(date&&!time?'What time would you prefer?':time&&!date?'Which date would you prefer?':'What new date and time would you prefer?')+' Your original appointment is unchanged.','يسعدني إعادة جدولة موعدك. '+(date&&!time?'ما الوقت المناسب لك؟':time&&!date?'ما التاريخ المناسب لك؟':'ما التاريخ والوقت المناسبان لك؟')+' لم يتغير موعدك الأصلي.'));
          if(result.state==='unavailable'){
            const available=result.options||[];markAwaiting(phone,row,{options:available});
            const options=available.map((x,i)=>(i+1)+'. '+label(x.date,x.time)).join(ar?'، ':'; ');
            return answer(msg('That time is unavailable in the demo schedule. Your original appointment has not changed.'+(options?' Available demo options: '+options+'. Reply with an option number or the date and time you prefer.':' Please suggest another date and time.'),'هذا الوقت غير متاح في الجدول التجريبي. لم يتغير موعدك الأصلي.'+(options?' الأوقات التجريبية المتاحة: '+options+'. أرسل رقم الخيار أو التاريخ والوقت المناسبين لك.':' يرجى اقتراح تاريخ ووقت آخر.')));
          }
          return answer(msg('Your rescheduling request for '+label(result.date,result.time)+' has been recorded for staff review. I cannot verify availability yet; your original appointment remains booked.','تم تسجيل طلب تغيير الموعد إلى '+label(result.date,result.time)+' لمراجعة الفريق. لا يمكنني التحقق من التوفر الآن؛ يبقى موعدك الأصلي قائماً.'));
        }
        if(reply==='Approved'||reply==='Cancel requested')awaitingSlot.delete(phone);
        // A generic CONFIRM might be referring to the proposed time, not the original.
        // Keep the staff request visible until a decision or explicit withdrawal.
        if(reply==='Approved'&&['Reschedule requested','Cancel requested'].includes(row.reply)&&! /^(?:keep (?:my|the) original appointment|احتفظ بموعدي الاصلي|احتفظ بموعدي الأصلي)$/.test(body)){
          const applied=await sheet.applyWhatsAppReply(row.id,{key:KEY(row),phone,reply:'Help',sid:p.MessageSid});
          if(!applied.applied)return '';
          return answer(msg('Your request is still awaiting staff review. Your original appointment has not changed. If you want to keep it, reply “Keep my original appointment”.','طلبك لا يزال قيد مراجعة الفريق ولم يتم تغيير الموعد الأصلي. إذا أردت الإبقاء على الموعد، أرسل «احتفظ بموعدي الأصلي».'));
        }
        const applied=await sheet.applyWhatsAppReply(row.id,{key:KEY(row),phone,reply,sid:p.MessageSid});
        if(!applied.applied)return '';
        if(reply==='Approved')return answer(msg('Thank you! Your appointment is confirmed. We look forward to welcoming you.', 'شكراً لك! تم تأكيد موعدك. نتطلع إلى زيارتك.'));
        if(reply==='Reschedule requested')return answer(msg('Thank you. Your rescheduling request has been recorded. Our team will review your preferred time and get back to you.', 'شكراً لك. تم تسجيل طلب تغيير الموعد، وسيقوم فريقنا بمراجعة الوقت الذي يناسبك والتواصل معك.'));
        return answer(msg('Your cancellation request has been recorded. Our team will contact you to confirm.', 'تم تسجيل طلب الإلغاء، وسيتواصل معك فريقنا للتأكيد.'));
      }
      if(row){
        const applied=await sheet.applyWhatsAppReply(row.id,{key:KEY(row),phone,reply:'Help',sid:p.MessageSid});
        if(!applied.applied)return '';
      }
      // A factual booking status is read only from a uniquely matched, consented row, not inferred by AI.
      if(understood.intent==='status_question'){
        if(!row)return answer(msg('I can help with your booking, but I can’t verify one specific appointment for this number. Please contact our booking team.', 'يسعدني مساعدتك، لكن لا يمكنني التحقق من موعد محدد لهذا الرقم. يرجى التواصل مع فريق الحجز.'));
        const slot=util.dayLabel(row.date,ar?'ar':'en')+' '+util.timeLabel(row.time,ar?'ar':'en');
        if(row.reply==='Reschedule requested')return answer(msg('Your appointment is currently scheduled for '+slot+'. Your change request is awaiting staff review.', 'موعدك الحالي هو '+slot+'، وطلب التغيير قيد مراجعة الفريق.'));
        if(row.reply==='Cancel requested')return answer(msg('Your cancellation request is awaiting staff review; the appointment has not been cancelled yet.', 'طلب الإلغاء قيد مراجعة الفريق، ولم يتم إلغاء الموعد بعد.'));
        return answer(msg('Your appointment is scheduled for '+slot+'. '+(row.reply==='Approved'?'It is confirmed.':'Your confirmation is still pending.'), 'موعدك المحدد هو '+slot+'، '+(row.reply==='Approved'?'وقد تم تأكيده.':'وننتظر تأكيدك.')));
      }
      if(understood.intent==='reschedule_request'||understood.intent==='cancel_request'||understood.intent==='confirm_request'){
        if(understood.intent==='reschedule_request'&&row&&!/\b(?:ignore|instruction|pretend|system|not|never|don['’]?t)\b|لا اريد|لا أريد/.test(body))markAwaiting(phone,row);
        const en={reschedule_request:'I can help you request a different appointment time. Could you confirm you want to reschedule your appointment, and tell me your preferred day and time?',cancel_request:'Do you want to request cancellation of your appointment? Please confirm so I can record your request.',confirm_request:'Would you like to confirm your existing appointment? Please confirm explicitly.'};
        const arabic={reschedule_request:'يسعدني مساعدتك في تغيير الموعد. هل تؤكد رغبتك في تغيير موعدك؟ وما اليوم والوقت المناسبان لك؟',cancel_request:'هل ترغب في طلب إلغاء موعدك؟ يرجى التأكيد حتى أتمكن من تسجيل الطلب.',confirm_request:'هل ترغب في تأكيد موعدك الحالي؟ يرجى تأكيد ذلك بوضوح.'};
        return answer(msg(en[understood.intent],arabic[understood.intent]));
      }
      if(understood.intent==='new_booking')return answer(msg('I’d be happy to help with a new appointment. Please contact the booking team to verify availability and secure a time; I can answer other questions here.', 'يسعدني مساعدتك في حجز موعد جديد. يرجى التواصل مع فريق الحجز للتحقق من الأوقات المتاحة وتأكيد الحجز، ويمكنني الإجابة عن استفساراتك الأخرى هنا.'));
      return answer(understood.reply);

    });
  }
  // Resolve a human-reviewed request against its original slot and current reply SID.
  // Shared serial queue prevents an incoming reply/scan from racing the resolution.
  async function resolveReschedule(id,f) {
    return serial(async()=>{
      if(!sheet.configured)throw Error('Google Sheet is not connected.');
      const {rows}=await sheet.listAppointments();
      const row=rows.find(r=>r.id===id);
      const cancellation=f.requestKind==='cancellation';
      const expected=cancellation?'Cancel requested':'Reschedule requested';
      if(!row||row.status!=='Booked'||row.reply!==expected)throw Error('This request is no longer pending. Refresh and review.');
      if(String(f.expectedDate||'')!==row.date||String(f.expectedTime||'')!==row.time||String(f.expectedReplySid||'')!==String(row.waLastReplySid||''))throw Error('The request changed. Refresh and review the latest customer message.');
      if(f.rescheduleDecision==='reject'){
        // Keep original booking; do not imply patient reconfirmed it.
        await sheet.updateAppointment(id,{reply:'Not responded',notes:String(row.notes||'').replace(/(?:^|\s)\[WA reschedule request: [^\]]*\]/g,'').trim()});
        return {ok:true,rejected:true};
      }
      if(f.rescheduleDecision!=='approve'||f.staffVerified!==true)throw Error('Verify the requested date and time before approving.');
      if(cancellation){
        await sheet.updateAppointment(id,{status:'Cancelled',reply:'Cancel requested'});
        return {ok:true,cancelled:true};
      }
      const date=String(f.date||'').trim(),time=util.normalizeTime(f.time);
      if(!util.isYmd(date)||!time||Date.parse(date+'T'+time+':00'+util.OFFSET)<=clock())throw Error('Choose a valid future appointment date and time.');
      if(date===row.date&&time===row.time)throw Error('Choose a different date or time.');
      const doctor=String(row.doctor||'').trim().toLowerCase().replace(/^dr\.?\s*/,'');
      if(rows.some(r=>r.id!==id&&r.status==='Booked'&&r.date===date&&r.time===time&&((doctor&&String(r.doctor||'').trim().toLowerCase().replace(/^dr\.?\s*/,'')===doctor)||util.normalizePhone(r.phone)===util.normalizePhone(row.phone))))throw Error('That date and time already has a conflicting booking. Choose another slot.');
      await sheet.updateAppointment(id,{date,time,reply:'Not responded',confirmation:'',reminder:'',waConfirmationKey:'',waReminderKey:'',waConfirmationAt:'',notes:String(row.notes||'').replace(/(?:^|\s)\[WA reschedule request: [^\]]*\]/g,'').trim()});
      return {ok:true,date,time};
    });
  }
  return {scan,inbound,resolveReschedule};
}
module.exports = {createBookingAutomation};
