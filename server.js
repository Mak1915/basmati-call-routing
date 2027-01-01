'use strict';

/*
 * Basmati Dental Clinic: call routing demo
 *
 * A caller rings the clinic number. Twilio asks this server what to do.
 * We ring person 1, then 2, then 3, then 4. Whoever is busy or does not
 * pick up is skipped. If nobody takes the call, the caller leaves a voicemail.
 * Every call is logged, answered calls and voicemails are recorded,
 * and the dashboard at "/" shows all of it.
 *
 * No npm packages needed. Run with:  node server.js
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const championship = require('./championship-judge.cjs');

const util = require('./lib/util');
const fixtures = require('./lib/fixtures');
const { createAI } = require('./lib/ai');
const { createSheet } = require('./lib/sheet');
const { createWhatsApp } = require('./lib/whatsapp');
const { createWhatsAppDesk } = require('./lib/whatsapp-desk');
const { createPipeline } = require('./lib/pipeline');
const { createBookingAutomation } = require('./lib/booking-automation');
const { createVoiceReceptionist } = require('./lib/voice-receptionist');
const { createVoiceTestRecording }=require('./lib/voice-test-recording');

loadEnvFile(path.join(__dirname, '.env'));

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');
const TWILIO_SID = process.env.TWILIO_ACCOUNT_SID || '';
const TWILIO_TOKEN = process.env.TWILIO_AUTH_TOKEN || '';
const DASH_USER = process.env.DASHBOARD_USER || 'clinic';
const DASH_PASS = process.env.DASHBOARD_PASSWORD || '';
const TEST_CALLS = process.env.TEST_CALLS === '1';
const VERIFY_TWILIO = Boolean(PUBLIC_URL && TWILIO_TOKEN);

const waLocalDemo = !PUBLIC_URL && !TWILIO_SID && TEST_CALLS;
const whatsappDesk = createWhatsAppDesk({
  demo: waLocalDemo, sid: TWILIO_SID, token: TWILIO_TOKEN, from: process.env.TWILIO_WHATSAPP_FROM,
  base: process.env.TWILIO_API_BASE, demoCustomer: process.env.DEMO_CUSTOMER_WHATSAPP,
  aiKey: process.env.GEMINI_API_KEY, aiBase: process.env.GEMINI_API_BASE, aiModel: process.env.GEMINI_MODEL,
  autoReminders: process.env.AUTO_REMINDERS !== '0',
});
const config = loadConfig();
const users = config.users;
const stages = config.stages; // groups of positions in `users`: everyone in a group rings at the same time

// ---------------------------------------------------------------- storage

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'calls.json');
const MAX_CALLS = 2000;

/** @type {Map<string, any>} */
const calls = new Map();
loadCalls();

const sheetClient = createSheet({ url: process.env.SHEET_WEBHOOK_URL, secret: process.env.SHEET_SECRET });
const waClient=createWhatsApp({sid:TWILIO_SID,token:TWILIO_TOKEN,from:process.env.TWILIO_WHATSAPP_FROM,base:process.env.TWILIO_API_BASE});
const day3Requested=process.env.WA_BOOKING_AUTOMATION==='1';
const wakeelRouterPilot=process.env.WA_ROUTER_PILOT==='1';
if(wakeelRouterPilot&&(!day3Requested||!VERIFY_TWILIO||!waClient.configured||!DASH_PASS||!sheetClient.configured||!/^\+966[0-9]{9}$/.test(util.normalizePhone(process.env.DEMO_CUSTOMER_WHATSAPP)||'')||process.env.WA_GROUP_WORKFLOW==='1'||process.env.WA_AUTO_RESCHEDULE_DEMO==='1'))throw Error('Wakeel router pilot requires signed and configured WhatsApp, a restricted Saudi demo phone, Google Sheet and dashboard password; disable old group and automatic-rescheduling flags.');
const groupWorkflowEnabled=process.env.WA_GROUP_WORKFLOW==='1';
if(groupWorkflowEnabled&&(!day3Requested||!process.env.DEMO_CUSTOMER_WHATSAPP||!VERIFY_TWILIO||!DASH_PASS||!sheetClient.configured))throw Error('Group pilot requires signed WhatsApp, existing sheet, dashboard password and a restricted demo phone.');
if(day3Requested && (!VERIFY_TWILIO || !DASH_PASS)) throw Error('Day 3 requires PUBLIC_URL, TWILIO_AUTH_TOKEN and DASHBOARD_PASSWORD.');
const bookingAutomation=day3Requested ? createBookingAutomation({
  sheet:sheetClient,wa:waClient,business:process.env.WA_BUSINESS_NAME || config.clinicName,
  groupWorkflowEnabled,
  demoPhone:process.env.DEMO_CUSTOMER_WHATSAPP,
  autoRescheduleDemo:!wakeelRouterPilot&&!groupWorkflowEnabled&&Boolean(process.env.DEMO_CUSTOMER_WHATSAPP)&&(process.env.WA_AUTO_RESCHEDULE_DEMO==='1'||(!String(process.env.WA_BUSINESS_PROFILE||'').trim()&&process.env.WA_AUTO_RESCHEDULE_DEMO!=='0')),
  onRescheduled:(id,date,time)=>pipeline.reflectWhatsAppReschedule(id,date,time),
  templates:{
    confirmation_en:process.env.WA_CONFIRMATION_EN,
    confirmation_ar:process.env.WA_CONFIRMATION_AR,
    reminder_en:process.env.WA_REMINDER_EN,
    reminder_ar:process.env.WA_REMINDER_AR,
  },
}) : null;

