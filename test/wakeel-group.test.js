const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const E=require('../lib/group-change');
const now=Date.parse('2026-12-19T08:00:00Z'),id='GC-12345678';
const g={id:'UMRAH01',members:['B001','B002','B003'],hotel:true,transport:true,rows:['B001','B002','B003'].map((id,i)=>({id,date:'2027-01-15',time:'0'+(7+i)+':00',status:'Booked'}))};
const call=(raw,draft=null,groups=[g],at=now)=>E.step({raw,draft,groups,now:at,newId:id});
function stage(words,groups=[g]){let draft=null,r;for(const raw of words){r=call(raw,draft,groups);draft=r.next||draft;}return {draft,r};}
test('ambiguous request must clarify, not mutate bookings',()=>{let a=call('move it two days');assert.equal(a.next.phase,'scope');let b=call('ALL',a.next);assert.equal(b.next.phase,'shift');assert.equal(call('two days',b.next).next,null);});
test('entire group, explicit service decision, exact confirmation',()=>{const {draft}=stage(['move it two days','ALL','2 DAYS LATER','LINKED']);assert.equal(draft.phase,'confirm');assert.equal(draft.plan.length,3);assert.equal(draft.plan[2].newDate,'2027-01-17');assert.match(call('yes',draft).reply,/CONFIRM GC-12345678/);assert.equal(call('yes',draft).next,null);const r=call('CONFIRM '+id,draft);assert.equal(r.next.phase,'staff_review');assert.match(r.reply,/unchanged/);assert.equal(g.rows[0].date,'2027-01-15');});
test('one guest, Arabic, keep linked services unchanged',()=>{const {draft,r}=stage(['تغيير حجز المجموعة','واحد B002','تأجيل يومين','إبقاء']);assert.equal(draft.phase,'confirm');assert.equal(draft.plan.length,1);assert.equal(draft.plan[0].id,'B002');assert.match(r.reply,/B001, B003/);assert.equal(call('تأكيد '+id,draft).next.phase,'staff_review');});
test('no authorization, no booking references revealed',()=>{const r=call('change group booking',null,[]);assert.equal(r.next,null);assert.doesNotMatch(r.reply,/B001|B002|B003/);});
test('multiple groups require exact selection',()=>{const other={...g,id:'UMRAH02'};assert.equal(call('move group booking',null,[g,other]).next,null);assert.equal(call('GROUP UMRAH02',null,[g,other]).next.groupId,'UMRAH02');});
test('stale proposed booking dates fail confirmation',()=>{const {draft}=stage(['move it two days','ALL','2 DAYS LATER','KEEP']);const changed={...g,rows:g.rows.map((r,i)=>i? r:{...r,date:'2027-01-16'})};assert.equal(call('CONFIRM '+id,draft,[changed]).next.phase,'stale');});
test('membership changes prevent confirmation',()=>{const {draft}=stage(['move group','ALL','2 DAYS LATER','KEEP']);const changed={...g,members:g.members.slice(0,2)};assert.equal(call('CONFIRM '+id,draft,[changed]).next,null);});
test('expired, wrong token, and replay confirmation do not create requests',()=>{const {draft}=stage(['move group','ALL','2 DAYS LATER','KEEP']);assert.equal(call('CONFIRM GC-87654321',draft).next,null);assert.equal(call('CONFIRM '+id,draft,[g],now+E.TTL+1).next,null);const pending=call('CONFIRM '+id,draft).next;assert.equal(call('CONFIRM '+id,pending).next,null);});
test('past date, negation, shift limit rejected',()=>{assert.equal(E.parseShift('31 days later'),null);assert.equal(E.parseShift("don't move 2 days later"),null);assert.equal(E.plan(g,g.members,-30,now),null);});
test('withdrawal is request only',()=>{const {draft}=stage(['move group','ALL']);assert.equal(call('WITHDRAW '+id,draft).next.phase,'withdrawn');});
test('Apps Script durable queue, duplicate SID, ordinary-user fallback, no mutation',()=>{
 const tabs={};class Tab{constructor(){this.rows=[]}getLastRow(){return this.rows.length}getMaxRows(){return 100}setFrozenRows(){}getRange(row,col,rc,cc){const t=this;return {getDisplayValues(){return Array.from({length:rc},(_,a)=>Array.from({length:cc},(_,b)=>String(t.rows[row+a-1]?.[col+b-1]??'')))},setValues(v){v.forEach((r,i)=>{let a=t.rows[row+i-1]||(t.rows[row+i-1]=[]);r.forEach((x,j)=>a[col+j-1]=x)});return this},setFontWeight(){return this},setNumberFormat(){return this}}}}
 const phone='+966500000001', ss={getSheetByName:n=>tabs[n]||null,insertSheet:n=>(tabs[n]=new Tab())};
 const future=new Date(Date.now()+30*86400000).toISOString().slice(0,10);
 const original=g.rows.map(r=>({...r,date:future}));
 const ctx=vm.createContext({SpreadsheetApp:{getActive:()=>ss,flush(){}},read_:()=>original,console});
 for(const f of ['GroupEngine.gs','GroupWorkflow.gs'])vm.runInContext(fs.readFileSync(path.join(__dirname,'../apps-script',f),'utf8'),ctx);
 const invoke=(name,args)=>{ctx.input=args;return JSON.parse(JSON.stringify(vm.runInContext(name+'(input)',ctx)))};
 invoke('groupRequests_',null);
 ctx.phone=phone;vm.runInContext("groupTab_('Group Registry',GROUP_REG_HEADERS)",ctx);
 tabs['Group Registry'].rows.push(['UMRAH01',phone,'B001,B002,B003','TRUE','TRUE','TRUE','TRUE']);
 const msg=(raw,n,p=phone)=>invoke('groupInbound_',{phone:p,raw,locale:'en',newId:id,sid:'SM'+String(n).padStart(32,'0')});
 assert.equal(msg('reschedule',99,'+966500000002').handled,false);
 assert.match(msg('move group',1).reply,/Which booking/);
 assert.equal(msg('move group',1).reply,'');
 assert.match(msg('ALL',2).reply,/How should/);
 assert.match(msg('2 DAYS LATER',3).reply,/Linked services/);
 assert.match(msg('LINKED',4).reply,/CONFIRM/);
 assert.match(msg('yes',5).reply,/CONFIRM/);
 assert.equal(invoke('groupRequests_',null).total,0);
 assert.match(msg('CONFIRM '+id,6).reply,/sent for staff review/);
 assert.equal(msg('CONFIRM '+id,6).reply,'');
 assert.match(msg('CONFIRM '+id,7).reply,/already/);
 const q=invoke('groupRequests_',null);assert.equal(q.total,1);assert.equal(q.requests[0].plan.length,3);
 assert.equal(original[0].date,future);assert.equal(tabs['Group Change Requests'].rows.length,2);
});

test('15 guests can be managed by a single organizer and one group confirmation',()=>{
 const members=Array.from({length:15},(_,i)=>'B'+String(i+1).padStart(3,'0'));
 const large={...g,members,rows:members.map(id=>({id,date:'2027-01-15',time:'08:00',status:'Booked'}))};
 const {draft}=stage(['move group','ALL','2 DAYS LATER','LINKED'],[large]);
 assert.equal(draft.plan.length,15);
 const result=call('CONFIRM '+id,draft,[large]);
 assert.equal(result.next.phase,'staff_review');
 assert.equal(result.next.plan.length,15);
 assert.ok(large.rows.every(r=>r.date==='2027-01-15'));
});
