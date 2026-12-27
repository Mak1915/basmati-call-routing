'use strict';
const {test}=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
function setup(){
 const sheets={};class Sheet{
  constructor(){this.rows=[]}getLastRow(){return this.rows.length}
  setFrozenRows(){}getRange(row,col,n,m){const self=this;return {setValues(v){for(let i=0;i<n;i++){self.rows[row-1+i]??=[];for(let j=0;j<m;j++)self.rows[row-1+i][col-1+j]=v[i][j];}return this},setFontWeight(){return this},setNumberFormat(){return this},getDisplayValues(){return Array.from({length:n},(_,i)=>Array.from({length:m},(_,j)=>String(self.rows[row-1+i]?.[col-1+j]??'')))}}}
 };
 const ctx=vm.createContext({SpreadsheetApp:{getActive:()=>({getSheetByName:n=>sheets[n],insertSheet:n=>sheets[n]=new Sheet()}),flush(){}},Date,console});
 const root=path.join(__dirname,'..','apps-script');
 for(const f of ['WakeelRouter.gs','WakeelRouterStore.gs'])vm.runInContext(fs.readFileSync(path.join(root,f),'utf8'),ctx);
 return {sheets,call:(req)=>{ctx.req=req;return JSON.parse(JSON.stringify(vm.runInContext('wrInbound_(req)',ctx)))},review:()=>JSON.parse(JSON.stringify(vm.runInContext('wrReview_()',ctx)))};
}
const sid=n=>'SM'+String(n).padStart(32,'0');
const p='+966500000001', other='+966500000002';
const date=new Date(Date.now()+30*86400000).toISOString().slice(0,10);
test('persist and isolate contexts, replay no duplicate, review correct owner',()=>{
 const x=setup();const send=(n,raw,phone=p)=>x.call({phone,sid:sid(n),raw,newId:'W-'+String(n).padStart(12,'0')});
 a.equal(send(1,'Book dental appointment '+date+' at 16:00').code,'proposal');
 a.equal(send(2,'Book flight tickets '+date+' for 15 passengers').code,'proposal');
 a.equal(send(1,'CONFIRM W-000000000002-1').code,'duplicate');
 a.equal(send(3,'CONFIRM W-000000000002-1',other).code,'invalid_token');
 a.equal(send(4,'CONFIRM W-000000000002-1').code,'staff_review');
 a.equal(send(5,'CONFIRM W-000000000002-1').code,'invalid_token');
 const r=x.review();a.equal(r.total,1);a.equal(r.requests[0].owner,'tel:'+p);a.equal(r.requests[0].service,'ticketing');
 a.equal(x.sheets['Wakeel Request Events'].rows.length,6);a.equal(x.sheets.Appointments,undefined);
});
test('foreign replay SID refused',()=>{const x=setup();let r={phone:p,sid:sid(1),newId:'W-000000000001',raw:'Find a hotel'};x.call(r);a.throws(()=>x.call({...r,phone:other}),/ownership/);});
test('invalid provider SID refuses before writing',()=>{const x=setup();a.throws(()=>x.call({phone:p,sid:'bad',newId:'W-000000000001',raw:'Find a hotel'}),/metadata/);a.equal(Object.keys(x.sheets).length,0);});
