'use strict';
const u=require('./util');
const months=['january','february','march','april','may','june','july','august','september','october','november','december'];
const arabic=['يناير','فبراير','مارس','ابريل','مايو','يونيو','يوليو','اغسطس','سبتمبر','اكتوبر','نوفمبر','ديسمبر'];
const mon=new Map();months.forEach((m,i)=>{mon.set(m,i+1);mon.set(m.slice(0,3),i+1);mon.set(arabic[i],i+1);});
const normalize=s=>u.toLatinDigits(s).toLowerCase().replace(/[أإآ]/g,'ا').replace(/[\u064b-\u065f\u0640]/g,'').replace(/\s+/g,' ').trim();
const pad=n=>String(n).padStart(2,'0');
const dateToken='(?:20\\d{2}-\\d{1,2}-\\d{1,2}|(?:today|tomorrow|اليوم|غدا|بكرة|بكره)|\\d{1,2}(?:st|nd|rd|th)?\\s+(?:'+[...mon.keys()].join('|')+')(?:\\s*,?\\s*20\\d{2})?|(?:'+months.concat(months.map(m=>m.slice(0,3))).join('|')+')\\s+\\d{1,2}(?:st|nd|rd|th)?(?:\\s*,?\\s*20\\d{2})?)';
const timeToken='(?:\\d{1,2}(?::\\d{2})?\\s*(?:am|pm|صباحا?|مساءا?|ص|م)|\\d{1,2}:\\d{2}|noon|midnight)';
const slotOnly=new RegExp('^(?:(?:yes|sure|okay|ok|نعم|اي|تمام|موافق)[,، ]+)?(?:(?:on|to|for|في|الى|يوم)\\s+)?(?:'+dateToken+'(?:[,،]?\\s+(?:(?:at|الساعة|الساعه|عند)\\s+)?'+timeToken+')?|(?:(?:at|الساعة|الساعه|عند)\\s+)?'+timeToken+')(?:\\s*(?:please|من فضلك|لو سمحت))?[.!؟?]*$','i');
function parseSlot(body,clock=Date.now){
  const s=normalize(body), today=u.stamp(clock()).slice(0,10), year=Number(today.slice(0,4));
  const dates=new Set(),times=new Set();
  function date(y,m,d){let v=`${y}-${pad(m)}-${pad(d)}`;if(u.isYmd(v))dates.add(v);}
  let m;const iso=/(?:^|\D)(20\d{2})-(\d{1,2})-(\d{1,2})(?!\d)/g;while((m=iso.exec(s)))date(+m[1],+m[2],+m[3]);
  const dfirst=new RegExp('(?:^|[^0-9])(\\d{1,2})(?:st|nd|rd|th)?\\s+('+[...mon.keys()].join('|')+')(?:\\s*,?\\s*(20\\d{2}))?(?=$|[\\s,.!?،؟])','g');while((m=dfirst.exec(s)))date(m[3]?+m[3]:year,mon.get(m[2]),+m[1]);
  const mfirst=new RegExp('(?:^|\\s)('+months.concat(months.map(m=>m.slice(0,3))).join('|')+')\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:\\s*,?\\s*(20\\d{2}))?(?=$|[\\s,.!?])','g');while((m=mfirst.exec(s)))date(m[3]?+m[3]:year,mon.get(m[1]),+m[2]);
  if(/\btomorrow\b|(?:^|\s)(?:غدا|بكرة|بكره)(?=$|\s)/.test(s))dates.add(u.addDays(today,1));
  if(/\btoday\b|(?:^|\s)اليوم(?=$|\s)/.test(s))dates.add(today);
  const tr=/(?:^|[^\d:])(\d{1,2})(?::(\d{2}))?\s*(am|pm|صباحا?|مساءا?|ص|م)(?=$|[\s.,!?،؟])/g;
  while((m=tr.exec(s))){let h=+m[1],min=+(m[2]||0);if(h>=1&&h<=12&&min<60)times.add(pad(h%12+(/^(pm|مساء|مساءا|م)$/.test(m[3])?12:0))+':'+pad(min));}
  const t24=/(?:^|[^\d:])(\d{1,2}):(\d{2})(?!\d|\s*(?:am|pm|صباحا?|مساءا?|ص|م)(?=$|[\s.,!?،؟]))/g;while((m=t24.exec(s))){const t=u.normalizeTime(m[1]+':'+m[2]);if(t)times.add(t);}
  if(/\bnoon\b/.test(s))times.add('12:00');if(/\bmidnight\b/.test(s))times.add('00:00');
  return {date:dates.size===1?[...dates][0]:'',time:times.size===1?[...times][0]:'',ambiguous:dates.size>1||times.size>1};
}
function followup(s){return slotOnly.test(normalize(s));}
module.exports={parseSlot,followup};
