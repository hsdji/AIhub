import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { once } from 'node:events';
import Database from 'better-sqlite3';
import { readSse } from '../src/services/sse';

const root = path.resolve(__dirname, '../../..');
const dir = fs.mkdtempSync(path.join(root, 'work/test-chatv2-'));
process.env.DATA_DIR = dir;

test('chat v2: child conversations, summary compression, boundary reset, auto compress', async () => {
  // 假上游：流式聊天返回固定回答；非流式（摘要压缩）返回固定摘要
  const captured: any[] = [];
  const upstream = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw || '{}');
    captured.push(body);
    if (body.stream === false) {
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          choices: [
            {
              message: { content: 'SUMMARY_OF_EARLIER_CHAT：豪豪正在练 20 以内加减法，家长希望每天练习 10 题。' },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 40, completion_tokens: 20, total_tokens: 60 },
        }),
      );
      return;
    }
    res.setHeader('Content-Type', 'text/event-stream');
    res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: '建议每天练 10 道，做完检查一遍。' } }] }) + '\n\n');
    res.write(
      'data: ' +
        JSON.stringify({
          choices: [{ delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 30, completion_tokens: 10, total_tokens: 40 },
        }) +
        '\n\n',
    );
    res.end('data: [DONE]\n\n');
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const upstreamUrl = `http://127.0.0.1:${(upstream.address() as { port: number }).port}/v1`;

  const PORT = '3197';
  const server = spawn(process.execPath, ['services/api/dist/index.js'], {
    cwd: root,
    env: { ...process.env, DATA_DIR: dir, PORT },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  server.stdout.on('data', (b) => (output += b));
  server.stderr.on('data', (b) => (output += b));
  const base = `http://127.0.0.1:${PORT}/api`;
  let cookie = '';
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  async function request(route: string, method = 'GET', body?: unknown) {
    return fetch(base + route, {
      method,
      headers: { Cookie: cookie, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }
  async function json<T = any>(route: string, method = 'GET', body?: unknown): Promise<T> {
    const res = await request(route, method, body);
    const value = await res.json().catch(() => null);
    assert.ok(res.ok, `${method} ${route} -> ${res.status}: ${JSON.stringify(value)}\n${output}`);
    return value as T;
  }
  async function stream(body: Record<string, unknown>) {
    const res = await request('/chat/stream', 'POST', body);
    assert.equal(res.status, 200, `${JSON.stringify(body)} -> ${res.status}\n${output}`);
    const events: any[] = [];
    for await (const event of readSse(res.body!)) events.push(JSON.parse(event));
    return events;
  }
  const lastStreamCall = () => captured.filter((call) => call.stream !== false).at(-1)!;

  let db: Database.Database | undefined;
  try {
    for (let i = 0; i < 200; i += 1) {
      try {
        if ((await fetch(`${base}/health`)).ok) break;
      } catch {
        /* 等待启动 */
      }
      await wait(50);
    }

    const setup = await request('/auth/setup', 'POST', { username: 'chatv2-admin', password: 'chatv2-password' });
    assert.equal(setup.status, 200);
    cookie = setup.headers.get('set-cookie')!.split(';')[0];
    await json('/settings/providers', 'POST', {
      name: 'Mock',
      baseUrl: upstreamUrl,
      apiKey: 'test-only',
      chatModel: 'mock-chat',
      contextMessages: 6,
      systemPrompt: 'V2_SYSTEM_PROMPT',
    });
    await json('/settings/chat-policy', 'PUT', {
      historyChars: 20000,
      maxToolRounds: 2,
      runTimeoutSeconds: 60,
      deepPlanning: false,
      toolsEnabled: false,
    });

    /* ============ 1. 孩子专属对话：默认标题、列表隔离 ============ */
    const child = await json<{ id: string }>('/children', 'POST', { name: '豪豪', grade: '一年级', avatar: '豪' });
    assert.ok(child.id);
    const conv1 = (await json<{ id: string }>('/conversations', 'POST', { childId: child.id })).id;
    const conv2 = (await json<{ id: string }>('/conversations', 'POST', { childId: child.id })).id;
    const normal = (await json<{ id: string }>('/conversations', 'POST', {})).id;

    const childList = await json<{ items: any[] }>(`/conversations?childId=${child.id}`);
    assert.deepEqual(childList.items.map((item) => item.title).sort(), ['豪豪的对话1', '豪豪的对话2']);
    assert.ok(childList.items.every((item) => item.childId === child.id));
    const normalList = await json<{ items: any[] }>('/conversations');
    assert.deepEqual(normalList.items.map((item) => item.id), [normal]);
    assert.equal(normalList.items[0].childId, null);
    assert.equal((await request('/conversations', 'POST', { childId: 'no-such-child' })).status, 404);

    /* ============ 2. 孩子对话注入档案；普通对话不注入 ============ */
    const first = await stream({
      message: '豪豪最近数学怎么样？',
      conversationId: conv1,
      model: 'mock-chat',
      useKnowledge: false,
    });
    assert.equal(first.at(-1).status, 'done');
    const firstSystem = String(lastStreamCall().messages[0].content);
    assert.ok(firstSystem.includes('V2_SYSTEM_PROMPT'));
    assert.ok(firstSystem.includes('【孩子档案】豪豪（一年级）'));
    assert.ok(firstSystem.includes('【近 7 天学习】'));
    assert.ok(firstSystem.includes('【使用要求】'));

    await stream({ message: '普通对话测试', conversationId: normal, model: 'mock-chat', useKnowledge: false });
    const normalSystem = String(lastStreamCall().messages[0].content);
    assert.ok(!normalSystem.includes('【孩子档案】'));

    const opened = await json<any>(`/conversations/${conv1}`);
    assert.equal(opened.conversation.child.id, child.id);
    assert.equal(opened.conversation.child.name, '豪豪');
    assert.equal(opened.conversation.childId, child.id);
    assert.equal(opened.conversation.summary, '');
    assert.equal(opened.messages.length, 2);

    /* ============ 3. 直接插 24 条旧消息（12 轮），手动压缩 ============ */
    db = new Database(path.join(dir, 'app.db'));
    const insert = db.prepare(
      `INSERT INTO messages (id, conversation_id, role, content, sources, meta, prompt_tokens, completion_tokens)
       VALUES (?, ?, ?, ?, '[]', ?, 0, 0)`,
    );
    for (let i = 0; i < 12; i += 1) {
      insert.run(`hist-u-${i}`, conv1, 'user', `OLDEST_MARKER_${i} 旧问题第 ${i} 次：今天练了几道题？`, '{}');
      insert.run(`hist-a-${i}`, conv1, 'assistant', `旧回答第 ${i} 次：练了 ${i + 1} 道。`, '{"status":"done"}');
    }

    const compressed = await json<any>(`/conversations/${conv1}/compress`, 'POST');
    assert.equal(compressed.compressed, true);
    assert.equal(compressed.keepRounds, 10);
    assert.match(compressed.summary, /SUMMARY_OF_EARLIER_CHAT/);
    assert.ok(compressed.upto >= 1, '摘要边界要落在消息 rowid 上');
    const again = await json<any>(`/conversations/${conv1}/compress`, 'POST');
    assert.equal(again.compressed, false, '没有新内容时不重复调用模型');

    /* ============ 4. 压缩后：历史从边界之后取，摘要注入系统提示 ============ */
    const after = await stream({
      message: '继续给我建议',
      conversationId: conv1,
      model: 'mock-chat',
      useKnowledge: false,
    });
    assert.equal(after.at(-1).status, 'done');
    const afterMessages = lastStreamCall().messages;
    const afterSystem = String(afterMessages[0].content);
    assert.ok(afterSystem.includes('【前情摘要（更早的对话已压缩成这段摘要）】'));
    assert.ok(afterSystem.includes('SUMMARY_OF_EARLIER_CHAT'));
    const afterHistory = JSON.stringify(afterMessages.slice(1));
    assert.ok(!afterHistory.includes('OLDEST_MARKER_0'), '摘要边界之前的最旧原文不再发给模型');
    assert.ok(!afterHistory.includes('旧回答第 0 次'));

    /* ============ 5. 编辑最近消息保留摘要；编辑到边界之前清空摘要 ============ */
    const beforeEdit = await json<any>(`/conversations/${conv1}`);
    const lastUser = [...beforeEdit.messages].reverse().find((m: any) => m.role === 'user');
    await stream({
      message: '换个说法继续建议',
      conversationId: conv1,
      editMessageId: lastUser.id,
      model: 'mock-chat',
      useKnowledge: false,
    });
    const afterEditRecent = await json<any>(`/conversations/${conv1}`);
    assert.ok(afterEditRecent.conversation.summary.length > 0, '编辑边界之后的消息不该清空摘要');

    const row = db
      .prepare('SELECT summary_upto FROM conversations WHERE id = ?')
      .get(conv1) as { summary_upto: number };
    assert.ok(row.summary_upto > 0);
    const oldUser = db
      .prepare('SELECT id FROM messages WHERE conversation_id = ? AND role = ? AND rowid <= ? ORDER BY rowid ASC LIMIT 1')
      .get(conv1, 'user', row.summary_upto) as { id: string } | undefined;
    assert.ok(oldUser, '要能找到摘要边界之前的用户消息');
    await stream({
      message: '这是改过的旧问题',
      conversationId: conv1,
      editMessageId: oldUser!.id,
      model: 'mock-chat',
      useKnowledge: false,
    });
    const afterEditOld = await json<any>(`/conversations/${conv1}`);
    assert.equal(afterEditOld.conversation.summary, '', '编辑到摘要边界之前，摘要要作废');
    assert.equal(afterEditOld.conversation.summaryUpto, 0);

    /* ============ 6. 孩子对话回答完成后自动压缩 ============ */
    for (let i = 0; i < 12; i += 1) {
      insert.run(`auto-u-${i}`, conv2, 'user', `AUTO_MARKER_${i} 早先的问题 ${i}`, '{}');
      insert.run(`auto-a-${i}`, conv2, 'assistant', `早先的回答 ${i}`, '{"status":"done"}');
    }
    await stream({ message: '帮我看看练习', conversationId: conv2, model: 'mock-chat', useKnowledge: false });
    let autoSummary = '';
    for (let i = 0; i < 100; i += 1) {
      autoSummary = (await json<any>(`/conversations/${conv2}`)).conversation.summary;
      if (autoSummary) break;
      await wait(50);
    }
    assert.match(autoSummary, /SUMMARY_OF_EARLIER_CHAT/, '孩子对话回答结束后应自动压缩旧上下文');

    /* ============ 7. 流式新建孩子对话：默认标题接续编号 ============ */
    const autoCreated = await stream({
      message: '第一次找 AI 聊豪豪',
      childId: child.id,
      model: 'mock-chat',
      useKnowledge: false,
    });
    const meta = autoCreated.find((event) => event.type === 'meta');
    assert.ok(meta?.conversationId);
    const created = await json<any>(`/conversations/${meta.conversationId}`);
    assert.equal(created.conversation.title, '豪豪的对话3');
    assert.equal(created.conversation.childId, child.id);
    const fresh = await json<any>(`/conversations/${meta.conversationId}/compress`, 'POST');
    assert.equal(fresh.compressed, false, '消息不够 10 轮时压缩无事可做');

    /* ============ 8. 删除孩子对话后列表更新 ============ */
    assert.equal((await request(`/conversations/${conv2}`, 'DELETE')).status, 200);
    const afterDelete = await json<{ items: any[] }>(`/conversations?childId=${child.id}`);
    assert.ok(afterDelete.items.every((item) => item.id !== conv2));
    assert.equal(afterDelete.items.length, 2);
  } finally {
    server.kill();
    upstream.close();
    db?.close();
  }
});
