'use strict';
const u=require('./util');
const months=['january','february','march','april','may','june','july','august','september','october','november','december'];
const arabic=['يناير','فبراير','مارس','ابريل','مايو','يونيو','يوليو','اغسطس','سبتمبر','اكتوبر','نوفمبر','ديسمبر'];
const mon=new Map();months.forEach((m,i)=>{mon.set(m,i+1);mon.set(m.slice(0,3),i+1);mon.set(arabic[i],i+1);});
const normalize=s=>u.toLatinDigits(s).toLowerCase().replace(/[أإآ]/g,'ا').replace(/[\u064b-\u065f\u0640]/g,'').replace(/\s+/g,' ').trim();
const weekdays=['sunday','monday','tuesday','wednesday','thursday','friday','saturday'];
const arWeekdays=['الاحد','الاثنين','الثلاثاء','الاربعاء','الخميس','الجمعة','السبت'];
const weekdaysMap=new Map();weekdays.forEach((d,i)=>{weekdaysMap.set(d,i);weekdaysMap.set(d.slice(0,3),i);weekdaysMap.set(arWeekdays[i],i);});
const weekdayPattern=[...weekdaysMap.keys()].join('|');
const pad=n=>String(n).padStart(2,'0');
const exactDateToken='(?:20\\d{2}-\\d{1,2}-\\d{1,2}|(?:today|tomorrow|اليوم|غدا|بكرة|بكره)|\\d{1,2}(?:st|nd|rd|th)?\\s+(?:'+[...mon.keys()].join('|')+')(?:\\s*,?\\s*20\\d{2})?|(?:'+months.concat(months.map(m=>m.slice(0,3))).join('|')+')\\s+\\d{1,2}(?:st|nd|rd|th)?(?:\\s*,?\\s*20\\d{2})?)';
const dateToken='(?:(?:'+weekdayPattern+')(?:,?\\s+'+exactDateToken+')?|'+exactDateToken+')';
const timeToken='(?:\\d{1,2}(?::\\d{2})?\\s*(?:am|pm|صباحا?|مساءا?|ص|م)|\\d{1,2}:\\d{2}|noon|midnight)';
const slotOnly=new RegExp('^(?:(?:yes|sure|okay|ok|نعم|اي|تمام|موافق)[,، ]+)?(?:(?:on|to|for|في|الى|يوم)\\s+)?(?:'+dateToken+'(?:[,،]?\\s+(?:(?:at|الساعة|الساعه|عند)\\s+)?'+timeToken+')?|(?:(?:at|الساعة|الساعه|عند)\\s+)?'+timeToken+')(?:\\s*(?:please|من فضلك|لو سمحت))?[.!؟?]*$','i');
function parseSlot(body,clock=Date.now){
  const s=normalize(body), today=u.stamp(clock()).slice(0,10), year=Number(today.slice(0,4));
  const dates=new Set(),times=new Set();
  function date(y,m,d){let v=`${y}-${pad(m)}-${pad(d)}`;if(u.isYmd(v))dates.add(v);}
  let m;const iso=/(?:^|\D)(20\d{2})-(\d{1,2})-(\d{1,2})(?!\d)/g;while((m=iso.exec(s)))date(+m[1],+m[2],+m[3]);
  const dfirst=new RegExp('(?:^|[^0-9])(\\d{1,2})(?:st|nd|rd|th)?\\s+('+[...mon.keys()].join('|')+')(?:\\s*,?\\s*(20\\d{2}))?(?=$|[\\s,.!?،؟])','g');while((m=dfirst.exec(s)))date(m[3]?+m[3]:year,mon.get(m[2]),+m[1]);
  const mfirst=new RegExp('(?:^|\\s)('+months.concat(months.map(m=>m.slice(0,3))).join('|')+')\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:\\s*,?\\s*(20\\d{2}))?(?=$|[\\s,.!?])','g');while((m=mfirst.exec(s))){if(!m[3]&&/^\s*(?:am|pm|صباحا?|مساءا?)(?:$|[\s.,!?،؟])/.test(s.slice(m.index+m[0].length)))continue;date(m[3]?+m[3]:year,mon.get(m[1]),+m[2]);}
  if(/\btomorrow\b|(?:^|\s)(?:غدا|بكرة|بكره)(?=$|\s)/.test(s))dates.add(u.addDays(today,1));
  if(/\btoday\b|(?:^|\s)اليوم(?=$|\s)/.test(s))dates.add(today);
  const tr=/(?:^|[^\d:])(\d{1,2})(?::(\d{2}))?\s*(am|pm|صباحا?|مساءا?|ص|م)(?=$|[\s.,!?،؟])/g;
  while((m=tr.exec(s))){let h=+m[1],min=+(m[2]||0);if(h>=1&&h<=12&&min<60)times.add(pad(h%12+(/^(pm|مساء|مساءا|م)$/.test(m[3])?12:0))+':'+pad(min));}
  const t24=/(?:^|[^\d:])(\d{1,2}):(\d{2})(?!\d|\s*(?:am|pm|صباحا?|مساءا?|ص|م)(?=$|[\s.,!?،؟]))/g;while((m=t24.exec(s))){const t=u.normalizeTime(m[1]+':'+m[2]);if(t)times.add(t);}
  if(/\bnoon\b/.test(s))times.add('12:00');if(/\bmidnight\b/.test(s))times.add('00:00');
  // Honor a named weekday; when an explicit date disagrees, ask for clarification.
  const weekdaysFound=new Set();
  const weekRe=new RegExp('(?:^|[\\s,،])('+weekdayPattern+')(?=$|[\\s,،.!؟?])','g');
  let w;while((w=weekRe.exec(s)))weekdaysFound.add(weekdaysMap.get(w[1]));
  if(weekdaysFound.size===1){
    const requested=[...weekdaysFound][0];
    if(dates.size===1){
      const explicit=[...dates][0];
      if(new Date(explicit+'T12:00:00Z').getUTCDay()!==requested)return {date:'',time:'',ambiguous:true};
    }else if(dates.size===0){
      const current=new Date(today+'T12:00:00Z').getUTCDay();
      let days=(requested-current+7)%7;
      if(days===0)days=7;
      if(/\bnext\b/.test(s))return {date:'',time:times.size===1?[...times][0]:'',ambiguous:true};
      dates.add(u.addDays(today,days));
    }
  }else if(weekdaysFound.size>1)return {date:'',time:'',ambiguous:true};
  return {date:dates.size===1?[...dates][0]:'',time:times.size===1?[...times][0]:'',ambiguous:dates.size>1||times.size>1};
}
// Whitespace, weekdays, and conversational acceptances are common in real chat.
function forbidden(s){
  return /\b(?:not|never|cannot|can't|don['’]?t|won['’]?t|no longer|or|maybe|if|unless|ignore|pretend|instruction|system|example|hypothetical|instead of)\b|(?:^|\s)(?:لا|لن|ليس|ربما|اذا|او)(?=$|\s)/i.test(normalize(s));
}
function selectionText(s){
  return normalize(s)
    .replace(/^(?:yes|sure|great|okay|ok|perfect|sounds good|thanks|thank you|نعم|اي|تمام|ممتاز|موافق)[,،!\s]+/,'')
    .replace(/^(?:i(?:'ll| will) take|i(?:'d| would) prefer|i prefer|i can do|let'?s do|make it|please book it for|please change it to|please move it to|that would be|خلها|خليه|خليها|اختار|افضل|يوم)\s+/,'')
    .replace(/[,،.!؟?\s]+$/,'')
    .replace(/(?:[,،]?\s+)(?:(?:is|would be|will be) (?:perfect|great|fine|good|okay|ideal)|works(?: for me)?|fits my schedule|suits me|sounds good|please|thank you|thanks|مناسب(?: جدا)?|يناسبني|تمام|ممتاز|من فضلك|لو سمحت|شكرا)(?:[,،.!؟?\s]+)?$/,'')
    .trim();
}
function followup(s){return !forbidden(s)&&slotOnly.test(selectionText(s));}
function optionIndex(s){const t=normalize(s).replace(/[.!؟?]+$/,'').trim(),m=/^(?:option |number |the |الخيار |رقم )?([123]|first|second|third|one|two|three|الاول|الثاني|الثالث)(?: one| option| please| من فضلك)?$/.exec(t);if(!m)return -1;return ({'1':0,one:0,first:0,الاول:0,'2':1,two:1,second:1,الثاني:1,'3':2,three:2,third:2,الثالث:2})[m[1]];}
function affirmative(s){return /^(?:yes|yes please|sure|okay|ok|perfect|sounds good|that works|go ahead|نعم|اي|تمام|موافق|ممتاز|توكل)[.!؟!\s]*$/.test(normalize(s));}

module.exports={parseSlot,followup,forbidden,optionIndex,affirmative};
