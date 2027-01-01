const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http');const {handle}=require('./championship-judge.cjs');
test('judge endpoints deny missing credentials, expose no production data and execute provider adapters with mocked responses',async()=>{
 const env={...process.env};Object.assign(process.env,{JUDGE_ACCESS_CODE:'test-only-long-secret',JUDGE_OPENAI_API_KEY:'mock-key',JUDGE_TWILIO_SID:'ACmock',JUDGE_TWILIO_TOKEN:'mock-token',JUDGE_WHATSAPP_FROM:'whatsapp:+15550000001',JUDGE_WHATSAPP_TO:'whatsapp:+15550000002',JUDGE_WHATSAPP_TEMPLATE:'HXmock',JUDGE_REQUEST_LIMIT:'20'});
 let sent=0;const provider=async(url,options)=>{if(url.endsWith('/responses')){assert.equal(options.headers.Authorization,'Bearer mock-key');return Response.json({output:[{type:'message',content:[{type:'output_text',text:'Mock provider answer'}]}]})}if(url.endsWith('/transcriptions')){assert.equal(options.body.get('model'),'whisper-1');return Response.json({text:'مرحبا'})}if(url.endsWith('/Messages.json')){sent++;assert.equal(options.body.get('To'),'whatsapp:+15550000002');return Response.json({status:'queued'})}throw Error('Unexpected URL')};
 const server=http.createServer(async(req,res)=>{if(!await handle(req,res,new URL(req.url,'http://localhost').pathname,provider)){res.writeHead(404);res.end()}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port;
 const post=(route,data,headers={})=>fetch(base+'/championship/'+route,{method:'POST',headers:{'Content-Type':'application/json','X-Judge-Code':'test-only-long-secret',...headers},body:typeof data==='string'||Buffer.isBuffer(data)?data:JSON.stringify(data)});
 try{
  assert.equal((await fetch(base+'/championship')).status,200);
  assert.equal((await fetch(base+'/championship/prototype.html')).status,200);
  assert.equal((await post('ask',{message:'test'},{'X-Judge-Code':'bad'})).status,401);
  assert.equal((await post('ask',{message:'test'},{'Sec-Fetch-Site':'cross-site'})).status,403);
  assert.deepEqual(await (await post('status',{})).json(),{ai:true,whatsapp:true});
  assert.equal((await (await post('ask',{message:'How are you?'})).json()).reply,'Mock provider answer');
  assert.equal((await (await post('transcribe',Buffer.alloc(200),{'Content-Type':'audio/webm'})).json()).text,'مرحبا');
  assert.equal((await post('whatsapp',{reference:'DEMO-ABCDEF12',consent:false})).status,400);
  assert.equal((await (await post('whatsapp',{reference:'DEMO-ABCDEF12',consent:true,to:'whatsapp:+19999999999'})).json()).status,'queued');
  assert.equal(sent,1);
 }finally{server.closeAllConnections();await new Promise(r=>server.close(r));Object.keys(process.env).filter(k=>!(k in env)).forEach(k=>delete process.env[k]);Object.assign(process.env,env)}
});
