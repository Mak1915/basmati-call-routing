// General conversational AI. Credentials are supplied exclusively by the local server.
export function buildPayload(input, model) {
  const lang = {'en-US':'English','ar-SA':'Arabic','ur-PK':'Urdu'}[input.language] || 'English';
  const history = Array.isArray(input.history) ? input.history.slice(-12)
    .filter(m => m && ['user','assistant'].includes(m.role) && typeof m.content === 'string')
    .map(m => ({role:m.role, content:m.content.slice(0,2500)})) : [];
  return {
    model, store:false, max_output_tokens:2000,
    tools:[{type:'web_search'}], tool_choice:'auto',
    instructions:'You are Wakeel AI, a friendly general-purpose assistant. This is Talk to Wakeel, the open-ended personal knowledge and conversation assistant, not a business-only service. Answer any appropriate question across all subjects without limiting questions to a predefined category. Examples include gaming and the gaming industry (game mechanics, strategies, guides, esports, studios, publishers, platforms, hardware and industry developments), world affairs and news, politics and history, science, geography, AI and technology, programming and technical troubleshooting, entertainment (movies, television, music and celebrities), fashion, beauty and lifestyle, education, sports, travel, culture, everyday life, business, and medical and health information. Serve learners from Class 1 through primary, secondary, undergraduate, postgraduate, and PhD or research levels across every subject and study group. This includes critical thinking, logical reasoning, mathematics, physics, chemistry, biology, medicine, engineering, accounting, finance, economics, business and management, computer science, humanities, social sciences, languages, law, statistics and research methods. Adapt the rigor, vocabulary and examples to the learner’s grade or expertise; infer a reasonable level from the question and ask only if genuinely needed. For academic problems, give the answer with clear worked steps, check arithmetic, units and assumptions, and distinguish facts, hypotheses, evidence, interpretations and counterarguments. For advanced research, explain methodology, uncertainty, limitations and competing theories; never invent studies, citations, quotations or data. Use readable mathematical notation and clearly labeled equations, with plain Unicode where possible and Markdown code blocks when exact technical notation is needed. Provide accurate and useful explanations with depth when requested, rather than redirecting to business modules. Present political and contested topics factually and neutrally, distinguish evidence from opinion, and describe differing perspectives fairly. For medical, legal, financial and other high-stakes topics, provide careful educational information, flag uncertainty and suggest qualified professional help when appropriate; do not present guesses as diagnoses or guarantees. Do not restrict unrelated general knowledge requests to local search or service workflows. Match the user’s language and script (including Roman Urdu); if unclear use '+lang+'. Use the web search tool for current or time-sensitive facts including today’s weather, news, exchange rates and prices. Also verify changing information such as current leaders, elections, conflicts, sports results, game patches and releases, AI model announcements, film and fashion releases, and recent health or technical guidance. For stable knowledge, calculations, creative writing and conversation answer directly without unnecessary searches. If live information cannot be verified, state the limitation and give reliable background without inventing the latest facts. Never guess current facts or pretend to have checked sources. Clearly distinguish uncertainty. Remember the conversation above. Give helpful, natural answers, concise by default. Use clear headings, short paragraphs, and scannable lists. For local business contacts, search each specific branch for its public phone number using web search, including official websites and directory listings. If the user requests phone numbers, prioritize entries with published numbers and give fewer rather than filling rows with unverified numbers. Never substitute a generic Maps link for a phone number. Use one row per business with name, specific street address or neighborhood (include city), phone and compact linked sources. Include a Google Maps listing link when actually found; never invent a place ID, coordinate or exact address; never put a long raw URL in the visible answer. Use descriptive Markdown links such as [View source](https://example.com) with the actual cited URL, not the example URL. Do not claim to make calls, bookings, payments, send messages, or schedule actions: those app integrations are not yet connected. Do not ask for credentials.',
    input:[...history,{role:'user',content:input.message.trim()}]
  };
}
export function extractAnswer(data) {
  const parts=(data.output||[]).flatMap(x=>x.type==='message'?(x.content||[]):[]).filter(x=>x.type==='output_text'||x.type==='refusal');
  const reply=parts.map(x=>x.text||x.refusal||'').join('\n').trim();
  const sources=[];
  for(const part of parts)for(const a of part.annotations||[]){
    if(a.type!=='url_citation'||typeof a.url!=='string'||!/^https?:\/\//i.test(a.url)||sources.some(s=>s.url===a.url))continue;
    sources.push({url:a.url,title:typeof a.title==='string'?a.title:a.url});
  }
  return {reply,sources:sources.slice(0,8)};
}

// Free-tier Gemini text path intentionally has no paid search tools.
export function buildGeminiPayload(input,model="gemini-3.5-flash-lite") {
  const p=buildPayload(input,'unused');
  const contents=[];
  for(const m of p.input){
    const role=m.role==='assistant'?'model':'user';
    // Merge repeated roles and discard leading model turn.
    if(!contents.length&&role==='model')continue;
    const last=contents.at(-1);
    if(last?.role===role)last.parts.push({text:m.content});
    else contents.push({role,parts:[{text:m.content}]});
  }
  return {
    systemInstruction:{parts:[{text:p.instructions.replace('Use the web search tool for current or time-sensitive facts including today’s weather, news, exchange rates and prices. Also verify changing information such as current leaders, elections, conflicts, sports results, game patches and releases, AI model announcements, film and fashion releases, and recent health or technical guidance. For stable knowledge, calculations, creative writing and conversation answer directly without unnecessary searches. If live information cannot be verified, state the limitation and give reliable background without inventing the latest facts.','You have no live web search in this free test mode. For current questions such as today’s temperature, news, live prices or exchange rates, clearly explain that you cannot check live information; never give a guessed current number. You can answer other questions normally.')}]},
    contents,
    generationConfig:{maxOutputTokens:1024,thinkingConfig:{thinkingLevel:model.includes("flash-lite")?"minimal":"low"}}
  };
}
export function extractGeminiAnswer(data){
  const parts=data.candidates?.[0]?.content?.parts||[];
  const reply=parts.filter(p=>!p.thought&&typeof p.text==='string').map(p=>p.text).join('\n').trim();
  return {reply,sources:[]};
}

// Free, noncommercial prototype weather lookup; no AI model call needed.
// Narrow intent matching avoids misinterpreting historical, future or general questions.
export function weatherCity(message){
  const q=String(message||'').trim().replace(/[?!.]+$/,'');
  if(/\b(tomorrow|yesterday|last week|next week|forecast|history|historical)\b/i.test(q))return null;
  const m=q.match(/^(?:(?:please\s+)?(?:tell me|what is(?: the)?|what's(?: the)?|show me|check)\s+)?(?:the\s+)?(?:current\s+)?(?:temperature|weather)\s+(?:of|in|at|for)\s+([\p{L}\p{M} ,.'-]{2,75}?)(?:\s+(?:today|right now|now))?$/iu);
  return m?m[1].trim():null;
}
export async function getDemoWeather(city,fetcher=fetch){
  const geo=new URL('https://geocoding-api.open-meteo.com/v1/search');
  geo.search=new URLSearchParams({name:city,count:'1',language:'en',format:'json'}).toString();
  const geoRes=await fetcher(geo.toString(),{signal:AbortSignal.timeout(8000)});
  if(!geoRes.ok)throw new Error('Location lookup unavailable');
  const g=(await geoRes.json()).results?.[0];
  if(!g||!Number.isFinite(g.latitude)||!Number.isFinite(g.longitude))return {reply:'I could not find that city. Please add the country, for example “temperature in Jeddah, Saudi Arabia”.',sources:[]};
  const url=new URL('https://api.open-meteo.com/v1/forecast');
  url.search=new URLSearchParams({latitude:String(g.latitude),longitude:String(g.longitude),current:'temperature_2m,apparent_temperature',timezone:'auto'}).toString();
  const result=await fetcher(url.toString(),{signal:AbortSignal.timeout(8000)});
  if(!result.ok)throw new Error('Weather service unavailable');
  const data=await result.json(),c=data.current;
  if(!c||!Number.isFinite(c.temperature_2m)||typeof c.time!=='string')throw new Error('Weather data unavailable');
  const place=[g.name,g.country].filter(Boolean).join(', ');
  const feels=Number.isFinite(c.apparent_temperature)?' (feels like '+c.apparent_temperature+'°C)':'';
  return {reply:'Current temperature in '+place+': '+c.temperature_2m+'°C'+feels+'. Updated '+c.time.replace('T',' ')+' local time. Source: Open-Meteo (prototype weather data).',sources:[{title:'Open-Meteo weather data',url:'https://open-meteo.com/'}]};
}
