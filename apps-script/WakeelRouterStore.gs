// Called only inside existing secret-authenticated doPost and its script lock.
// Single append-only event row contains both resulting state and SID.
// Does NOT update Appointments, payments, inventory, or real bookings.
const WR_EVENTS=['Inbound SID','Owner key','Received UTC','Outcome','State JSON','Reply JSON'];
const WR_DIRECTORY=['Business ID','Service','Name','Booking URL','Verified','Active','Priority','Indicative price SAR','City'];
function wrTab_(name,headers){
 const ss=SpreadsheetApp.getActive();let sh=ss.getSheetByName(name);
 if(!sh)sh=ss.insertSheet(name);
 if(!sh.getLastRow()){sh.getRange(1,1,1,headers.length).setValues([headers]).setFontWeight('bold');sh.setFrozenRows(1);}
 else if(JSON.stringify(sh.getRange(1,1,1,headers.length).getDisplayValues()[0])!==JSON.stringify(headers))throw Error('Wakeel pilot headers mismatch: '+name);
 return sh;
}
function wrRows_(sh,n){return sh.getLastRow()>1?sh.getRange(2,1,sh.getLastRow()-1,n).getDisplayValues():[];}
function wrDirectory_(){
 const rows=wrRows_(wrTab_('Wakeel Business Directory',WR_DIRECTORY),WR_DIRECTORY.length);
 return rows.filter(r=>r[0]&&rows.filter(x=>x[0]===r[0]).length===1).map(r=>({id:r[0],service:r[1],name:r[2],url:r[3],verified:/^true$/i.test(r[4]),active:/^true$/i.test(r[5]),priority:Number(r[6])||0,price:r[7]===''?null:Number(r[7]),city:r[8]}));
}
function wrInbound_(req){
 const phone=String(req.phone||''),sid=String(req.sid||''),newId=String(req.newId||'');
 if(!/^\+966[0-9]{9}$/.test(phone)||!/^(SM|MM)[a-f\d]{32}$/i.test(sid)||!/^W-[A-F0-9]{12}$/.test(newId))throw Error('Invalid Wakeel pilot metadata');
 const owner='tel:'+phone;
 const sh=wrTab_('Wakeel Request Events',WR_EVENTS);
 const rows=wrRows_(sh,WR_EVENTS.length);
 if(rows.length>=10000)throw Error('Pilot event limit reached; archive and reconcile before extending');
 const dup=rows.find(r=>r[0]===sid);
 if(dup){if(dup[1]!==owner)throw Error('Inbound SID ownership mismatch');return {ok:true,code:'duplicate',reply:''};}
 const prev=rows.filter(r=>r[1]===owner).pop();
 const state=prev?JSON.parse(prev[4]):WakeelRouter.newState();
 const now=Date.now();
 // Stage 1's registry already checks exact ownership and non-overlapping membership.
 const groups=typeof authorizedGroups_==='function'?authorizedGroups_(phone):[];
 const result=WakeelRouter.run({state,raw:String(req.raw||''),now,newId,groups,directory:wrDirectory_()});
 const json=JSON.stringify(result.state), reply=String(result.reply||'');
 if(json.length>42000||reply.length>1500)throw Error('Pilot event too large; please split request');
 // A single rectangular write avoids a separate SID/state commit; all rows under lock.
 sh.getRange(sh.getLastRow()+1,1,1,WR_EVENTS.length).setNumberFormat('@').setValues([[sid,owner,new Date(now).toISOString(),result.code,json,JSON.stringify(reply)]]);
 SpreadsheetApp.flush();
 return {ok:true,code:result.code,reply};
}
function wrReview_(){
 const sh=wrTab_('Wakeel Request Events',WR_EVENTS),rows=wrRows_(sh,WR_EVENTS.length),latest={};
 rows.forEach(r=>{latest[r[1]]=r;});
 let requests=[];
 Object.keys(latest).forEach(owner=>{JSON.parse(latest[owner][4]).requests.filter(r=>r.phase==='staff_review').forEach(r=>requests.push({owner, ...r}));});
 requests.sort((a,b)=>b.updatedAt-a.updatedAt);
 return {ok:true,requests:requests.slice(0,100),total:requests.length};
}
