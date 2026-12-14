import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { once } from 'node:events';
import { readSse } from '../src/services/sse';

const root = path.resolve(__dirname, '../../..');
const dir = fs.mkdtempSync(path.join(root, 'work/test-'));
process.env.DATA_DIR = dir;

test('SSE supports fragmented UTF-8, CRLF, multiline data, comments and EOF', async () => {
  const bytes = new TextEncoder().encode(': ping\r\ndata: {"text":\r\ndata: "你好"}\r\n\r\ndata: final');
  const body = new ReadableStream({ start(c) { for (const byte of bytes) c.enqueue(new Uint8Array([byte])); c.close(); } });
  const events: string[] = [];
  for await (const event of readSse(body)) events.push(event);
  assert.deepEqual(events, ['{"text":\n"你好"}', 'final']);
});

test('history is bounded, ordered and excludes partial/failed assistant responses', async () => {
  const { selectHistory, parseToolArguments, chatPolicySchema } = await import('../src/services/chatPolicy');
  const rows = [
    { role: 'user', content: 'earlier', meta: '' },
    { role: 'assistant', content: 'bad', meta: JSON.stringify({ status: 'failed' }) },
    { role: 'assistant', content: 'partial', meta: JSON.stringify({ status: 'running' }) },
    { role: 'user', content: 'latest', meta: '' },
  ];
  assert.deepEqual(selectHistory(rows, 20, 6).map(x => x.content), ['latest']);
  assert.deepEqual(selectHistory(rows, 20, 100).map(x => x.content), ['earlier', 'latest']);
  assert.throws(() => parseToolArguments('[]'));
  assert.throws(() => parseToolArguments('broken'));
  assert.deepEqual(parseToolArguments('{"a":1}'), { a: 1 });
  assert.equal(chatPolicySchema.safeParse({ maxToolRounds: 100 }).success, false);
});

