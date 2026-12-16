'use strict';
const u=require('./util');
const months=['january','february','march','april','may','june','july','august','september','october','november','december'];
const arabic=['يناير','فبراير','مارس','ابريل','مايو','يونيو','يوليو','اغسطس','سبتمبر','اكتوبر','نوفمبر','ديسمبر'];
const mon=new Map();months.forEach((m,i)=>{mon.set(m,i+1);mon.set(m.slice(0,3),i+1);mon.set(arabic[i],i+1);});
const engHours={one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10,eleven:11,twelve:12};
const arHours={الواحدة:1,الثانية:2,الثالثة:3,الرابعة:4,الخامسة:5,السادسة:6,السابعة:7,الثامنة:8,التاسعة:9,العاشرة:10};
function normalize(s){
  let t=u.toLatinDigits(s).toLowerCase().replace(/[أإآ]/g,'ا').replace(/[\u064b-\u065f\u0640]/g,'').replace(/[’‘]/g,"'").replace(/\s+/g,' ').trim();
  t=t.replace(/\b([ap])\s*\.\s*m\.?/g,'$1m').replace(/\b(\d{1,2})(?:st|nd|rd|th)\s+of\s+/g,'$1 ');
  t=t.replace(/\b(half past|quarter past|quarter to)\s+([a-z]+|\d{1,2})\s*(am|pm)\b/g,(all,p,h,amp)=>{let n=engHours[h]||+h;if(!n||n>12)return all;if(p==='quarter to')n=n===1?12:n-1;return n+':'+(p==='half past'?'30':p==='quarter past'?'15':'45')+' '+amp;});
  t=t.replace(/\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+(?=(?:am|pm|o'clock|in the morning|in the afternoon|in the evening)\b)/g,(_,w)=>engHours[w]+' ');
  t=t.replace(/(?:^|\s)(الواحدة|الثانية|الثالثة|الرابعة|الخامسة|السادسة|السابعة|الثامنة|التاسعة|العاشرة)(?=\s+(?:صباحا?|مساءا?))/g,(full,w)=>' '+arHours[w]);
  t=t.replace(/\b(\d{1,2}(?::\d{2})?)\s*(?:o'clock\s*)?(?:in the morning|in the afternoon|in the evening|at night)\b/g,(all,h)=>h+(/morning/.test(all)?' am':' pm'));
  t=t.replace(/\b(\d{1,2})(?::(\d{2}))?\s*(morning|afternoon|evening)\b/g,(_,h,m,period)=>h+(m?':'+m:'')+(period==='morning'?' am':' pm'));
  return t.replace(/\s+/g,' ').trim();
}
const weekdays=['sunday','monday','tuesday','wednesday','thursday','friday','saturday'];
const arWeekdays=['الاحد','الاثنين','الثلاثاء','الاربعاء','الخميس','الجمعة','السبت'];
const weekdaysMap=new Map();weekdays.forEach((d,i)=>{weekdaysMap.set(d,i);weekdaysMap.set(d.slice(0,3),i);weekdaysMap.set(arWeekdays[i],i);});
const weekdayPattern=[...weekdaysMap.keys()].join('|');
const pad=n=>String(n).padStart(2,'0');
const numericDateToken='(?:20\\d{2}[-/]\\d{1,2}[-/]\\d{1,2}|\\d{1,2}[-/]\\d{1,2}(?:[-/](?:20\\d{2}|\\d{2}))?)';
const exactDateToken='(?:'+numericDateToken+'|(?:today|tomorrow|اليوم|غدا|بكرة|بكره)|\\d{1,2}(?:st|nd|rd|th)?\\s+(?:'+[...mon.keys()].join('|')+')(?:\\s*,?\\s*20\\d{2})?|(?:'+months.concat(months.map(m=>m.slice(0,3))).join('|')+')\\s+\\d{1,2}(?:st|nd|rd|th)?(?:\\s*,?\\s*20\\d{2})?)';
const dateToken='(?:(?:next\\s+)?(?:'+weekdayPattern+')(?:,?\\s+'+exactDateToken+')?|'+exactDateToken+')';
const timeToken='(?:\\d{1,2}(?::\\d{2})?\\s*(?:am|pm|صباحا?|مساءا?|ص|م)|\\d{1,2}:\\d{2}|noon|midnight|\\d{1,2}\\s*o\'clock|\\d{1,2})';
const tPrefix='(?:(?:at|@|الساعة|الساعه|عند)\\s*)?';
const dPrefix='(?:(?:on|to|for|في|الى|يوم)\\s+)?';
const slotOnly=new RegExp('^(?:'+dPrefix+dateToken+'(?:[,،]?\\s*'+tPrefix+timeToken+')?|'+tPrefix+timeToken+'(?:[,،]?\\s+'+dPrefix+dateToken+')?)$','i');
function parseSlot(body,clock=Date.now){
  const s=normalize(body), today=u.stamp(clock()).slice(0,10), year=Number(today.slice(0,4));
  const dates=new Set(),times=new Set();let ambiguousNumeric=false;
  function date(y,m,d){let v=`${y}-${pad(m)}-${pad(d)}`;if(u.isYmd(v))dates.add(v);else ambiguousNumeric=true;}
  let m;const iso=/(?:^|[\s,،])(20\d{2})[-/](\d{1,2})[-/](\d{1,2})(?=$|[\s,.!?،؟])/g;while((m=iso.exec(s)))date(+m[1],+m[2],+m[3]);
  const numeric=/(?:^|[\s,،])(\d{1,2})[-/](\d{1,2})(?:[-/](20\d{2}|\d{2}))?(?=$|[\s,.!?،؟])/g;
  while((m=numeric.exec(s))){let a=+m[1],b=+m[2],y=m[3]?(m[3].length===2?2000+ +m[3]:+m[3]):year;if(a>12&&b<=12)date(y,b,a);else if(b>12&&a<=12)date(y,a,b);else if(a===b&&a<=12)date(y,a,b);else ambiguousNumeric=true;}
  const dfirst=new RegExp('(?:^|[^0-9])(\\d{1,2})(?:st|nd|rd|th)?\\s+('+[...mon.keys()].join('|')+')(?:\\s*,?\\s*(20\\d{2}))?(?=$|[\\s,.!?،؟])','g');while((m=dfirst.exec(s)))date(m[3]?+m[3]:year,mon.get(m[2]),+m[1]);
  const mfirst=new RegExp('(?:^|\\s)('+months.concat(months.map(m=>m.slice(0,3))).join('|')+')\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:\\s*,?\\s*(20\\d{2}))?(?=$|[\\s,.!?])','g');while((m=mfirst.exec(s))){if(/\d{1,2}(?:st|nd|rd|th)?\s*$/.test(s.slice(0,m.index+1)))continue;if(!m[3]&&/^\s*(?:am|pm|صباحا?|مساءا?)(?:$|[\s.,!?،؟])/.test(s.slice(m.index+m[0].length)))continue;date(m[3]?+m[3]:year,mon.get(m[1]),+m[2]);}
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
      if(days===0){const now=u.stamp(clock()).slice(11,16);if(times.size!==1||[...times][0]<=now)return {date:'',time:times.size===1?[...times][0]:'',ambiguous:true};}
      if(/\bnext\b/.test(s))return {date:'',time:times.size===1?[...times][0]:'',ambiguous:true};
      dates.add(u.addDays(today,days));
    }
  }else if(weekdaysFound.size>1)return {date:'',time:'',ambiguous:true};
  let hour;
  if(times.size===0){
    const clean=selectionText(s);
    let bare=/(?:^|\s)(?:at|@|الساعة|الساعه|عند)\s*(\d{1,2})(?:\s*o'clock)?(?=$|[\s,.!?،؟])/.exec(clean);
    if(!bare&&dates.size===1){
      bare=/^(\d{1,2})(?:\s*o'clock)?\s+(?:on\s+)?(?:today|tomorrow|يوم|غدا|بكرة|ال)/.exec(clean);
      if(!bare)bare=/(?:today|tomorrow|غدا|بكرة|بكره|اليوم)\s+(\d{1,2})(?:\s*o'clock)?$/.exec(clean);
      if(!bare)bare=/(?:^|\s)(?:20\d{2}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}(?:[-/](?:20\d{2}|\d{2}))?)\s+(\d{1,2})$/.exec(clean);
      if(!bare)bare=new RegExp('(?:'+weekdayPattern+'|'+[...mon.keys()].join('|')+'|20\\d{2})\\s+(\\d{1,2})(?:\\s*o\'clock)?$').exec(clean);
    }
    if(!bare&&/^\d{1,2}(?:\s*o'clock)?$/.test(clean))bare=/^(\d{1,2})/.exec(clean);
    if(bare){const h=+bare[1];if(h>12&&h<=23)times.add(pad(h)+':00');else if(h>=1&&h<=12)hour=h;}
  }
  return {date:dates.size===1?[...dates][0]:'',time:times.size===1?[...times][0]:'',ambiguous:ambiguousNumeric||dates.size>1||times.size>1,...(hour?{hour}:{})};
}
// Whitespace, weekdays, and conversational acceptances are common in real chat.
function forbidden(s){
  return /\b(?:not|never|cannot|can't|don['’]?t|won['’]?t|no longer|or|maybe|if|unless|ignore|pretend|instruction|system|example|hypothetical|instead of)\b|(?:^|\s)(?:لا|لن|ليس|ربما|اذا|او)(?=$|\s)/i.test(normalize(s));
}
function selectionText(s){
  let t=normalize(s)
    .replace(/^(?:yes|sure|great|okay|ok|perfect|sounds good|thanks|thank you|نعم|اي|تمام|ممتاز|موافق)[,،!\s]+/,'')
    .replace(/^(?:i(?:'ll| will) (?:take|choose|select|go with)|i(?:'d| would) like|i think|i(?:'d| would) prefer|i prefer|i can do|i choose|i select|let'?s (?:do|go with)|make it|please (?:book it for|change it to|move it to|choose|select|take)|that would be|go with|خلها|خليه|خليها|اختار|اخترت|ابغى|ابي|افضل|يوم)\s+/,'')
    .replace(/[,،.!؟?\s]+$/,'')
    .replace(/(?:[,،]?\s+)(?:(?:is|would be|will be) (?:perfect|great|fine|good|okay|ideal)|works(?: for me)?|fits my schedule|is okay with me|will work|is better for me|is best for me|is my preference|suits me|sounds (?:good|great|perfect)|looks (?:good|great|fine)|works for me|is fine with me|please|thank you|thanks|مناسب(?: جدا)?|يناسبني|تمام|ممتاز|من فضلك|لو سمحت|شكرا)(?:[,،.!؟?\s]+)?$/,'')
    .trim();
  for(let i=0;i<3;i++)t=t.replace(/(?:[,،]?\s+)(?:please|thanks|thank you|sounds (?:good|great|perfect)|looks (?:good|great|fine)|(?:is|would be|will be) (?:perfect|great|fine|good|okay|ideal)|works(?: for me)?|suits me|is better for me|is best for me|is my preference|تمام|ممتاز|مناسب(?: جدا)?|يناسبني|شكرا|من فضلك|لو سمحت)[,.!?؟\s]*$/,'').trim();
  return t;
}
function followup(s){return !forbidden(s)&&slotOnly.test(selectionText(s));}
function optionIndex(s){
  if(forbidden(s))return -1;
  const t=selectionText(s).replace(/^(?:the|الخيار|خيار)\s+/,'').replace(/^(?:option(?: number)?|choice(?: number)?|number|رقم|خيار|الخيار)\s*[:#]?\s*/,'');
  const m=/^([123](?:st|nd|rd)?|first|second|third|one|two|three|الاول|الثاني|الثالث|اول|ثاني|ثالث)(?:\s+(?:one|option|choice|خيار|الخيار))?$/.exec(t);
  if(!m)return -1;
  return ({'1':0,'1st':0,one:0,first:0,الاول:0,اول:0,'2':1,'2nd':1,two:1,second:1,الثاني:1,ثاني:1,'3':2,'3rd':2,three:2,third:2,الثالث:2,ثالث:2})[m[1]];
}
function periodReply(s){const t=selectionText(s);return /^(?:am|morning|in the morning|صباحا?|الصباح|ص)$/.test(t)?'am':/^(?:pm|afternoon|evening|in the afternoon|in the evening|مساءا?|المساء|م)$/.test(t)?'pm':'';}
function affirmative(s){return /^(?:yes|yes please|sure|okay|ok|perfect|sounds good|that works|go ahead|نعم|اي|تمام|موافق|ممتاز|توكل)[.!؟!\s]*$/.test(normalize(s));}

module.exports={parseSlot,followup,forbidden,optionIndex,affirmative,periodReply};