// Twilio's HTTP callback must finish promptly. Queue signed inbound messages,
// preserve per-customer ordering, and send the actual reply through the REST API.
// This bounded in-memory demo queue is not a production durable message broker.
const waInboundSeen=new Map(),waPeerQueues=new Map();
let waPendingJobs=0;
function queueWhatsAppInbound(p){
  if(!bookingAutomation||!waClient.configured||!/^whatsapp:\+/i.test(p.From||'')||p.To!=='whatsapp:'+waClient.from||! /^(?:SM|MM)[\da-f]{32}$/i.test(p.MessageSid||''))return true;
  const phone=util.normalizePhone(p.From);
  const demo=util.normalizePhone(process.env.DEMO_CUSTOMER_WHATSAPP);
  if(!phone||(process.env.DEMO_CUSTOMER_WHATSAPP&&phone!==demo))return true;
  if(waInboundSeen.has(p.MessageSid))return true;
  if(waPendingJobs>=200)return false;
  if(waInboundSeen.size>=4000)waInboundSeen.delete(waInboundSeen.keys().next().value);
  waInboundSeen.set(p.MessageSid,Date.now());waPendingJobs++;
  const parent=waPeerQueues.get(phone)||Promise.resolve();
  const job=parent.catch(()=>{}).then(async()=>{
    let reply='';
    try{
      const normalizedBody=String(p.Body||'').trim().toLowerCase().replace(/[.!؟،!?]+$/g,'').replace(/[\u064b-\u065f]/g,'').trim();
      const stop=/^(stop|unsubscribe|opt out|stop (?:sending|messaging)(?: me)?|ايقاف|إيقاف|توقف)$/.test(normalizedBody);
      if(wakeelRouterPilot&&!stop){
        const result=await sheetClient.routerInbound({phone,raw:String(p.Body||''),sid:p.MessageSid,newId:'W-'+crypto.randomBytes(6).toString('hex').toUpperCase()});
        reply=result.reply||'';
      } else reply=await bookingAutomation.inbound(p);
    }
    catch(err){
      console.warn('[whatsapp-inbound] Processing failed',p.MessageSid,String(err.message||err).slice(0,160));
      reply=/[\u0600-\u06ff]/.test(String(p.Body||''))?'عذراً، لم أتمكن من التحقق من طلبك الآن. حاول مرة أخرى بعد قليل أو تواصل مع فريقنا.':'Sorry, I couldn’t verify your request right now. Please try again shortly or contact our team.';
    }
    if(reply){
      const result=await waClient.send(phone,reply);
      if(!result.ok)console.warn('[whatsapp-inbound] Reply delivery failed',p.MessageSid,result.error);
      else console.log('[whatsapp-inbound] Reply submitted',p.MessageSid,result.sid||'');
    }
  }).catch(err=>{console.warn('[whatsapp-inbound] Job failed',p.MessageSid,String(err.message||err).slice(0,120));}).finally(()=>{
    waPendingJobs--;
    if(waPeerQueues.get(phone)===job)waPeerQueues.delete(phone);
  });
  waPeerQueues.set(phone,job);return true;
}
let sheetTranscripts = { at: 0, data: null };

const pipeline = createPipeline({
  calls,
  users: [...users, { id: 'voice-ai', name: 'Wakeel AI' }],
  config,
  save,
  ai: createAI({
    key: process.env.GEMINI_API_KEY,
    base: process.env.GEMINI_API_BASE,
    transcribeModel: process.env.GEMINI_TRANSCRIBE_MODEL,
    model: process.env.GEMINI_MODEL,
    fallbackModels: process.env.GEMINI_FALLBACK_MODELS ? process.env.GEMINI_FALLBACK_MODELS.split(',').map((m) => m.trim()) : undefined,
    retryMs: process.env.AI_RETRY_MS === undefined ? undefined : Number(process.env.AI_RETRY_MS),
  }),
  sheet: sheetClient,
  wa: waClient,
  env: {
    bookingAutomation,
    publicUrl: PUBLIC_URL,
    sheetLink: process.env.SHEET_URL || '',
    clinicRepWhatsApp: process.env.CLINIC_REP_WHATSAPP || '',
    demoCustomerWhatsApp: process.env.DEMO_CUSTOMER_WHATSAPP || '',
    twilioSid: TWILIO_SID,
    twilioToken: TWILIO_TOKEN,
    twilioBase: process.env.TWILIO_API_BASE || '',
    autoRetryMs: process.env.AUTO_RETRY_MS ? Number(process.env.AUTO_RETRY_MS) : null,
    autoReminders: process.env.AUTO_REMINDERS !== '0',
  },
});

const voiceTestRecording=createVoiceTestRecording({save});
// Voice demo uses the existing protected sheet. Requests stay Needs review.
const voiceReceptionist = createVoiceReceptionist({
  config, calls, save,
  onRequest: async (call, fields) => {
    if (!sheetClient.configured) throw Error('Sheet not connected');
    const phrase = 'Voice demo request — staff must confirm availability.';
    await sheetClient.upsertAppointment({
      id: call.id, date: fields.date, time: fields.time,
      patient: fields.patientName, phone: fields.patientPhone, treatment: fields.treatment,
      status: 'Needs review', language: fields.language === 'ar' ? 'Arabic' : 'English',
      notes: phrase, waConsentPhone: '',
    });
    call.analysis = { ...fields, status: 'done', outcome: 'Needs review', booked: false,
      wantsAppointment: true, summary: phrase, reviewReason: phrase, source: 'voice-ai', at: now() };
    save();
    if (call.endedAt) await pipeline.onFinish(call);
  }
});

function loadCalls() {
  try {
    for (const c of JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'))) {
      c.messages = c.messages || [];
      c.analysis = c.analysis || null;
      if (c.analysis && c.analysis.status === 'working') {
        c.analysis = { ...c.analysis, status: 'failed', error: 'The server restarted while this call was being analysed.' };
      }
      calls.set(c.id, c);
    }
  } catch (err) {
    if (err.code !== 'ENOENT') console.warn('Could not read saved calls:', err.message);
  }
}

let saveTimer = null;
function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const list = [...calls.values()].slice(-MAX_CALLS);
      const tmp = DATA_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(list));
      fs.renameSync(tmp, DATA_FILE);
    } catch (err) {
      console.error('Could not save calls:', err.message);
    }
  }, 250);
}

const now = () => new Date().toISOString();

function ensureCall(p) {
  const id = p.CallSid;
  let call = calls.get(id);
  if (!call) {
    call = {
      id,
      from: p.From || '',
      to: p.To || '',
      fromCountry: p.FromCountry || '',
      startedAt: now(),
      endedAt: null,
      answeredBy: null,
      answeredAt: null,
      talkSeconds: null,
      totalSeconds: null,
      steps: [],
      recording: null,
      voicemail: null,
      test: String(id).startsWith('TEST'),
      analysis: null,
      messages: [],
      notified: null,
    };
    calls.set(id, call);
  }
  return call;
}

const isLive = (call) => !call.endedAt;
const lastStep = (call) => call.steps[call.steps.length - 1];

function stepFor(call, target) {
  for (let i = call.steps.length - 1; i >= 0; i--) {
    if (call.steps[i].target === target) return call.steps[i];
  }
  return null;
}

/** Is this person already ringing for, or talking on, another clinic call? */
function busyOnAnotherCall(userId, exceptCallId) {
  for (const call of calls.values()) {
    if (!isLive(call) || call.id === exceptCallId) continue;
    if (call.answeredBy === userId) return true;
    if (call.steps.some((st) => st.target === userId && st.result === 'ringing' && !st.endedAt)) return true;
  }
  return false;
}

function finish(call, totalSeconds) {
  const first = !call.endedAt;
  if (first) call.endedAt = now();
  if (totalSeconds != null && totalSeconds !== '') call.totalSeconds = Number(totalSeconds) || 0;
  for (const step of call.steps) {
    if (step.endedAt) continue;
    step.endedAt = call.endedAt;
    if (step.result === 'ringing') {
      step.result = 'no-answer';
      step.note = 'Caller hung up';
    }
  }
  if (call.answeredBy && call.talkSeconds == null && call.answeredAt) {
    call.talkSeconds = Math.max(0, Math.round((Date.parse(call.endedAt) - Date.parse(call.answeredAt)) / 1000));
  }
  save();
  if (first && call.answeredBy === 'voice-ai' && !call.analysis) {
    call.analysis = { status: 'done', outcome: 'Not booked', booked: false, wantsAppointment: false,
      summary: 'Voice AI demo call; no appointment request saved.', source: 'voice-ai', at: now() };
  }
  if (first) pipeline.onFinish(call);
}