test('isolated end-to-end: auth, model routing, persistence, RAG, errors, stop, settings', async () => {
  let mode = 'ok';
  let captured: any;
  let disconnected = false;
  let documentCalls = 0;
  const chromePath = process.env.CHROME_PATH || ['/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p => fs.existsSync(p));
  const model = http.createServer(async (req, res) => {
    let input = ''; for await (const chunk of req) input += chunk;
    captured = JSON.parse(input);
    if (mode === 'hang') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(': waiting\n\n');
      res.on('close', () => { disconnected = true; }); return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if ((mode === 'tool' || mode === 'bad-tool' || mode === 'tool-loop') && captured.tools?.length) {
      const call = { index: 0, id: 'call_test', type: 'function', function: { name: captured.tools[0].function.name, arguments: mode === 'bad-tool' ? 'invalid-json' : '{"value":"hello"}' } };
      res.end('data: '+JSON.stringify({ choices: [{ delta: { tool_calls: [call] }, finish_reason: 'tool_calls' }] })+'\n\ndata: [DONE]\n\n'); return;
    }
    if (mode.startsWith('doc-')) {
      documentCalls++;
      const head = '# 语文单元测试卷\n\n## 一、看拼音写词语（每空 2 分，共 16 分）\n\n1. chūn tiān\n';
      const rest = Array.from({ length: 7 }, (_, i) => `${i + 2}. 词语题目 ${i + 2}`).join('\n');
      const draft = documentCalls === 1 || mode === 'doc-short' ? head : rest;
      res.write('data: '+JSON.stringify({ choices: [{ delta: { content: draft } }] })+'\n\n');
      const reason = mode === 'doc-length' || (mode === 'doc-recover' && documentCalls === 1) ? 'length' : 'stop';
      res.end('data: '+JSON.stringify({ choices: [{ delta: {}, finish_reason: reason }] })+'\n\ndata: [DONE]\n\n'); return;
    }
    if (mode === 'error') { res.end('data: {"error":{"message":"mock quota exhausted"}}\n\n'); return; }
    if (mode === 'reasoning') res.write('data: '+JSON.stringify({ choices: [{ delta: { reasoning_content: '检查资料并比较方案' } }] })+'\n\n');
    res.write('data: '+JSON.stringify({ choices: [{ delta: { content: mode === 'partial' ? '半条回复' : '测试回答：你好' } }] })+'\r\n\r\n');
    if (mode !== 'partial') res.write('data: '+JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 } })+'\r\n\r\ndata: [DONE]\r\n\r\n');
    res.end();
  });
  model.listen(0, '127.0.0.1'); await once(model, 'listening');
  const modelPort = (model.address() as any).port;
  const server = spawn(process.execPath, ['services/api/dist/index.js'], {
    cwd: root, env: { ...process.env, DATA_DIR: dir, PORT: '3198', ...(chromePath ? { CHROME_PATH: chromePath } : {}) }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = ''; server.stdout.on('data', b => output += b); server.stderr.on('data', b => output += b);
  const base = 'http://127.0.0.1:3198/api';
  let cookie = '';
  async function request(url: string, method = 'GET', body?: any) {
    return fetch(base + url, { method, headers: { 'Content-Type': 'application/json', Cookie: cookie }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  }
  async function json(url: string, method = 'GET', body?: any) {
    const r = await request(url, method, body); const data = await r.json(); assert.ok(r.ok, JSON.stringify(data)); return data as any;
  }
  async function stream(body: any) {
    const r = await request('/chat/stream', 'POST', body); assert.equal(r.status, 200);
    const events: any[] = []; for await (const event of readSse(r.body!)) events.push(JSON.parse(event)); return events;
  }
  try {
    for (let i = 0; i < 100; i++) { try { if ((await fetch(base+'/health')).ok) break; } catch {} await new Promise(r => setTimeout(r, 50)); }
    assert.equal((await request('/conversations')).status, 401);
    const attempts = await Promise.all([1, 2].map(() => request('/auth/setup', 'POST', { username: 'review', password: 'review-test-2026' })));
    assert.deepEqual(attempts.map(r => r.status).sort(), [200, 400]);
    const setup = attempts.find(r => r.status === 200)!;
    cookie = setup.headers.get('set-cookie')!.split(';')[0];
    const p = await json('/settings/providers', 'POST', { name: 'Mock', baseUrl: `http://127.0.0.1:${modelPort}/v1`, apiKey: 'test-only', chatModel: 'mock-chat', contextMessages: 6, systemPrompt: 'SELECTED_PROVIDER_PROMPT' });
    // Default has no key: selected configured provider must still work.
    const policy = { historyChars: 8000, maxToolRounds: 1, runTimeoutSeconds: 30, deepPlanning: false, toolsEnabled: true };
    assert.deepEqual(await json('/settings/chat-policy', 'PUT', policy), policy);
    assert.equal((await request('/settings/chat-policy', 'PUT', { ...policy, maxToolRounds: 999 })).status, 400);
    const form = new FormData(); form.append('file', new Blob(['附件内容测试']), 'note.txt');
    const attachment = await fetch(base+'/chat/attachments', { method: 'POST', headers: {Cookie:cookie}, body: form });
    assert.equal(attachment.status, 201); assert.equal((await attachment.json() as any).text, '附件内容测试');
    const bad = new FormData(); bad.append('file', new Blob(['binary']), 'program.exe');
    assert.equal((await fetch(base+'/chat/attachments', {method:'POST',headers:{Cookie:cookie},body:bad})).status,400);
    mode='reasoning';
    const reasoning = await stream({message:'推理测试', model:'mock-chat',thinking:true});
    assert.equal(reasoning.find(e=>e.type==='reasoning')?.content,'检查资料并比较方案');
    const reasoningSaved=await json('/conversations/'+reasoning.find(e=>e.type==='meta').conversationId);
    assert.equal(reasoningSaved.messages.at(-1).meta.reasoning,'检查资料并比较方案');
    mode='ok';
    const withFile=await stream({message:'分析这个文件',model:'mock-chat',attachments:[{name:'同步.txt',text:'ATTACHED_SHARED_CONTENT'}]});
    const fileConversation=withFile.find(e=>e.type==='meta').conversationId;
    assert.ok(captured.messages.some((m:any)=>m.content.includes('ATTACHED_SHARED_CONTENT')));
    const persistedFile=await json('/conversations/'+fileConversation);assert.equal(persistedFile.messages[0].meta.attachments[0].name,'同步.txt');
    await stream({message:'继续解释附件',conversationId:fileConversation,model:'mock-chat'});
    assert.ok(captured.messages.some((m:any)=>m.content.includes('ATTACHED_SHARED_CONTENT')));
    const first = await stream({ message: '我的项目叫星河', model: 'mock-chat', useKnowledge: false });
    const meta = first.find(e => e.type === 'meta'); assert.ok(meta);
    assert.equal(first.at(-1).status, 'done');
    assert.ok(captured.messages[0].content.includes('SELECTED_PROVIDER_PROMPT'));
    await stream({ conversationId: meta.conversationId, message: '它叫什么？', model: 'mock-chat', useKnowledge: false });
    assert.ok(captured.messages.some((m: any) => m.content === '我的项目叫星河'));
    const saved = await json('/conversations/'+meta.conversationId);
    assert.equal(saved.messages.length, 4); assert.equal(saved.messages.at(-1).meta.model, 'mock-chat');
    assert.ok((await (await request('/conversations/'+meta.conversationId+'/export')).text()).includes('星河'));
    const skill = await json('/skills', 'POST', { type: 'mcp', name: 'Echo fixture', transport: 'stdio', command: process.execPath, argsText: path.join(root, 'services/api/test/fixtures/mcp.mjs'), enabled: true });
    const skillId = skill.skill?.id || skill.id;
    assert.ok(skillId, JSON.stringify(skill));
    mode = 'tool';
    const tools = await stream({ message: '调用回声工具', model: 'mock-chat', skillIds: [skillId] });
    assert.ok(tools.some(e => e.type === 'tool' && e.status === 'done' && e.output === 'TOOL_RESULT:hello'));
    assert.equal(tools.at(-1).status, 'done');
    assert.equal(captured.tools, undefined, 'final round must disable tools after budget');
    assert.ok(captured.messages.some((m: any) => m.role === 'tool' && m.content.includes('TOOL_RESULT:hello')));
    await json('/settings/chat-policy', 'PUT', { ...policy, toolsEnabled: false });
    const disabledTools = await stream({ message: '工具已关闭', model: 'mock-chat', skillIds: [skillId] });
    assert.equal(disabledTools.some(e => e.type === 'tool'), false);
    await json('/settings/chat-policy', 'PUT', policy);
    mode = 'bad-tool';
    const badTools = await stream({ message: '参数错误', model: 'mock-chat', skillIds: [skillId] });
    assert.ok(badTools.some(e => e.type === 'tool' && e.error && e.output.includes('本次未执行')));
    mode = 'error'; const failed = await stream({ message: '错误测试', model: 'mock-chat' });
    assert.equal(failed.at(-1).status, 'failed'); assert.ok(failed.some(e => e.type === 'error' && e.message.includes('quota')));
    mode = 'partial'; const partial = await stream({ message: '断流测试', model: 'mock-chat' });
    assert.equal(partial.at(-1).status, 'failed');
    const pdfSkill = await json('/skills', 'POST', { type: 'pdf', name: '标准试卷 PDF', enabled: true });
    const pdfSkillId = pdfSkill.skill?.id || pdfSkill.id;
    assert.ok(pdfSkillId);
    mode = 'partial';
    const brokenPdf = await stream({ message: '出一套试卷 PDF', model: 'mock-chat', skillIds: [pdfSkillId] });
    assert.equal(brokenPdf.at(-1).status, 'failed');
    assert.equal(brokenPdf.some(e => e.type === 'file'), false);
    for (const scenario of ['doc-length', 'doc-short']) {
      mode = scenario; documentCalls = 0;
      const unfinished = await stream({ message: '出一套试卷 PDF', model: 'mock-chat', skillIds: [pdfSkillId] });
      assert.equal(unfinished.at(-1).status, 'failed');
      assert.equal(unfinished.some(e => e.type === 'file'), false);
      assert.equal(documentCalls, scenario === 'doc-short' ? 2 : 3, 'bounded automatic continuation');
      const record = await json('/conversations/' + unfinished.find(e => e.type === 'meta').conversationId);
      assert.equal(record.messages.at(-1).meta.documentStatus, 'not_exported');
      assert.ok(record.messages.at(-1).meta.error);
    }
    if (chromePath) {
      mode = 'doc-recover'; documentCalls = 0;
      const recovered = await stream({ message: '出一套试卷 PDF', model: 'mock-chat', skillIds: [pdfSkillId] });
      assert.equal(recovered.at(-1).status, 'done', JSON.stringify(recovered));
      assert.equal(documentCalls, 2);
      const file = recovered.find(e => e.type === 'file'); assert.ok(file);
      const download = await request('/exports/' + file.fileId);
      assert.equal(download.status, 200);
      const pdf = Buffer.from(await download.arrayBuffer()); assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
      fs.copyFileSync(path.join(dir, 'exports', file.fileId + '.pdf'), path.join(root, 'work/recovered-exam.pdf'));
      assert.ok(recovered.filter(e => e.type === 'delta').map(e => e.content).join('').includes('8. 词语题目 8'));
    }
    // Renderer failure is a failed document run, never a successful empty download.
    mode = 'ok';
    const noChrome = spawn(process.execPath, ['services/api/dist/index.js'], {
      cwd: root, env: { ...process.env, DATA_DIR: dir, PORT: '3196', CHROME_PATH: path.join(dir, 'missing-chromium') }, stdio: 'ignore',
    });
    try {
      for (let i = 0; i < 100; i++) { try { if ((await fetch('http://127.0.0.1:3196/api/health')).ok) break; } catch {} await new Promise(r => setTimeout(r, 50)); }
      const response = await fetch('http://127.0.0.1:3196/api/chat/stream', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ message: '导出 PDF 通知', model: 'mock-chat', skillIds: [pdfSkillId] }) });
      const failedExport: any[] = []; for await (const event of readSse(response.body!)) failedExport.push(JSON.parse(event));
      assert.equal(failedExport.at(-1).status, 'failed');
      assert.equal(failedExport.some(e => e.type === 'file'), false);
      assert.ok(failedExport.some(e => e.type === 'error' && e.message.includes('PDF 排版失败')));
    } finally { noChrome.kill('SIGTERM'); await once(noChrome, 'exit'); }
    const kb = await json('/knowledge-bases', 'POST', { name: 'Review knowledge' });
    const doc = await json(`/knowledge-bases/${kb.id}/documents`, 'POST', { title: '星河', content: '星河项目采用蓝色主题，验收日期是十一月二十日。' });
    for (let i = 0; i < 60; i++) { const docs = await json(`/knowledge-bases/${kb.id}/documents`); if (docs.items.some((d: any) => d.id === doc.id && d.status === 'ready')) break; await new Promise(r => setTimeout(r, 100)); }
    const preview = await json('/chat/preview-context', 'POST', { kbIds: [kb.id], query: '星河' });
    assert.ok(preview.context.includes('星河'));
    mode = 'hang';
    const response = await request('/chat/stream', 'POST', { message: '停止测试', model: 'mock-chat' });
    const iterator = readSse(response.body!); const start = JSON.parse((await iterator.next()).value!);
    await new Promise(r => setTimeout(r, 150));
    assert.equal((await request('/messages/'+start.assistantId, 'DELETE')).status, 409);
    await json('/chat/stop', 'POST', { messageId: start.assistantId });
    const tail: any[] = []; for await (const event of iterator) tail.push(JSON.parse(event));
    assert.equal(tail.at(-1).status, 'stopped');
    await new Promise(r => setTimeout(r, 100)); assert.equal(disconnected, true);
    assert.equal((await json('/conversations/'+start.conversationId)).messages.at(-1).meta.status, 'stopped');
    assert.equal((await json('/settings/readiness')).chatReady, true);
    mode = 'ok';
    assert.ok((await json(`/settings/providers/${p.provider.id}/test`, 'POST')).message.includes('连接成功'));
    const adminCookie = cookie;
    const { db } = await import('../src/db');
    const hash = (db.prepare('SELECT password_hash FROM users LIMIT 1').get() as any).password_hash;
    db.prepare('INSERT INTO users (id, username, password_hash, is_admin) VALUES (?, ?, ?, 0)').run('member-test', 'member', hash);
    cookie = '';
    const login = await request('/auth/login', 'POST', { username: 'member', password: 'review-test-2026' });
    cookie = login.headers.get('set-cookie')!.split(';')[0];
    assert.equal((await request('/settings/general', 'PUT', { siteName: 'forbidden' })).status, 403);
    assert.equal((await request('/settings/chat-policy', 'PUT', policy)).status, 403);
    cookie = adminCookie;
    assert.ok(p.provider.id);
  } finally { server.kill('SIGTERM'); model.closeAllConnections(); model.close(); await once(server, 'exit'); fs.writeFileSync(path.join(dir, 'server.log'), output); }
});

test('browser stream surfaces truncated responses and callback failures', async () => {
  const { streamChat } = await import('../../../web/src/api');
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response('data: {"type":"delta","content":"你好"}\r\n\r\n', { headers: { 'Content-Type': 'text/event-stream' } });
    await assert.rejects(streamChat({ message: 'test', kbIds: [], useKnowledge: false }, () => {}, new AbortController().signal), /连接已断开/);
    globalThis.fetch = async () => new Response('data: {"type":"done","status":"done"}\n\n');
    await assert.rejects(streamChat({ message: 'test', kbIds: [], useKnowledge: false }, () => { throw new Error('handler failed'); }, new AbortController().signal), /handler failed/);
    let done = false;
    await streamChat({ message: 'test', kbIds: [], useKnowledge: false }, e => { done = e.type === 'done'; }, new AbortController().signal);
    assert.equal(done, true);
  } finally { globalThis.fetch = originalFetch; }
});
