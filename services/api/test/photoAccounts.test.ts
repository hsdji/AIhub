import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import crypto from 'node:crypto';
import Database from 'better-sqlite3';
import { readSse } from '../src/services/sse';
import { validateImage } from '../src/services/images';
const root = path.resolve(__dirname, '../../..');
const work = path.join(root, 'work/2026-11-17'); fs.mkdirSync(work, { recursive: true });
const dir = fs.mkdtempSync(path.join(work, 'accounts-test-'));
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6n1cAAAAASUVORK5CYII=', 'base64');

test('photo validation detects signatures and rejects disguised text and oversized input', () => {
  assert.equal(validateImage(png).ext, 'png');
  assert.throws(() => validateImage(Buffer.from('not an image')), /格式无法识别/);
  assert.throws(() => validateImage(Buffer.alloc(12 * 1024 * 1024 + 1)), /12MB/);
});

test('registration, native auth, photo OCR and concurrent private knowledge indexing', async () => {
  // Deterministic OCR subprocess fixture: protocol, errors and indexing are real; accuracy is not mocked as a real engine test.
  const bin = path.join(dir, 'bin'); fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'tesseract'), `#!${process.execPath}\nconst fs=require('fs'); const image=fs.readFileSync(process.argv[2]); if(image.includes('OCR_CANCEL')){fs.writeFileSync(${JSON.stringify(path.join(dir,'cancelled-ocr.pid'))},String(process.pid));setTimeout(()=>{process.stdout.write('late-result');process.exit(0)},10000);} else if(image.includes('OCR_FAIL')) { process.stderr.write('fixture OCR failure'); process.exit(1); } if(image.includes('OCR_EMPTY')) process.exit(0); if(!image.includes('OCR_CANCEL'))setTimeout(()=>process.stdout.write(image.includes('BETA')?'BETA_PHOTO 私有照片文字':'ALPHA_PHOTO 照片识别文字'),80);\n`, { mode: 0o755 });
  const upstream = http.createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (body.messages.some((m: any) => m.content === 'HANG')) { res.write(': waiting\n\n'); return; }
    res.end('data: '+JSON.stringify({ choices: [{ delta: { content: 'private answer' }, finish_reason: 'stop' }] })+'\n\ndata: [DONE]\n\n');
  });
  upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening');
  let api = spawn(process.execPath, ['services/api/dist/index.js'], { cwd: root, env: { ...process.env, DATA_DIR: dir, PORT: '3194', PATH: bin + path.delimiter + process.env.PATH, ALLOW_REGISTRATION: 'false' }, stdio: ['ignore','pipe','pipe'] });
  let logs = ''; api.stdout.on('data', b => logs += b); api.stderr.on('data', b => logs += b);
  const base = 'http://127.0.0.1:3194/api';
  type Actor = { cookie?: string; token?: string };
  const admin: Actor = {};
  async function req(actor: Actor, route: string, method = 'GET', body?: unknown) {
    return fetch(base + route, { method, headers: { ...(body instanceof FormData ? {} : { 'Content-Type': 'application/json' }), ...(actor.cookie ? { Cookie: actor.cookie } : {}), ...(actor.token ? { Authorization: 'Bearer ' + actor.token } : {}) }, ...(body === undefined ? {} : { body: body instanceof FormData ? body : JSON.stringify(body) }) });
  }
  async function json(actor: Actor, route: string, method = 'GET', body?: unknown): Promise<any> {
    const response = await req(actor, route, method, body); const data = await response.json(); assert.ok(response.ok, `${response.status}: ${JSON.stringify(data)}`); return data;
  }
  async function upload(actor: Actor, route: string, bytes = png, name = 'photo.png') {
    const form = new FormData(); form.append('file', new Blob([bytes], { type: 'image/png' }), name);
    return req(actor, route, 'POST', form);
  }
  async function ready(actor: Actor, kb: string, id: string, status = 'ready') {
    for (let i=0;i<100;i++) { const data=await json(actor, `/knowledge-bases/${kb}/documents`); const doc=data.items.find((d:any)=>d.id===id); if(doc?.status===status) return doc; await new Promise(r=>setTimeout(r,40)); }
    assert.fail('document did not reach '+status);
  }
  try {
    for (let i=0;i<100;i++) { try { if((await fetch(base+'/health')).ok) break; }catch{} await new Promise(r=>setTimeout(r,40)); }
    const setup = await req({}, '/auth/setup', 'POST', { username: 'owner', password: 'owner-password' }); assert.equal(setup.status,200); admin.cookie=setup.headers.get('set-cookie')!.split(';')[0];
    const legacyKb = await json(admin, '/knowledge-bases', 'POST', { name:'Existing private knowledge' });
    const legacyConv = await json(admin, '/conversations', 'POST', { title:'Existing private conversation' });
    assert.equal((await req({},'/auth/register','POST',{ username:'alice',password:'alice-password' })).status,403);
    await json(admin,'/settings/accounts','PUT',{ registrationEnabled:true });
    assert.equal((await json({},'/auth/status')).registrationEnabled,true);
    assert.equal((await req({},'/auth/register','POST',{ username:'weak',password:'123456' })).status,400);
    const aliceResponse=await req({},'/auth/register','POST',{ username:'alice',password:'alice-password',isAdmin:true }); assert.equal(aliceResponse.status,201);
    const aliceUser=await aliceResponse.json() as any; assert.equal(aliceUser.user.isAdmin,false);
    const alice:Actor={cookie:aliceResponse.headers.get('set-cookie')!.split(';')[0]};
    const duplicate=await req({},'/auth/register','POST',{ username:'ALICE',password:'alice-password' }); assert.equal(duplicate.status,409);
    const bobResponse=await req({},'/auth/register','POST',{ username:'bob',password:'bob-password' }); assert.equal(bobResponse.status,201);
    const bob:Actor={cookie:bobResponse.headers.get('set-cookie')!.split(';')[0]};
    assert.deepEqual((await json(alice,'/knowledge-bases')).items,[]);
    assert.equal((await req(alice,`/conversations/${legacyConv.id}`)).status,404);
    assert.equal((await req(alice,`/knowledge-bases/${legacyKb.id}/embed-status`)).status,404);
    assert.equal((await req(alice,'/settings/providers')).status,403);
    assert.equal((await req(alice,'/settings/backup')).status,403);
    assert.equal((await req(alice,'/settings/accounts','PUT',{registrationEnabled:false})).status,403);
    assert.equal((await req(alice,'/skills')).status,403);
    const aKb=await json(alice,'/knowledge-bases','POST',{name:'Alice photos'});
    const bKb=await json(bob,'/knowledge-bases','POST',{name:'Bob photos'});
    const [aUpload,bUpload]=await Promise.all([upload(alice,`/knowledge-bases/${aKb.id}/documents`),upload(bob,`/knowledge-bases/${bKb.id}/documents`,Buffer.concat([png,Buffer.from('BETA')]))]);
    const aDoc=await aUpload.json() as any, bDoc=await bUpload.json() as any; assert.equal(aUpload.status,201); assert.equal(bUpload.status,201);
    await Promise.all([ready(alice,aKb.id,aDoc.id),ready(bob,bKb.id,bDoc.id)]);
    assert.ok((await json(alice,`/documents/${aDoc.id}/content`)).content.includes('ALPHA_PHOTO'));
    assert.ok((await json(bob,`/documents/${bDoc.id}/content`)).content.includes('BETA_PHOTO'));
    assert.equal((await req(bob,`/documents/${aDoc.id}/content`)).status,404);
    assert.equal((await req(bob,`/documents/${aDoc.id}`,'DELETE')).status,404);
    assert.equal((await req(bob,`/documents/${aDoc.id}/content`,'PATCH',{content:'stolen'})).status,404);
    await json(alice,`/documents/${aDoc.id}/content`,'PATCH',{content:'CORRECTED_ALPHA 已人工修正的文字'});
    await ready(alice,aKb.id,aDoc.id);
    assert.ok((await json(alice,`/documents/${aDoc.id}/content`)).content.includes('CORRECTED_ALPHA'));
    await json(alice,`/documents/${aDoc.id}/reindex`,'POST',{}); await ready(alice,aKb.id,aDoc.id);
    assert.ok((await json(alice,`/documents/${aDoc.id}/content`)).content.includes('CORRECTED_ALPHA'),'reindex must not discard manual corrections');
    const search=await json(alice,'/knowledge/search','POST',{kbIds:[aKb.id],query:'CORRECTED_ALPHA'}); assert.ok(search.items.some((r:any)=>r.content.includes('CORRECTED_ALPHA')));
    const foreignSearch=await json(bob,'/knowledge/search','POST',{kbIds:[aKb.id],query:'CORRECTED_ALPHA'}); assert.equal(foreignSearch.items.length,0);
    const ocr=await (await upload(alice,'/ocr')).json() as any; assert.equal(ocr.status,'ready'); assert.ok(ocr.text.includes('ALPHA_PHOTO'));
    const ownPhoto = await req(alice,ocr.image.url.replace('/api',''));
    assert.equal(ownPhoto.status,200); assert.equal(ownPhoto.headers.get('cache-control'),'no-store');
    assert.equal((await req(bob,ocr.image.url.replace('/api',''))).status,404);
    const cancelPid=path.join(dir,'cancelled-ocr.pid');fs.rmSync(cancelPid,{force:true});
    const controller=new AbortController();const cancelForm=new FormData();cancelForm.append('file',new Blob([Buffer.concat([png,Buffer.from('OCR_CANCEL')])]),'cancel.png');
    const cancelled=fetch(base+'/ocr',{method:'POST',headers:{Cookie:alice.cookie!},body:cancelForm,signal:controller.signal}).catch(e=>e);
    for(let i=0;i<60&&!fs.existsSync(cancelPid);i++)await new Promise(r=>setTimeout(r,25));
    assert.ok(fs.existsSync(cancelPid),'OCR cancellation child was not started');const pid=Number(fs.readFileSync(cancelPid,'utf8'));controller.abort();await cancelled;
    let alive=true;for(let i=0;i<60&&alive;i++){await new Promise(r=>setTimeout(r,25));try{process.kill(pid,0);}catch{alive=false;}}
    assert.equal(alive,false,'cancelled OCR subprocess kept running');
    const empty=await (await upload(alice,'/ocr',Buffer.concat([png,Buffer.from('OCR_EMPTY')]))).json() as any; assert.equal(empty.status,'empty'); assert.ok(empty.warning);
    const failed=await (await upload(alice,'/ocr',Buffer.concat([png,Buffer.from('OCR_FAIL')]))).json() as any; assert.equal(failed.status,'failed'); assert.ok(failed.warning.includes('failure'));
    assert.equal((await upload(alice,'/ocr',Buffer.from('fake png'))).status,400);
    const broken=await (await upload(alice,`/knowledge-bases/${aKb.id}/documents`,Buffer.concat([png,Buffer.from('OCR_FAIL')]))).json() as any;
    await ready(alice,aKb.id,broken.id,'failed');
    await json(alice,`/documents/${broken.id}/content`,'PATCH',{content:'MANUAL_RECOVERY 照片手动恢复'}); await ready(alice,aKb.id,broken.id);
    const stats=await json(alice,'/stats/overview'); assert.equal(stats.counts.knowledge_bases,1); assert.equal((await json(admin,'/knowledge-bases')).items.length,1);
    fs.mkdirSync(path.join(dir,'exports'),{recursive:true}); fs.writeFileSync(path.join(dir,'exports','private-file.pdf'),'%PDF-fixture');
    assert.equal((await req(admin,'/exports/private-file')).status,200); assert.equal((await req(alice,'/exports/private-file')).status,404);
    const g=await json(alice,'/chat/groups','POST',{name:'Private group'}); await json(alice,`/chat/groups/${g.group.id}`,'DELETE'); assert.equal((await json(admin,'/chat/groups')).items.length,0);
    // Shared provider configuration is usable, but member messages and run control stay private.
    await json(admin,'/settings/llm','PUT',{baseUrl:`http://127.0.0.1:${(upstream.address() as any).port}/v1`,apiKey:'fixture',chatModel:'fixture-model',embeddingModel:''});
    const streamResponse=await req(alice,'/chat/stream','POST',{message:'HANG',useKnowledge:false}); assert.equal(streamResponse.status,200);
    const iterator=readSse(streamResponse.body!); const meta=JSON.parse((await iterator.next()).value!);
    await new Promise(r=>setTimeout(r,100));
    assert.deepEqual((await json(bob,'/chat/stop','POST',{messageId:meta.assistantId})).stopped,[]);
    assert.ok((await json(alice,'/chat/stop','POST',{messageId:meta.assistantId})).stopped.includes(meta.assistantId));
    const events:any[]=[]; for await(const event of iterator) events.push(JSON.parse(event)); assert.equal(events.at(-1).status,'stopped');
    assert.equal((await req(bob,`/conversations/${meta.conversationId}`)).status,404);
    const token=await json({},'/auth/token','POST',{username:'alice',password:'alice-password'}); const native:Actor={token:token.accessToken};
    assert.equal((await json(native,'/auth/me')).user.username,'alice');
    const refreshed=await json(native,'/auth/refresh','POST',{}); assert.equal((await req(native,'/auth/me')).status,401); native.token=refreshed.accessToken;
    assert.equal((await json(native,'/knowledge-bases')).items.length,1);
    await json(native,'/auth/logout','POST',{}); assert.equal((await req(native,'/auth/me')).status,401);
    await json(admin,'/settings/accounts','PUT',{registrationEnabled:false}); assert.equal((await json({},'/auth/status')).registrationEnabled,false);
    assert.deepEqual((await json(alice,'/capabilities')).platforms,['web','android','ios']);
    assert.equal((await json(admin,`/conversations/${legacyConv.id}`)).conversation.title,'Existing private conversation');
    // Restart the server with an interrupted member indexing job. It must recover in that member DB.
    const memberDir = path.join(dir,'workspaces',crypto.createHash('sha256').update(aliceUser.user.id).digest('hex'));
    const memberDb = new Database(path.join(memberDir,'app.db'));
    assert.equal((memberDb.prepare("SELECT COUNT(*) AS n FROM providers WHERE api_key_enc IS NOT NULL AND api_key_enc != ''").get() as any).n,0);
    memberDb.prepare("UPDATE documents SET status='indexing' WHERE id=?").run(aDoc.id); memberDb.close();
    api.kill('SIGTERM'); await once(api,'exit');
    api = spawn(process.execPath, ['services/api/dist/index.js'], { cwd: root, env: { ...process.env, DATA_DIR: dir, PORT: '3194', PATH: bin + path.delimiter + process.env.PATH }, stdio: ['ignore','pipe','pipe'] });
    api.stdout.on('data',b=>logs+=b); api.stderr.on('data',b=>logs+=b);
    for(let i=0;i<100;i++) { try { if((await fetch(base+'/health')).ok)break; } catch{} await new Promise(r=>setTimeout(r,40)); }
    await ready(alice,aKb.id,aDoc.id);
    assert.ok((await json(alice,`/documents/${aDoc.id}/content`)).content.includes('CORRECTED_ALPHA'));
    assert.equal((await req(bob,`/documents/${aDoc.id}/content`)).status,404);
    assert.equal((await json(admin,'/knowledge-bases')).items[0].id,legacyKb.id);

  } finally {
    api.kill('SIGTERM'); upstream.closeAllConnections(); upstream.close(); await once(api,'exit'); fs.writeFileSync(path.join(dir,'server.log'),logs);
  }
});