function outcome(call) {
  if (call.answeredBy) return isLive(call) ? 'in-call' : 'answered';
  if (call.voicemail) return 'voicemail';
  if (!isLive(call)) return 'missed';
  const step = lastStep(call);
  return step && step.target === 'voicemail' ? 'leaving-voicemail' : 'ringing';
}

// If Twilio never tells us a call ended (status callback not set up),
// do not leave people marked as busy forever.
setInterval(() => {
  const t = Date.now();
  const ringWindow = (stages.length * config.ringSeconds + config.voicemailMaxSeconds + 120) * 1000;
  for (const call of calls.values()) {
    if (!isLive(call)) continue;
    const age = t - Date.parse(call.startedAt);
    if ((call.answeredBy && age > 4 * 3600 * 1000) || (!call.answeredBy && age > ringWindow)) finish(call);
  }
}, 30000).unref();

// ------------------------------------------------------------------ TwiML

const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

const xml = (body) => `<?xml version="1.0" encoding="UTF-8"?><Response>${body}</Response>`;

function say(text) {
  const voice = config.voice ? ` voice="${esc(config.voice)}"` : '';
  const lang = config.language ? ` language="${esc(config.language)}"` : '';
  return `<Say${voice}${lang}>${esc(text)}</Say>`;
}

/** Ring the next group that has someone free, starting at group `start`. Everyone in a group rings together. */
function routeFrom(call, start) {
  for (let g = start; g < stages.length; g++) {
    const free = [];
    for (const idx of stages[g]) {
      const t = now();
      if (busyOnAnotherCall(users[idx].id, call.id)) {
        call.steps.push({ target: users[idx].id, group: g, startedAt: t, endedAt: t, result: 'busy', note: 'On another clinic call' });
      } else {
        free.push(idx);
      }
    }
    if (!free.length) continue;

    for (const idx of free) call.steps.push({ target: users[idx].id, group: g, startedAt: now(), endedAt: null, result: 'ringing' });
    save();

    const q = `call=${encodeURIComponent(call.id)}&i=${g}`;
    const record = config.recordCalls
      ? ` record="record-from-answer-dual" recordingStatusCallback="${esc(`/twilio/recording?${q}`)}" recordingStatusCallbackEvent="completed"`
      : '';
    const callerId = !config.showCallerNumber && call.to ? ` callerId="${esc(call.to)}"` : '';
    const numbers = free
      .map((idx) => `<Number method="POST" url="${esc(`/twilio/screen?${q}&u=${idx}`)}">${esc(users[idx].phone)}</Number>`)
      .join('');
    return xml(
      `<Dial timeout="${config.ringSeconds}" answerOnBridge="true" method="POST" action="${esc(`/twilio/after-dial?${q}`)}"${callerId}${record}>` +
        numbers +
        `</Dial>`
    );
  }
  return voicemailTwiml(call);
}

function voicemailTwiml(call, prompt) {
  call.steps.push({ target: 'voicemail', startedAt: now(), endedAt: null, result: 'recording' });
  save();
  const q = `call=${encodeURIComponent(call.id)}&kind=voicemail`;
  return xml(
    say(prompt || config.voicemailPrompt) +
      `<Record maxLength="${config.voicemailMaxSeconds}" timeout="5" playBeep="true" method="POST" action="/twilio/voicemail-done"` +
      ` recordingStatusCallback="${esc(`/twilio/recording?${q}`)}" recordingStatusCallbackEvent="completed"/>` +
      say('We did not receive a message. Goodbye.') +
      '<Hangup/>'
  );
}

function markAnswered(call, user) {
  if (call.answeredBy) return;
  call.answeredBy = user.id;
  call.answeredAt = now();
  const step = stepFor(call, user.id);
  if (step) step.result = 'answered';
  // The others who were ringing together stop ringing now. They are free for the next caller.
  for (const other of call.steps) {
    if (other.target === user.id || other.endedAt || other.result !== 'ringing') continue;
    if (step && other.group !== step.group) continue;
    other.endedAt = call.answeredAt;
    other.result = 'no-answer';
    other.note = 'Someone else answered first';
  }
  save();
}

/** Two phones accepted at the same moment: the later one is told and dropped, never joined to the caller. */
function takenByOther(call, user) {
  const step = stepFor(call, user.id);
  if (step && !step.endedAt) {
    step.endedAt = now();
    step.result = 'no-answer';
    step.note = 'Someone else answered first';
    save();
  }
  return xml(say('This call has already been taken. Thank you.') + '<Hangup/>');
}

// ------------------------------------------------------- Twilio webhooks
// Each handler gets the query string (q) and the form fields (p) and
// returns TwiML, or '' when Twilio is only reporting something.

// Numbers the patient may see when staff call out: OUTBOUND_CALLER_IDS="Landline 1=+966126000001,Landline 2=+966126000002".
// Each one has to be a Twilio number or verified under Outgoing Caller IDs in the same Twilio account.
const CALLER_IDS = String(process.env.OUTBOUND_CALLER_IDS || '').split(',').map((x) => x.trim()).filter(Boolean).map((x) => {
  const i = x.indexOf('=');
  const name = i > 0 ? x.slice(0, i).trim() : x;
  const number = util.normalizePhone(i > 0 ? x.slice(i + 1).trim() : x);
  return number ? { name, number } : null;
}).filter(Boolean);

