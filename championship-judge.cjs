'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const root=__dirname;
let used=0;
const same=(x,y)=>{const a=Buffer.from(x||''),b=Buffer.from(y||'');return a.length===b.length&&crypto.timingSafeEqual(a,b)};
const reply=(res,n,body,type='application/json; charset=utf-8')=>{res.writeHead(n,{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex, nofollow','Permissions-Policy':'microphone=(self)'});res.end(typeof body==='string'?body:JSON.stringify(body))};
async function read(req,max){let chunks=[],size=0;for await(const chunk of req){size+=chunk.length;if(size>max)throw Error('File or request too large');chunks.push(chunk)}return Buffer.concat(chunks)}
function settings(){return {ai:!!process.env.JUDGE_OPENAI_API_KEY,whatsapp:!!(process.env.JUDGE_TWILIO_SID&&process.env.JUDGE_TWILIO_TOKEN&&process.env.JUDGE_WHATSAPP_FROM&&process.env.JUDGE_WHATSAPP_TO&&process.env.JUDGE_WHATSAPP_TEMPLATE)}}
async function handle(req,res,route,fetcher=fetch){
 if(!route.startsWith('/championship'))return false;
 if(req.method==='GET'&&['/championship','/championship/','/championship/prototype.html'].includes(route)){reply(res,200,fs.readFileSync(path.join(root,route.endsWith('.html')?'championship-prototype.html':'championship-index.html'),'utf8'),'text/html; charset=utf-8');return true}
 if(req.method!=='POST'||!['/championship/status','/championship/ask','/championship/transcribe','/championship/whatsapp'].includes(route)){reply(res,404,{error:'Not found'});return true}
 if(req.headers['sec-fetch-site']==='cross-site'){reply(res,403,{error:'Cross-site request denied'});return true}
 const code=process.env.JUDGE_ACCESS_CODE;
 if(!code||code.length<16||!same(req.headers['x-judge-code'],code)){reply(res,401,{error:'A valid judge access code must be configured and entered.'});return true}
 const s=settings();if(route.endsWith('/status')){reply(res,200,s);return true}
 const limit=Math.min(100,Math.max(1,Number(process.env.JUDGE_REQUEST_LIMIT)||30));if(used>=limit){reply(res,429,{error:'Demo request budget reached. Contact the founder.'});return true} used++;
 try{
  if(route.endsWith('/ask')){
   if(!s.ai){reply(res,503,{error:'OpenAI project API key not configured.'});return true}
   const input=JSON.parse((await read(req,24000)).toString());if(typeof input.message!=='string'||!input.message.trim()||input.message.length>1500)throw Error('Enter a question (1–1500 characters).');
   const {buildPayload,extractAnswer}=await import('./championship-assistant.mjs');const payload=buildPayload({...input,language:input.language==='ar-SA'?'ar-SA':'en-US'},process.env.JUDGE_OPENAI_MODEL||'gpt-4.1-mini');payload.max_output_tokens=900;
   const upstream=await fetcher('https://api.openai.com/v1/responses',{method:'POST',headers:{Authorization:'Bearer '+process.env.JUDGE_OPENAI_API_KEY,'Content-Type':'application/json'},body:JSON.stringify(payload),signal:AbortSignal.timeout(45000)});
   if(!upstream.ok){reply(res,502,{error:'OpenAI provider returned HTTP '+upstream.status+'. Check project model/credits.'});return true}
   const out=extractAnswer(await upstream.json());if(!out.reply)throw Error('No response from provider.');reply(res,200,{...out,provider:'OpenAI'});
  }else if(route.endsWith('/transcribe')){
   if(!s.ai){reply(res,503,{error:'OpenAI project API key not configured.'});return true}
   const mime=String(req.headers['content-type']||'').split(';')[0];const ext={'audio/webm':'webm','audio/mp4':'m4a','audio/ogg':'ogg','audio/wav':'wav'}[mime];if(!ext)throw Error('Unsupported recording format.');
   const audio=await read(req,6*1024*1024);if(audio.length<100)throw Error('Record an audio sample first.');
   const form=new FormData();form.append('file',new Blob([audio],{type:mime}),'judge.'+ext);form.append('model',process.env.JUDGE_TRANSCRIBE_MODEL||'whisper-1');
   const upstream=await fetcher('https://api.openai.com/v1/audio/transcriptions',{method:'POST',headers:{Authorization:'Bearer '+process.env.JUDGE_OPENAI_API_KEY},body:form,signal:AbortSignal.timeout(45000)});
   if(!upstream.ok){reply(res,502,{error:'Transcription provider returned HTTP '+upstream.status});return true}
   const data=await upstream.json();reply(res,200,{text:String(data.text||''),provider:'OpenAI',stored:false});
  }else{
   if(!s.whatsapp){reply(res,503,{error:'Dedicated approved WhatsApp test sender, recipient and template not configured.'});return true}
   const input=JSON.parse((await read(req,2048)).toString());if(input.consent!==true||!/^DEMO-[A-Z0-9]{8}$/.test(input.reference||''))throw Error('Consent and a valid demo reference are required.');
   const sid=process.env.JUDGE_TWILIO_SID,token=process.env.JUDGE_TWILIO_TOKEN;
   const form=new URLSearchParams({From:process.env.JUDGE_WHATSAPP_FROM,To:process.env.JUDGE_WHATSAPP_TO,ContentSid:process.env.JUDGE_WHATSAPP_TEMPLATE,ContentVariables:JSON.stringify({'1':input.reference})});
   const upstream=await fetcher('https://api.twilio.com/2010-04-01/Accounts/'+encodeURIComponent(sid)+'/Messages.json',{method:'POST',headers:{Authorization:'Basic '+Buffer.from(sid+':'+token).toString('base64'),'Content-Type':'application/x-www-form-urlencoded'},body:form,signal:AbortSignal.timeout(20000)});
   if(!upstream.ok){reply(res,502,{error:'WhatsApp provider returned HTTP '+upstream.status});return true}
   const data=await upstream.json();reply(res,200,{reference:input.reference,status:data.status||'accepted',provider:'Twilio',note:'Delivery is not confirmed until the provider reports delivered.'});
  }
 }catch(e){reply(res,400,{error:'Unable to finish test: '+(e.message==='File or request too large'?e.message:'check the input or retry.')})}
 return true;
}
module.exports={handle};
