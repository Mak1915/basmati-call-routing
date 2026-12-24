// Called only from the existing secret-checked doPost, under its script lock.
const GROUP_REG_HEADERS = ['Group ID','Organizer phone','Booking references','Hotel linked','Transport linked','Organizer authorized','Active'];
const GROUP_REQ_HEADERS = ['Request ID','Organizer phone','Group ID','Phase','Updated at','Request JSON','Inbound SIDs'];
function groupTab_(name,headers) {
  const ss=SpreadsheetApp.getActive();
  let sh=ss.getSheetByName(name);
  if(!sh) sh=ss.insertSheet(name);
  if(sh.getLastRow()===0){
    sh.getRange(1,1,1,headers.length).setValues([headers]).setFontWeight('bold');
    sh.setFrozenRows(1);
    sh.getRange(2,1,sh.getMaxRows()-1,headers.length).setNumberFormat('@');
  } else if(JSON.stringify(sh.getRange(1,1,1,headers.length).getDisplayValues()[0])!==JSON.stringify(headers)){
    throw Error('Group workflow headers do not match: '+name);
  }
  return sh;
}
function groupData_(sh,n){
  return sh.getLastRow()>1?sh.getRange(2,1,sh.getLastRow()-1,n).getDisplayValues():[];
}
function groupBool_(v){return /^true$/i.test(v);}
function groupPhone_(v){return /^\+966[0-9]{9}$/.test(v);}
function groupId_(v){return /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/.test(v);}
function authorizedGroups_(phone){
  const sh=groupTab_('Group Registry',GROUP_REG_HEADERS);
  const records=groupData_(sh,GROUP_REG_HEADERS.length).filter(r=>groupBool_(r[5])&&groupBool_(r[6])&&groupPhone_(r[1])&&groupId_(r[0]));
  const rows=read_('Appointments');
  return records.filter(r=>r[1]===phone&&records.filter(x=>x[0]===r[0]).length===1).map(r=>{
    const members=r[2].split(',').map(x=>x.trim()).filter(Boolean);
    // Reject duplicate or overlapping active group membership rather than guessing.
    if(members.some(id=>!groupId_(id)||records.some(x=>x!==r&&x[2].split(',').map(v=>v.trim()).includes(id))))return null;
    return {id:r[0],members,hotel:groupBool_(r[3]),transport:groupBool_(r[4]),rows:rows.filter(x=>members.includes(x.id)).map(x=>({id:x.id,date:x.date,time:x.time,status:x.status}))};
  }).filter(Boolean);
}
function groupStored_(sh){
  return groupData_(sh,GROUP_REQ_HEADERS.length).map((r,i)=>({index:i+2,id:r[0],phone:r[1],groupId:r[2],phase:r[3],draft:JSON.parse(r[5]),sids:r[6].split(',').filter(Boolean)}));
}
function groupInbound_(req){
  const phone=String(req.phone||''),sid=String(req.sid||''),raw=String(req.raw||'').slice(0,1800);
  if(!groupPhone_(phone))return {ok:true,handled:false};
  if(!/^(SM|MM)[a-f0-9]{32}$/i.test(sid)||!/^GC-[A-Z0-9]{8,32}$/.test(req.newId||''))throw Error('Invalid group message metadata');
  const sh=groupTab_('Group Change Requests',GROUP_REQ_HEADERS);
  const stored=groupStored_(sh);
  if(stored.some(x=>x.sids.includes(sid)))return {ok:true,handled:true,reply:''};
  const groups=authorizedGroups_(phone);
  const own=stored.filter(x=>x.phone===phone);
  const active=own.filter(x=>['scope','shift','dependencies','confirm'].includes(x.phase)&&x.draft.expiresAt>Date.now());
  const pending=own.filter(x=>x.phase==='staff_review');
  if(active.length>1||pending.length>1)throw Error('Multiple group requests require staff reconciliation');
  const prior=active[0]||pending[0]||null;
  const explicit=/\b(?:group|whole party|all guests|everyone|all bookings)\b|مجموعة|المجموعه|كل الضيوف|جميع الحجوزات|كل الحجوزات|\bGC-/i.test(raw);
  if(!groups.length&&!prior&&!explicit)return {ok:true,handled:false};
  const result=WakeelGroup.step({raw,groups,draft:prior?prior.draft:null,newId:req.newId,now:Date.now(),locale:req.locale==='ar'?'ar':'en'});
  if(result.next){
    const d=result.next, same=prior&&prior.id===d.id;
    if(!/^GC-[A-Z0-9]{8,32}$/.test(d.id)||(!same&&stored.some(x=>x.id===d.id)))throw Error('Duplicate request reference');
    const arr=(same?prior.sids:[]).concat(sid);
    if(arr.length>40)throw Error('Request history limit');
    const cells=[d.id,phone,d.groupId,d.phase,new Date().toISOString(),JSON.stringify(d),arr.join(',')];
    sh.getRange(same?prior.index:sh.getLastRow()+1,1,1,cells.length).setNumberFormat('@').setValues([cells]);
    SpreadsheetApp.flush();
  }
  return {ok:true,handled:!!result.handled,reply:result.reply||''};
}
function groupRequests_(){
  const sh=groupTab_('Group Change Requests',GROUP_REQ_HEADERS);
  const rows=groupStored_(sh).filter(x=>x.phase==='staff_review');
  return {ok:true,requests:rows.slice(-100).reverse().map(x=>({id:x.id,groupId:x.groupId,phone:x.phone,plan:x.draft.plan,dependencies:x.draft.dependencies,createdAt:x.draft.createdAt,phase:x.phase})),total:rows.length};
}