const webhooks = {
  // A caller has dialled the clinic number.
  voice(q, p) {
    const call = ensureCall(p);
    save();
    console.log(`Incoming call ${call.id} from ${call.from || 'hidden number'}`);
    if (voiceReceptionist.canAnswer(p)) {
      if (voiceTestRecording.enabled && config.recordCalls !== false) {
        call.voiceRecording={offeredAt:now()};save();
        return xml('<Gather numDigits="1" timeout="7" method="POST" action="/twilio/voice-ai-consent">'+say('This is a test call. To allow recording, press 1. To continue without recording, press 2.')+'</Gather><Redirect method="POST">/twilio/voice-ai-consent</Redirect>');
      }
      const body = voiceReceptionist.body(call);
      if (body) return xml(body);
    }
    if (config.menu) {
      // Press 1 to book (the patient speaks, the AI writes it up). Press 0, or nothing, rings the staff.
      return xml(
        `<Gather numDigits="1" timeout="5" method="POST" action="/twilio/menu">${say(config.menuGreeting || config.greeting)}</Gather>` +
          '<Redirect method="POST">/twilio/next?i=0</Redirect>'
      );
    }
    return xml(say(config.greeting) + '<Redirect method="POST">/twilio/next?i=0</Redirect>');
  },

  async 'voice-ai-consent'(q,p) {
    const call=calls.get(p.CallSid);
    if(!call||!call.voiceRecording?.offeredAt||!voiceReceptionist.canAnswer(p)||call.endedAt) return xml(say('The test session is unavailable.')+'<Hangup/>');
    const body=voiceReceptionist.body(call);
    if(!body)return xml(say('The test session is unavailable.')+'<Hangup/>');
    if(p.Digits==='1'&&voiceTestRecording.enabled&&config.recordCalls!==false){
      call.voiceRecording.consentAt=now();save();
      await voiceTestRecording.start(call);
    }
    return xml(body);
  },

  'voice-ai-recording'(q,p) {
    // Do not route this recording back through booking extraction or send WhatsApp.
    if(VERIFY_TWILIO)voiceTestRecording.acceptCallback(calls.get(p.CallSid),p);
    return '';
  },

  async 'voice-ai-end'(q, p) {
    const call = ensureCall(p);
    const exit = call.voiceAI && call.voiceAI.exit;
    if (exit === 'end') {
      finish(call);
      return xml(say('Thank you. Goodbye.') + '<Hangup/>');
    }
    if (call.voiceRecording?.attempted && !await voiceTestRecording.stop(call)) {
      finish(call);return xml(say('Please call the team directly. Goodbye.')+'<Hangup/>');
    }
    if (call.answeredBy === 'voice-ai') {
      call.answeredBy = null; call.answeredAt = null;
    }
    save();
    return xml(say('Please hold while we connect you to our team.') + '<Redirect method="POST">/twilio/next?i=0</Redirect>');
  },

  menu(q, p) {
    const call = ensureCall(p);
    if (p.Digits === '1') {
      call.menuChoice = 'booking';
      save();
      return voicemailTwiml(call, config.bookingPrompt);
    }
    call.menuChoice = 'assistance';
    save();
    return xml('<Redirect method="POST">/twilio/next?i=0</Redirect>');
  },

  next(q, p) {
    return routeFrom(ensureCall(p), Number(q.i) || 0);
  },

  // Staff clicked "Call patient" and picked up their own phone: now ring the patient and record both sides.
  outbound(q) {
    const to = util.normalizePhone(q.to || '');
    if (!to) return xml(say('The patient number is not valid.') + '<Hangup/>');
    const shown = CALLER_IDS.find((c) => c.number === util.normalizePhone(q.cid || ''));
    const callerNumber = shown ? shown.number : config.clinicNumber;
    const caller = callerNumber ? ` callerId="${esc(callerNumber)}"` : '';
    const rec = config.recordCalls === false ? '' : ` record="record-from-answer-dual" recordingStatusCallback="${esc(`/twilio/outbound-recording?to=${encodeURIComponent(to)}&staff=${encodeURIComponent(q.staff || '')}`)}" recordingStatusCallbackEvent="completed"`;
    return xml(`<Dial${caller}${rec} answerOnBridge="true" timeout="40"><Number>${esc(to)}</Number></Dial>`);
  },

  // The person we rang has picked up. The caller is still hearing ringing.
  // Several phones can ring together: only the first one to be accepted gets the call.
  screen(q) {
    const call = calls.get(q.call);
    const group = stages[Number(q.i)] || [];
    const user = users[q.u !== undefined ? Number(q.u) : group[0]];
    if (!call || !user) return xml('<Hangup/>');
    if (call.answeredBy && call.answeredBy !== user.id) return takenByOther(call, user);
    if (!config.screenCalls) {
      markAnswered(call, user);
      return xml('');
    }
    const next = `/twilio/screen-result?call=${encodeURIComponent(call.id)}&i=${Number(q.i)}&u=${users.indexOf(user)}`;
    return xml(
      `<Gather numDigits="1" timeout="6" method="POST" action="${esc(next)}">${say(config.screenPrompt)}</Gather><Hangup/>`
    );
  },

  'screen-result'(q, p) {
    const call = calls.get(q.call);
    const group = stages[Number(q.i)] || [];
    const user = users[q.u !== undefined ? Number(q.u) : group[0]];
    if (!call || !user || p.Digits !== '1') return xml('<Hangup/>');
    if (call.answeredBy && call.answeredBy !== user.id) return takenByOther(call, user);
    markAnswered(call, user);
    return xml(say('Connecting.'));
  },

  // The attempt to reach a group is over: either the conversation ended,
  // or nobody was free, picked up, or accepted.
  'after-dial'(q, p) {
    const call = ensureCall(p);
    const g = Number(q.i) || 0;
    const group = stages[g];
    if (!group) return voicemailTwiml(call);

    const status = p.DialCallStatus || '';
    if (!config.screenCalls && status === 'completed' && !call.answeredBy && group.length === 1) markAnswered(call, users[group[0]]);

    if (call.answeredBy && group.some((idx) => users[idx].id === call.answeredBy)) {
      if (p.DialCallDuration) call.talkSeconds = Number(p.DialCallDuration) || 0;
      finish(call);
      return xml('<Hangup/>');
    }

    for (const idx of group) {
      const step = stepFor(call, users[idx].id);
      if (!step || step.endedAt) continue;
      step.endedAt = now();
      step.result =
        { busy: 'busy', 'no-answer': 'no-answer', canceled: 'no-answer', failed: 'failed' }[status] ||
        (status === 'completed' || status === 'answered' ? 'declined' : 'no-answer');
    }
    save();

    if (p.CallStatus === 'completed' || !isLive(call)) {
      finish(call);
      return xml('<Hangup/>');
    }
    return routeFrom(call, g + 1);
  },

  'voicemail-done'(q, p) {
    const call = ensureCall(p);
    const seconds = Number(p.RecordingDuration) || 0;
    if (p.RecordingUrl && seconds > 0) {
      call.voicemail = { sid: p.RecordingSid || null, url: p.RecordingUrl, seconds };
    } else if (call.test && seconds > 0) {
      call.voicemail = { sid: null, url: null, seconds };
    }
    const step = stepFor(call, 'voicemail');
    if (step) {
      step.endedAt = now();
      step.result = call.voicemail ? 'left-message' : 'no-message';
    }
    save();
    return xml(say('Thank you. Goodbye.') + '<Hangup/>');
  },

  // A staff-made call has a finished recording: write down what was said.
  'outbound-recording'(q, p) {
    if (!p.RecordingUrl || (p.RecordingStatus && p.RecordingStatus !== 'completed')) return '';
    pipeline.transcribeOutgoing({ id: p.CallSid, url: p.RecordingUrl, seconds: Number(p.RecordingDuration) || 0, patient: q.to || '', staff: q.staff || '' })
      .catch((err) => console.warn('Outgoing transcript failed:', err.message));
    return '';
  },

  // A recording has finished processing and can be played.
  recording(q, p) {
    const call = calls.get(q.call || p.CallSid);
    if (!call || !p.RecordingUrl) return '';
    if (p.RecordingStatus && p.RecordingStatus !== 'completed') return '';
    const rec = { sid: p.RecordingSid || null, url: p.RecordingUrl, seconds: Number(p.RecordingDuration) || 0 };
    if (q.kind === 'voicemail') {
      if (rec.seconds > 0) {
        call.voicemail = rec;
        save();
        pipeline.onRecording(call, 'voicemail');
      }
      return '';
    }
    // Only the person who took the call counts. Short recordings of people who did not accept are ignored.
    const answerer = users.findIndex((u) => u.id === call.answeredBy);
    const answererGroup = stages.findIndex((g) => g.includes(answerer));
    if (call.answeredBy && Number(q.i) !== answererGroup) return '';
    if (call.recording && call.recording.seconds > rec.seconds) return '';
    call.recording = rec;
    save();
    pipeline.onRecording(call, 'call');
    return '';
  },

  // The call itself is over (set as "Call status changes" on the Twilio number).
  status(q, p) {
    const call = calls.get(p.CallSid);
    if (!call) return '';
    if (['completed', 'busy', 'failed', 'no-answer', 'canceled'].includes(p.CallStatus)) {
      finish(call, p.CallDuration);
    }
    return '';
  },
};

