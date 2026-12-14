'use strict';
// Recording is restricted to explicitly allow-listed voice demo callers.
// The signed Twilio Gather callback must record affirmative DTMF consent first.
const sidOk=(sid,prefix)=>new RegExp('^'+prefix+'[a-f0-9]{32}$','i').test(sid||'');
function createVoiceTestRecording({env=process.env,save=()=>{},fetchImpl=globalThis.fetch,log=console.warn}={}){
  const account=env.TWILIO_ACCOUNT_SID||'', token=env.TWILIO_AUTH_TOKEN||'', pub=(env.PUBLIC_URL||'').replace(/\/+$/,'');
  const enabled=env.VOICE_TEST_RECORDING==='1'&&sidOk(account,'AC')&&Boolean(token)&&/^https:\/\/[^/]+$/.test(pub);
  const root='https://api.twilio.com/2010-04-01/Accounts/'+account+'/Calls/';
  async function post(path,params){
    const res=await fetchImpl(root+path,{method:'POST',headers:{Authorization:'Basic '+Buffer.from(account+':'+token).toString('base64'),'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(params),signal:AbortSignal.timeout(4500)});
    if(!res.ok)throw Error('HTTP '+res.status);
    return res.json();
  }
  async function start(call){
    if(!enabled||!call?.voiceRecording?.consentAt||!sidOk(call.id,'CA')||call.voiceRecording.attempted)return false;
    call.voiceRecording.attempted=true;save();
    try{
      const rec=await post(call.id+'/Recordings.json',{RecordingChannels:'dual',RecordingTrack:'both',Trim:'do-not-trim',PlayBeep:'true',RecordingStatusCallback:pub+'/twilio/voice-ai-recording',RecordingStatusCallbackMethod:'POST',RecordingStatusCallbackEvent:'completed absent'});
      if(!sidOk(rec.sid,'RE'))throw Error('Invalid recording SID');
      call.voiceRecording.sid=rec.sid;call.voiceRecording.status='started';save();return true;
    }catch{call.voiceRecording.status='start_unknown';save();log('Voice demo recording could not be verified; continuing without relying on recording.');return false;}
  }
  async function stop(call){
    const rec=call?.voiceRecording;
    if(!rec?.attempted||!sidOk(call.id,'CA')||rec.status==='completed'||rec.status==='stopped')return true;
    // Stop before the existing human routing begins. A timeout may have
    // accepted the start request remotely; use the documented CURRENT alias.
    try{
      await post(call.id+'/Recordings/'+(sidOk(rec.sid,'RE')?rec.sid:'Twilio.CURRENT')+'.json',{Status:'stopped'});
      rec.status='stopped';save();return true;
    }catch{log('Voice demo recording stop could not be verified; ending test call instead of transferring.');return false;}
  }
  function acceptCallback(call,p){
    if(!call?.voiceRecording?.consentAt||!call.voiceRecording.attempted||p.CallSid!==call.id||p.AccountSid!==account||!sidOk(p.RecordingSid,'RE'))return false;
    if(call.voiceRecording.sid&&call.voiceRecording.sid!==p.RecordingSid)return false;
    if(p.RecordingStatus==='absent'){call.voiceRecording.status='absent';save();return true;}
    if(p.RecordingStatus!=='completed'||!Number.isFinite(Number(p.RecordingDuration))||Number(p.RecordingDuration)<=0)return false;
    // Build from authenticated IDs instead of trusting a callback URL.
    const url='https://api.twilio.com/2010-04-01/Accounts/'+account+'/Recordings/'+p.RecordingSid;
    call.voiceRecording.sid=p.RecordingSid;call.voiceRecording.status='completed';
    call.voiceRecording.seconds=Number(p.RecordingDuration);
    call.recording={sid:p.RecordingSid,url,seconds:Number(p.RecordingDuration),source:'voice-ai'};
    save();return true;
  }
  return {enabled,start,stop,acceptCallback};
}
module.exports={createVoiceTestRecording};
