'use strict';

const util = require('./util');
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
  if (/^(?:(?:i (?:want|would like|need) to|i'd like to|can i|could i|please|could you|can you) )?(?:reschedule|re-schedule|change|move) (?:(?:my|the|our|this) )?(?:appointment|appoinmtent)(?: please)?$/.test(normalized)) return true;
  if (/^(?:i (?:want|would like|need) to|i'd like to|can i|could i|please) (?:reschedule|re-schedule)(?: please)?$/.test(normalized)) return true;
  const ar = normalized.replace(/[أإآ]/g, 'ا').replace(/ـ/g, '');
  return /^(?:(?:اريد(?: ان)?|اود(?: ان)?|احتاج(?: الى)?|هل يمكنني|هل يمكن|ممكن|يرجى|ارجو) )?(?:اعادة جدولة|تغيير|تعديل) (?:موعدي|الموعد|موعد الحجز|موعدي الحالي)(?: من فضلك)?$/.test(ar);
}

function createBookingAutomation({sheet, wa, templates, business, demoPhone, clock = Date.now}) {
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
    return serial(async () => {
      if (!sheet.configured || !/^whatsapp:\+/i.test(p.From || '') || p.To !== 'whatsapp:' + wa.from || !/^SM[\da-f]{32}$/i.test(p.MessageSid || '')) return '';
      const phone = util.normalizePhone(p.From);
      if (!phone || (demoPhone && phone !== demo)) return '';
      const body = String(p.Body || '').trim().toLowerCase().replace(/[.!؟،!]+$/g, '').replace(/[\u064b-\u065f]/g, '');
      const ar = /[\u0600-\u06ff]/.test(body);
      const msg = (en, arabic) => ar ? arabic : en;
      const {rows} = await sheet.listAppointments();
      const own = rows.filter(r => util.normalizePhone(r.phone) === phone);
      if (own.some(r => String(r.waLastReplySid || '').split(',').includes(p.MessageSid))) return '';
      if (/^(stop|unsubscribe|opt out|ايقاف|إيقاف|توقف)$/.test(body)) {
        await sheet.optOutWhatsApp(phone, p.MessageSid);
        return msg('WhatsApp booking messages stopped.', 'تم إيقاف رسائل المواعيد عبر واتساب.');
      }
      const candidates = own.filter(r => r.status === 'Booked' && when(r) > clock() &&
        r.waConsentPhone === phone && (r.waConfirmationKey === KEY(r) || r.waReminderKey === KEY(r)));
      const reply = /^(confirm|confirmed|تأكيد|تاكيد|أؤكد|اكد|أكد)$/.test(body) ? 'Approved' :
        isRescheduleRequest(body) ? 'Reschedule requested' :
        /^(cancel|إلغاء|الغاء|cancel appointment)$/.test(body) ? 'Cancel requested' : '';
      // Never guess which appointment or disclose appointment details for an ambiguous number.
      if (!candidates.length) return '';
      const row = candidates[0];
      const effectiveReply = candidates.length === 1 && reply ? reply : 'Help';
      const applied = await sheet.applyWhatsAppReply(row.id, {key:KEY(row),phone,reply:effectiveReply,sid:p.MessageSid});
      if (!applied.applied) return '';
      if (effectiveReply==='Help') return candidates.length>1 ?
        msg('We could not identify one specific booking. Please contact our booking team.', 'لم نتمكن من تحديد موعد واحد. يرجى التواصل مع فريق الحجز.') :
        msg('Hello! Reply CONFIRM to confirm, RESCHEDULE to request a new time, or CANCEL to request cancellation. Reply STOP to stop updates.', 'مرحباً! أرسل تأكيد لتأكيد الموعد، أو تعديل لتغيير الوقت، أو إلغاء لطلب الإلغاء، أو إيقاف لوقف الرسائل.');
      if (reply === 'Approved') return msg('Thank you. Your attendance is confirmed.', 'شكراً لك، تم تأكيد حضورك.');
      if (reply === 'Reschedule requested') return msg('Your rescheduling request has been recorded. Our team will contact you.', 'تم تسجيل طلب تغيير الموعد، وسيتواصل معك فريقنا.');
      return msg('Your cancellation request has been recorded. Our team will contact you to confirm.', 'تم تسجيل طلب الإلغاء، وسيتواصل معك فريقنا للتأكيد.');
    });
  }
  return {scan,inbound};
}
module.exports = {createBookingAutomation};