// ---------------------------------------------------------- test calls
// Walks a made-up call through the same handlers Twilio would hit, then runs the same
// transcript > sheet > WhatsApp steps with a ready-made conversation. No audio, no phone rings.

// plan: what happens at each group, in order (landlines first, then the staff phones)
const SCENARIOS = {
  first: { label: 'A landline answers, caller only asks a question', plan: ['answer'], talk: fixtures.inquiryEn },
  third: { label: 'Landlines do not answer, a staff phone answers, English booking', plan: ['no-answer', 'answer'], talk: fixtures.bookEn },
  second: { label: 'First person does not answer, the second answers, English booking', plan: ['no-answer', 'answer'], talk: fixtures.bookEn },
  last: { label: 'First two do not answer, the third answers, English booking', plan: ['no-answer', 'no-answer', 'answer'], talk: fixtures.bookEn },
  book_ar: { label: 'A landline answers, Arabic booking', plan: ['answer'], talk: fixtures.bookAr },
  clash: { label: 'Landlines do not answer, two staff phones accept together, English booking', plan: ['no-answer', 'answer-two'], talk: fixtures.bookEn },
  review: { label: 'Caller wants an appointment but none is agreed', plan: ['answer'], talk: fixtures.unclearEn },
  voicemail: { label: 'Nobody takes it, caller leaves an Arabic voicemail', plan: ['busy', 'no-answer'], voicemail: true, talk: fixtures.voicemailAr },
  missed: { label: 'Caller hangs up while it is ringing', plan: ['no-answer', 'hangup'] },
};

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function runTestCall(name) {
  const scenario = SCENARIOS[name];
  if (!scenario) throw new Error('Unknown scenario');
  const id = 'TEST' + crypto.randomBytes(8).toString('hex');
  const base = {
    CallSid: id,
    From: '+9665' + String(Math.floor(10000000 + Math.random() * 89999999)),
    To: config.clinicNumber || '+966120000000',
    FromCountry: 'SA',
  };
  const started = Date.now();
  const elapsed = () => String(Math.round((Date.now() - started) / 1000));
  const end = () => webhooks.status({}, { ...base, CallStatus: 'completed', CallDuration: elapsed() });
  const analyse = (source) =>
    scenario.talk ? pipeline.analyzeCall(calls.get(id), source, { fixture: scenario.talk() }) : undefined;

  webhooks.voice({}, base);
  await wait(1500);
  let doc = webhooks.next({ i: '0' }, base);

  for (let guard = 0; guard < 20; guard++) {
    const match = /after-dial\?call=[^"]*?i=(\d+)/.exec(doc);
    if (!match) break; // routed to voicemail
    const i = match[1];
    const what = scenario.plan[Number(i)] || 'no-answer';
    const q = { call: id, i };
    const ringing = [...doc.matchAll(/screen\?call=[^"]*?&amp;u=(\d+)/g)].map((m) => m[1]);

    if (what === 'answer' || what === 'answer-two') {
      await wait(2500);
      const takers = what === 'answer-two' ? ringing.slice(0, 2) : ringing.slice(0, 1);
      for (const u of takers) webhooks.screen({ ...q, u }, {});
      if (config.screenCalls) {
        await wait(1500);
        for (const u of takers) webhooks['screen-result']({ ...q, u }, { Digits: '1' });
      }
      await wait(9000);
      webhooks['after-dial'](q, { ...base, DialCallStatus: 'completed', DialCallDuration: '9' });
      end();
      return analyse('call');
    }
    if (what === 'hangup') {
      await wait(2500);
      return end();
    }
    await wait(what === 'busy' ? 1200 : 4000);
    doc = webhooks['after-dial'](q, { ...base, DialCallStatus: what });
  }

  if (scenario.voicemail) {
    await wait(6000);
    webhooks['voicemail-done']({}, { ...base, RecordingDuration: '6' });
    end();
    return analyse('voicemail');
  }
  await wait(2000);
  end();
}

// ------------------------------------------------------------- HTTP server

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const route = url.pathname;

    if (route === '/championship' || route.startsWith('/championship/')) { await championship.handle(req, res, route); return; }

    if (route === '/healthz') return send(res, 200, 'ok', 'text/plain');

    if (route.startsWith('/twilio/')) {
      if (req.method !== 'POST') return send(res, 405, 'Method not allowed', 'text/plain');
      if (route === '/twilio/whatsapp') {
        if (!bookingAutomation || !VERIFY_TWILIO) return send(res,404,'Not found','text/plain');
        const params=Object.fromEntries(new URLSearchParams(await readBody(req)));
        if (!validTwilioSignature(req,params)) return send(res,403,'Forbidden','text/plain');
        if(!queueWhatsAppInbound(params))return send(res,503,'WhatsApp queue busy','text/plain');
        // Acknowledge immediately; model and Google Sheet work continue in the background.
        return send(res,200,xml(''),'text/xml');
      }
      const handler = webhooks[route.slice('/twilio/'.length)];
      if (!handler) return send(res, 404, 'Not found', 'text/plain');
      const body = await readBody(req);
      const p = Object.fromEntries(new URLSearchParams(body));
      if (VERIFY_TWILIO && !validTwilioSignature(req, p)) {
        console.warn(`Rejected ${route}: Twilio signature did not match. Check PUBLIC_URL and TWILIO_AUTH_TOKEN.`);
        return send(res, 403, 'Forbidden', 'text/plain');
      }
      const out = await handler(Object.fromEntries(url.searchParams), p);
      return send(res, 200, out || xml(''), 'text/xml');
    }

    if (!dashboardAuthOk(req)) {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Clinic phone desk"', 'Content-Type': 'text/plain' });
      return res.end('Login needed');
    }

    if (route === '/' && req.method === 'GET') {
      const html = fs.readFileSync(path.join(__dirname, 'public', 'index.html'));
      return send(res, 200, html, 'text/html; charset=utf-8', { 'Cache-Control': 'no-store' });
    }

    if (route === '/group-review' || route === '/api/group-requests') {
      const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'};
      if(!groupWorkflowEnabled||!DASH_PASS)return send(res,404,'Not found','text/plain',headers);
      if(req.method!=='GET'||req.headers['sec-fetch-site']==='cross-site')return send(res,403,'Forbidden','text/plain',headers);
      if(route==='/group-review')return send(res,200,fs.readFileSync(path.join(__dirname,'public','group-review.html')),'text/html; charset=utf-8',headers);
      try{return send(res,200,JSON.stringify(await sheetClient.listGroupRequests()),'application/json',headers);}
      catch(err){return send(res,502,JSON.stringify({error:'Unable to load request queue.'}),'application/json',headers);}
    }
    if (route === '/api/wakeel-review' || route === '/wakeel-review' || route === '/wakeel-preview') {
      const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'};
      if(!wakeelRouterPilot||!DASH_PASS||req.method!=='GET'||req.headers['sec-fetch-site']==='cross-site')return send(res,404,'Not found','text/plain',headers);
      if(route==='/wakeel-review'||route==='/wakeel-preview'){const file=route==='/wakeel-review'?'wakeel-review.html':'wakeel-multi-business-preview.html';return send(res,200,fs.readFileSync(path.join(__dirname,'public',file)),'text/html; charset=utf-8',headers);}
      try{return send(res,200,JSON.stringify(await sheetClient.routerReview()),'application/json',headers);}catch(err){return send(res,502,'Unable to load requests','text/plain',headers);}
    }
    if (route.startsWith('/api/whatsapp/')) {
      const response = (status, data) => send(res, status, JSON.stringify(data), 'application/json', { 'Cache-Control': 'no-store' });
      // Do not expose WhatsApp history or sending on an unauthenticated production install.
      if (!DASH_PASS && !waLocalDemo) return response(403, { error: 'Protect the business desk with a dashboard password first.' });
      if (req.headers['sec-fetch-site'] === 'cross-site' || (req.headers.origin && ![PUBLIC_URL, 'http://' + req.headers.host].includes(req.headers.origin))) return response(403, { error: 'Origin not allowed.' });
      try {
        if (route === '/api/whatsapp/status' && req.method === 'GET') return response(200, whatsappDesk.status());
        if (route === '/api/whatsapp/messages' && req.method === 'GET') return response(200, await whatsappDesk.list(url.searchParams.get('phone') || ''));
        if (req.method === 'POST' && ['/api/whatsapp/send','/api/whatsapp/draft'].includes(route)) {
          if (req.headers['x-wakeel-whatsapp'] !== '1' || !String(req.headers['content-type'] || '').startsWith('application/json')) return response(403, { error: 'Invalid WhatsApp request.' });
          let input; try { input = JSON.parse(await readBody(req)); } catch { return response(400, { error: 'Invalid message request.' }); }
          if (!input || typeof input !== 'object') return response(400, { error: 'Invalid message request.' });
          return response(200, await (route.endsWith('/send') ? whatsappDesk.send(input) : whatsappDesk.draft(input)));
        }
        return response(404,{error:'Unknown WhatsApp action.'});
      } catch (err) { return response(err.status || 502, { error: err.status ? err.message : 'WhatsApp service is temporarily unavailable. Check history before retrying a send.' }); }
    }

    if (route === '/api/state' && req.method === 'GET') {
      return send(res, 200, JSON.stringify(stateForDashboard()), 'application/json', { 'Cache-Control': 'no-store' });
    }

    if (route === '/api/recordings' && req.method === 'GET') {
      try {
        return send(res, 200, JSON.stringify(await pipeline.listRecordings(url.searchParams.get('fresh') === '1')), 'application/json', { 'Cache-Control': 'no-store' });
      } catch (err) {
        return send(res, 502, JSON.stringify({ error: err.message }), 'application/json');
      }
    }
    const recFile = /^\/api\/recording-file\/(RE[0-9a-zA-Z_]+)$/.exec(route);
    if (recFile && req.method === 'GET') {
      if (!TWILIO_SID || !TWILIO_TOKEN) return send(res, 503, 'Add TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN to play recordings', 'text/plain');
      const base = (process.env.TWILIO_API_BASE || 'https://api.twilio.com').replace(/\/+$/, '');
      return streamAudio(req, res, `${base}/2010-04-01/Accounts/${encodeURIComponent(TWILIO_SID)}/Recordings/${recFile[1]}.mp3`);
    }

    const rec = /^\/api\/recording\/([^/]+)\/(call|voicemail)$/.exec(route);
    if (rec && req.method === 'GET') return streamRecording(req, res, decodeURIComponent(rec[1]), rec[2]);

    if (route === '/api/outgoing-calls' && req.method === 'GET') {
      try {
        return send(res, 200, JSON.stringify(await pipeline.listOutgoing()), 'application/json', { 'Cache-Control': 'no-store' });
      } catch (err) {
        return send(res, 502, JSON.stringify({ error: err.message }), 'application/json');
      }
    }

    if (route === '/api/outgoing' && req.method === 'POST') {
      try {
        const b = JSON.parse((await readBody(req)) || '{}');
        const staff = users.find((u) => u.id === b.userId);
        const patient = util.normalizePhone(String(b.to || ''));
        const cid = CALLER_IDS.find((c) => c.number === util.normalizePhone(String(b.callerId || '')));
        if (b.callerId && !cid) throw new Error('That caller ID is not in OUTBOUND_CALLER_IDS.');
        if (!staff || !staff.phone) throw new Error('Pick which staff phone should ring first.');
        if (!patient) throw new Error('The patient number does not look right. Use +966... or 05...');
        if (!TWILIO_SID || !TWILIO_TOKEN || !config.clinicNumber || !PUBLIC_URL) throw new Error('Outgoing calls need the Twilio keys, CLINIC_NUMBER and PUBLIC_URL.');
        const base = (process.env.TWILIO_API_BASE || 'https://api.twilio.com').replace(/\/+$/, '');
        const r = await fetch(`${base}/2010-04-01/Accounts/${encodeURIComponent(TWILIO_SID)}/Calls.json`, {
          method: 'POST',
          headers: { Authorization: 'Basic ' + Buffer.from(`${TWILIO_SID}:${TWILIO_TOKEN}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ From: config.clinicNumber, To: staff.phone, Url: `${PUBLIC_URL}/twilio/outbound?to=${encodeURIComponent(patient)}&staff=${encodeURIComponent(staff.name)}${cid ? '&cid=' + encodeURIComponent(cid.number) : ''}`, Method: 'POST' }).toString(),
          signal: AbortSignal.timeout(20000),
        });
        if (!r.ok) {
          const j = await r.json().catch(() => ({}));
          throw new Error(j.message || `Twilio answered ${r.status}.`);
        }
        return send(res, 200, JSON.stringify({ ok: true, ringing: staff.name }), 'application/json');
      } catch (err) {
        return send(res, 400, JSON.stringify({ error: err.message }), 'application/json');
      }
    }

    if (route === '/api/test-call' && req.method === 'POST') {
      if (!TEST_CALLS) return send(res, 403, JSON.stringify({ error: 'Test calls are switched off.' }), 'application/json');
      const name = url.searchParams.get('scenario') || 'third';
      if (!SCENARIOS[name]) return send(res, 400, JSON.stringify({ error: 'Unknown scenario.' }), 'application/json');
      runTestCall(name).catch((err) => console.error('Test call failed:', err));
      return send(res, 202, JSON.stringify({ started: name }), 'application/json');
    }

    const detail = /^\/api\/call\/([^/]+)$/.exec(route);
    if (detail && req.method === 'GET') {
      const id = decodeURIComponent(detail[1]);
      const call = calls.get(id);
      let transcript = (call && call.analysis && call.analysis.transcript) || pipeline.outgoingTranscript(id);
      // After a restart the words are only in the Google Sheet (Calls tab), so read them from there.
      if (!transcript && sheetClient.configured) {
        try {
          if (!sheetTranscripts.data || Date.now() - sheetTranscripts.at > 30000) {
            const out = await sheetClient.listTranscripts();
            sheetTranscripts = { at: Date.now(), data: new Map((out.calls || []).map((c) => [c.id, c.transcript])) };
          }
          transcript = sheetTranscripts.data.get(id) || '';
        } catch (err) {
          console.warn('Could not read transcripts from the sheet:', err.message);
        }
      }
      if (!call && !transcript) return send(res, 404, JSON.stringify({ error: 'Unknown call.' }), 'application/json');
      return send(res, 200, JSON.stringify({ transcript }), 'application/json', { 'Cache-Control': 'no-store' });
    }

    const appt = /^\/api\/appointments\/([^/]+)\/(edit|remove|reply)$/.exec(route);
    if (appt && req.method === 'POST') {
      try {
        const id = decodeURIComponent(appt[1]);
        const out = appt[2] === 'edit'
          ? await pipeline.editAppointment(id, JSON.parse((await readBody(req)) || '{}'))
          : appt[2] === 'reply'
            ? await pipeline.setReply(id, JSON.parse((await readBody(req)) || '{}'))
            : await pipeline.removeAppointment(id);
        return send(res, 200, JSON.stringify(out), 'application/json');
      } catch (err) {
        return send(res, 400, JSON.stringify({ error: err.message }), 'application/json');
      }
    }

    const fix = /^\/api\/calls\/([^/]+)\/confirm$/.exec(route);
    if (fix && req.method === 'POST') {
      try {
        const fields = JSON.parse((await readBody(req)) || '{}');
        const out = await pipeline.confirmBooking(decodeURIComponent(fix[1]), fields);
        return send(res, 200, JSON.stringify(out), 'application/json');
      } catch (err) {
        return send(res, 400, JSON.stringify({ error: err.message }), 'application/json');
      }
    }

    const again = /^\/api\/analyze\/([^/]+)$/.exec(route);
    if (again && req.method === 'POST') {
      try {
        pipeline.retry(decodeURIComponent(again[1])).catch((err) => console.error('Analysis failed:', err));
      } catch (err) {
        return send(res, 404, JSON.stringify({ error: err.message }), 'application/json');
      }
      return send(res, 202, JSON.stringify({ started: true }), 'application/json');
    }

    if (route === '/api/appointments' && req.method === 'POST') {
      try {
        const out = await pipeline.addAppointment(JSON.parse((await readBody(req)) || '{}'));
        return send(res, 200, JSON.stringify(out), 'application/json');
      } catch (err) {
        return send(res, 400, JSON.stringify({ error: err.message }), 'application/json');
      }
    }

    if (route === '/api/appointments' && req.method === 'GET') {
      try {
        const data = await pipeline.appointments(url.searchParams.get('fresh') === '1');
        return send(res, 200, JSON.stringify(data), 'application/json', { 'Cache-Control': 'no-store' });
      } catch (err) {
        return send(res, 200, JSON.stringify({ configured: true, rows: [], error: err.message }), 'application/json');
      }
    }

    if (route === '/api/reminders/run' && req.method === 'POST') {
      try {
        return send(res, 200, JSON.stringify(await pipeline.runReminders()), 'application/json');
      } catch (err) {
        return send(res, 400, JSON.stringify({ error: err.message }), 'application/json');
      }
    }

    if (route === '/api/recover' && req.method === 'POST') {
      try {
        return send(res, 200, JSON.stringify(await pipeline.recover()), 'application/json');
      } catch (err) {
        return send(res, 400, JSON.stringify({ error: err.message }), 'application/json');
      }
    }

    if (route === '/api/test-calls' && req.method === 'DELETE') {
      for (const [id, call] of calls) if (call.test) calls.delete(id);
      save();
      pipeline.removeTestRows().catch((err) => console.warn('Could not remove test rows from the sheet:', err.message));
      return send(res, 200, JSON.stringify({ ok: true }), 'application/json');
    }

    send(res, 404, 'Not found', 'text/plain');
  } catch (err) {
    console.error(err);
    if (!res.headersSent) send(res, 500, 'Server error', 'text/plain');
    else res.end();
  }
});

function send(res, status, body, type, extra) {
  res.writeHead(status, { 'Content-Type': type, ...(extra || {}) });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 100000) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** Twilio signs each webhook: base64(HMAC-SHA1(auth token, full URL + sorted form fields)). */
function validTwilioSignature(req, params) {
  const given = req.headers['x-twilio-signature'];
  if (!given) return false;
  let data = PUBLIC_URL + req.url;
  for (const key of Object.keys(params).sort()) data += key + params[key];
  const expected = crypto.createHmac('sha1', TWILIO_TOKEN).update(Buffer.from(data, 'utf8')).digest('base64');
  return safeEqual(given, expected);
}

function dashboardAuthOk(req) {
  if (!DASH_PASS) return true;
  const header = req.headers.authorization || '';
  if (!header.startsWith('Basic ')) return false;
  const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
  const split = decoded.indexOf(':');
  if (split < 0) return false;
  return safeEqual(decoded.slice(0, split), DASH_USER) && safeEqual(decoded.slice(split + 1), DASH_PASS);
}

function analysisView(call) {
  const a = call.analysis;
  if (!a) return null;
  return {
    status: a.status,
    outcome: a.outcome || '',
    language: a.language || '',
    summary: a.summary || '',
    patientName: a.patientName || '',
    patientPhone: a.patientPhone || '',
    staffEdited: a.staffEdited || '',
    date: a.date || '',
    time: a.time || '',
    treatment: a.treatment || '',
    confidence: a.confidence || '',
    reviewReason: a.reviewReason || '',
    notes: a.notes || '',
    error: a.error || '',
    at: a.at || a.startedAt || '',
    hasTranscript: Boolean(a.transcript),
  };
}

function stateForDashboard() {
  const list = [...calls.values()]
    .sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1))
    .slice(0, 300)
    .map((call) => ({
      id: call.id,
      from: call.from,
      startedAt: call.startedAt,
      endedAt: call.endedAt,
      outcome: outcome(call),
      answeredBy: call.answeredBy,
      talkSeconds: call.talkSeconds,
      totalSeconds: call.totalSeconds,
      steps: call.steps,
      hasRecording: Boolean(call.recording && call.recording.url),
      voicemailSeconds: call.voicemail ? call.voicemail.seconds : null,
      hasVoicemailAudio: Boolean(call.voicemail && call.voicemail.url),
      test: call.test,
      analysis: analysisView(call),
      messages: (call.messages || []).map((m) => ({ to: m.to, kind: m.kind, ok: m.ok, error: m.error || '', at: m.at, body: m.body || '' })),
    }));
  return {
    clinicName: config.clinicName,
    clinicNumber: config.clinicNumber,
    timezone: config.timezone,
    ringSeconds: config.ringSeconds,
    recordCalls: config.recordCalls,
    users: [...users.map(({ id, name, place, phone }) => ({ id, name, place, phone })), { id: 'voice-ai', name: 'Wakeel AI', place: 'AI voice demo', phone: '' }],
    callerIds: CALLER_IDS,
    stages: stages.map((g) => g.map((i) => users[i].id)),
    integrations: pipeline.status(),
    sheetUrl: process.env.SHEET_URL || '',
    testCalls: TEST_CALLS,
    scenarios: TEST_CALLS ? Object.entries(SCENARIOS).map(([id, s]) => ({ id, label: s.label })) : [],
    calls: list,
  };
}

/** Recordings live at Twilio. Fetch with our credentials so the browser never sees them. */
async function streamRecording(req, res, callId, kind) {
  const call = calls.get(callId);
  const rec = call && (kind === 'voicemail' ? call.voicemail : call.recording);
  if (!rec || !rec.url) return send(res, 404, 'No recording for this call', 'text/plain');

  let target;
  try {
    target = new URL(rec.url);
  } catch {
    return send(res, 404, 'No recording for this call', 'text/plain');
  }
  if (target.protocol !== 'https:' || !/(^|\.)twilio\.com$/.test(target.hostname)) {
    return send(res, 400, 'Recording address is not a Twilio address', 'text/plain');
  }
  if (!TWILIO_SID || !TWILIO_TOKEN) {
    return send(res, 503, 'Add TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN to play recordings', 'text/plain');
  }

  return streamAudio(req, res, target.href.replace(/\.(mp3|wav)$/, '') + '.mp3');
}

async function streamAudio(req, res, href) {
  const upstream = await fetch(href, {
    headers: { Authorization: 'Basic ' + Buffer.from(`${TWILIO_SID}:${TWILIO_TOKEN}`).toString('base64') },
  });
  if (!upstream.ok) return send(res, 502, `Twilio answered ${upstream.status} for this recording`, 'text/plain');
  const audio = Buffer.from(await upstream.arrayBuffer());

  const headers = { 'Content-Type': 'audio/mpeg', 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=3600' };
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (range && (range[1] || range[2])) {
    let start = range[1] ? Number(range[1]) : Math.max(0, audio.length - Number(range[2]));
    let end = range[1] && range[2] ? Math.min(Number(range[2]), audio.length - 1) : audio.length - 1;
    if (start > end || start >= audio.length) {
      res.writeHead(416, { 'Content-Range': `bytes */${audio.length}` });
      return res.end();
    }
    res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${audio.length}`, 'Content-Length': end - start + 1 });
    return res.end(audio.subarray(start, end + 1));
  }
  res.writeHead(200, { ...headers, 'Content-Length': audio.length });
  res.end(audio);
}

// ------------------------------------------------------------------ setup

function loadEnvFile(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return;
  }
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match || line.trim().startsWith('#')) continue;
    const value = match[2].replace(/^(['"])(.*)\1$/, '$2');
    if (process.env[match[1]] === undefined) process.env[match[1]] = value;
  }
}

function loadConfig() {
  const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'));
  // Real staff numbers can live in the host's settings instead of in the code.
  if (process.env.USERS_JSON) {
    try {
      cfg.users = JSON.parse(process.env.USERS_JSON);
    } catch {
      throw new Error('USERS_JSON is not valid JSON');
    }
  }
  if (process.env.CLINIC_NUMBER) cfg.clinicNumber = process.env.CLINIC_NUMBER;
  if (!Array.isArray(cfg.users) || cfg.users.length === 0) throw new Error('config.json needs at least one user');
  const seen = new Set();
  for (const user of cfg.users) {
    if (!user.id || !user.name || !user.phone) throw new Error('Each user in config.json needs id, name and phone');
    if (user.id === 'voicemail' || seen.has(user.id)) throw new Error(`User id "${user.id}" is not allowed or is repeated`);
    if (!/^\+[1-9]\d{6,14}$/.test(user.phone)) throw new Error(`Phone for ${user.name} must look like +9665XXXXXXXX`);
    seen.add(user.id);
  }
  // Users with the same "group" ring at the same time. Groups go in the order they first appear.
  // A user with no group rings alone, on their own turn.
  const order = [];
  const byGroup = new Map();
  cfg.users.forEach((user, idx) => {
    const key = user.group === undefined || user.group === null || user.group === '' ? `solo-${idx}` : `g-${user.group}`;
    if (!byGroup.has(key)) {
      byGroup.set(key, []);
      order.push(key);
    }
    byGroup.get(key).push(idx);
  });
  cfg.stages = order.map((key) => byGroup.get(key));
  cfg.ringSeconds = Math.min(60, Math.max(5, Number(cfg.ringSeconds) || 10));
  cfg.voicemailMaxSeconds = Math.min(600, Math.max(10, Number(cfg.voicemailMaxSeconds) || 120));
  cfg.timezone = cfg.timezone || 'Asia/Riyadh';
  cfg.reminderHour = Number.isInteger(cfg.reminderHour) ? cfg.reminderHour : 17;
  return cfg;
}

voiceReceptionist.attach(server);
if (require.main === module) {
  if (process.env.AI_RECEPTIONIST === '1' && !voiceReceptionist.ready) {
    console.warn('Voice AI demo not enabled: check required environment variables and ws dependency. Normal routing remains active.');
  }
  server.listen(PORT, () => {
    console.log(`${config.clinicName} phone desk is running on port ${PORT}`);
    console.log(`Rings in order: ${stages.map((g) => g.map((i) => users[i].name).join(' + ')).join(' > ')} > voicemail (${config.ringSeconds}s each)`);
    if (users.some((u) => /^\+96650000000\d$/.test(u.phone))) {
      console.warn('! config.json still has placeholder phone numbers. Put the real ones in before a live call.');
    }
    if (!DASH_PASS) console.warn('! DASHBOARD_PASSWORD is empty: anyone with the link can open the dashboard.');
    if (!VERIFY_TWILIO) console.warn('! PUBLIC_URL or TWILIO_AUTH_TOKEN is empty: webhooks are not checked for a Twilio signature.');
    if (TEST_CALLS) console.log('Test calls are on (TEST_CALLS=1).');
    const st = pipeline.status();
    if (!st.transcription.configured) console.warn('! GEMINI_API_KEY is empty: calls will not be transcribed.');
    if (!st.whatsapp.configured) console.warn('! TWILIO_WHATSAPP_FROM is empty: no WhatsApp messages will be sent.');
    if (!st.sheet.configured) console.warn('! SHEET_WEBHOOK_URL or SHEET_SECRET is empty: nothing is written to Google Sheets.');
    pipeline.startScheduler();
    if (process.env.AUTO_RECOVER !== '0' && TWILIO_SID && TWILIO_TOKEN) {
      setTimeout(() => {
        pipeline.recover().then((r) => r.recovered && console.log(`Brought back ${r.recovered} call(s) from Twilio.`)).catch((err) => console.warn('Could not bring calls back from Twilio:', err.message));
      }, 4000).unref();
    }
    pipeline.ping();
  });
}

module.exports = { server, webhooks, calls, config };
