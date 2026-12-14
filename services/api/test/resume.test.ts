import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {once} from 'node:events';

test('shared resume API: import, analyze, refine, adopt, improve, match, export, delete and account isolation',async()=>{
 const root=path.resolve(__dirname,'../../..');const dir=fs.mkdtempSync(path.join(root,'work/resume-test-'));
 let mode='analysis';let captured:any;let delayModel=false;
 const upstream=http.createServer(async(req,res)=>{
  let raw='';for await(const b of req)raw+=b;captured=JSON.parse(raw);
  const analysis={summary:'有项目经验',score:81,strengths:['项目'],weaknesses:['缺少指标'],marketInsights:['研发'],keywords:['Swift'],suggestions:[{id:'impact',category:'成果量化',title:'量化成果',detail:'补充数据',example:'提升20%'}]};
  const values:Record<string,any>={analysis,refine:{title:'突出成果',detail:'根据反馈补充数据',example:'性能提升20%'},match:{score:85,verdict:'匹配',matched:['Swift'],gaps:['量化成果'],keywords:['iOS'],advice:['完善项目']}};
  const content=mode==='improve'?'# 优化简历\n\n## 项目经历\n性能提升20%':JSON.stringify(values[mode]);
  if(delayModel)await new Promise(r=>setTimeout(r,300));
  res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content},finish_reason:'stop'}],usage:{prompt_tokens:10,completion_tokens:10}}));
 });upstream.listen(0,'127.0.0.1');await once(upstream,'listening');
 const server=spawn(process.execPath,['services/api/dist/index.js'],{cwd:root,env:{...process.env,DATA_DIR:dir,PORT:'3193'},stdio:['ignore','pipe','pipe']});
 let output='';server.stderr.on('data',b=>output+=b);server.stdout.on('data',b=>output+=b);
 const base='http://127.0.0.1:3193/api';let cookie='';
 async function request(route:string,method='GET',body?:any){return fetch(base+route,{method,headers:{Cookie:cookie,...(body instanceof FormData?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:body instanceof FormData?body:JSON.stringify(body)})});}
 async function json(route:string,method='GET',body?:any):Promise<any>{const r=await request(route,method,body);const v=await r.json();assert.ok(r.ok,`${r.status}: ${JSON.stringify(v)}`);return v;}
 try{
  for(let i=0;i<100;i++){try{if((await fetch(base+'/health')).ok)break;}catch{}await new Promise(r=>setTimeout(r,50));}
  assert.equal((await request('/resumes')).status,401);
  const setup=await request('/auth/setup','POST',{username:'resume-admin',password:'resume-test-password'});assert.ok(setup.ok,output);cookie=setup.headers.get('set-cookie')!.split(';')[0];
  const provider=await json('/settings/providers','POST',{name:'Resume fixture',baseUrl:`http://127.0.0.1:${(upstream.address() as any).port}/v1`,apiKey:'fixture',chatModel:'resume-test'});
  await json('/settings/providers/'+provider.provider.id+'/default','POST',{});
  const web=await json('/resumes','POST',{title:'网页创建的简历',content:'负责iOS客户端研发，拥有项目经历。'});const id=web.resume.id;
  assert.equal((await json('/resumes')).items[0].id,id);
  assert.equal((await json('/resumes/'+id)).resume.title,'网页创建的简历');
  await json('/resumes/'+id+'/analyze','POST',{market:'上海研发'});
  let detail=(await json('/resumes/'+id)).resume;assert.equal(detail.analysis.score,81);assert.equal(detail.market,'上海研发');
  const revision=detail.preferences.revision;
  const savedDraft=await json('/resumes/'+id+'/preferences','POST',{revision,suggestionIds:['impact'],targetRole:'iOS开发',market:'上海',jobTitle:'高级移动开发',jobDescription:'负责移动应用研发和性能优化工作'});
  assert.equal(savedDraft.resume.preferences.revision,revision+1);
  const otherClient=await json('/resumes/'+id);assert.equal(otherClient.resume.preferences.jobTitle,'高级移动开发');assert.deepEqual(otherClient.resume.preferences.suggestionIds,['impact']);
  assert.equal((await request('/resumes/'+id+'/preferences','POST',{revision,suggestionIds:[]})).status,409);
  assert.equal((await request('/resumes/'+id+'/preferences','POST',{revision:revision+1,suggestionIds:['gone']})).status,400);
  delayModel=true;
  const inFlight=request('/resumes/'+id+'/analyze','POST',{market:'并发分析'});
  await new Promise(r=>setTimeout(r,80));
  assert.equal((await request('/resumes/'+id+'/preferences','POST',{revision:savedDraft.resume.preferences.revision,market:'不可覆盖'})).status,409);
  assert.equal((await request('/resumes/'+id,'DELETE')).status,409);
  assert.equal((await request('/resumes/'+id+'/match','POST',{jobTitle:'并发岗位',jobDescription:'并发职位描述至少十个字符'})).status,409);
  assert.equal((await inFlight).status,200);delayModel=false;
  mode='refine';await json('/resumes/'+id+'/suggestions/impact/refine','POST',{feedback:'请突出成果'});
  detail=(await json('/resumes/'+id)).resume;assert.equal(detail.suggestionStates.impact.history.length,1);assert.equal(detail.suggestionStates.impact.current.detail,'根据反馈补充数据');
  mode='improve';await json('/resumes/'+id+'/improve','POST',{suggestionIds:['impact'],targetRole:'iOS开发'});
  assert.ok(captured.messages.some((m:any)=>m.content.includes('根据反馈补充数据')));
  detail=(await json('/resumes/'+id)).resume;assert.deepEqual(detail.adopted,['impact']);assert.match(detail.improvedText,/性能提升20%/);
  mode='match';await json('/resumes/'+id+'/match','POST',{jobTitle:'iOS开发',jobDescription:'负责移动应用开发和性能优化工作'});
  const matched=(await json('/resumes/'+id)).resume;assert.equal(matched.match.score,85);assert.equal(matched.match.jobTitle,'iOS开发');assert.equal(matched.preferences.jobDescription,'负责移动应用开发和性能优化工作');
  assert.match(await (await request('/resumes/'+id+'/export')).text(),/优化简历/);
  const form=new FormData();form.append('file',new Blob(['简历上传测试内容']),'resume.txt');const upload=await json('/resumes/upload','POST',form);assert.match(upload.resume.rawText,/简历上传测试内容/);
  assert.deepEqual((await json('/jobs?resumeId='+id)).items,[]);
  assert.equal((await request('/resumes/'+id+'/match','POST',{jobTitle:'岗位',jobDescription:'短'})).status,400);
  await json('/settings/accounts','PUT',{registrationEnabled:true});const registered=await request('/auth/register','POST',{username:'resume-member',password:'resume-member-password'});assert.ok(registered.ok);const adminCookie=cookie;cookie=registered.headers.get('set-cookie')!.split(';')[0];
  assert.deepEqual((await json('/resumes')).items,[]);assert.equal((await request('/resumes/'+id)).status,404);cookie=adminCookie;
  assert.equal((await request('/resumes/'+id+'/preferences','POST',{revision:0,targetRole:'他人'})).status,409);
  await json('/resumes/'+id,'DELETE');assert.equal((await request('/resumes/'+id)).status,404);
 }finally{server.kill('SIGTERM');upstream.closeAllConnections();await new Promise<void>(r=>upstream.close(()=>r()));}
});
