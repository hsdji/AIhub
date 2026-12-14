import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

/**
 * 动画讲解端到端：识别结果随 meta 下发并落库、历史能带回来、
 * 观看上报按孩子归属校验、报告汇总次数与模板分布、看动画不影响星星。
 * 模型侧用本地假上游，和 kidStudyFlow.test.ts 同一套路。
 */

const PORT = '3207';

async function main(): Promise<void> {
  const root = path.resolve(__dirname, '../../..');
  const dir = fs.mkdtempSync(path.join(root, 'work/anim-flow-test-'));

  const upstream = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname.endsWith('/models')) {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ data: [{ id: 'fake-chat' }] }));
      return;
    }
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      if (!url.pathname.endsWith('/chat/completions')) {
        res.statusCode = 404;
        res.end(JSON.stringify({ error: { message: 'unknown path' } }));
        return;
      }
      const body = JSON.parse(raw || '{}');
      const content = '我们先看题里的数，再一步一步算。';
      res.setHeader('Content-Type', body.stream ? 'text/event-stream' : 'application/json');
      if (body.stream) {
        res.write('data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\n');
        res.write(
          'data: ' +
            JSON.stringify({
              choices: [{ delta: {}, finish_reason: 'stop' }],
              usage: { prompt_tokens: 20, completion_tokens: 12, total_tokens: 32 },
            }) +
            '\n\n',
        );
        res.end('data: [DONE]\n\n');
        return;
      }
      res.end(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }));
    });
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const upstreamUrl = `http://127.0.0.1:${(upstream.address() as { port: number }).port}/v1`;

  const server = spawn(process.execPath, ['services/api/dist/index.js'], {
    cwd: root,
    env: { ...process.env, DATA_DIR: dir, PORT },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  server.stderr.on('data', (b) => (output += b));
  server.stdout.on('data', (b) => (output += b));
  const base = `http://127.0.0.1:${PORT}/api`;
  let cookie = '';

  async function request(route: string, method = 'GET', body?: unknown) {
    return fetch(base + route, {
      method,
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }
  async function json<T = any>(route: string, method = 'GET', body?: unknown): Promise<T> {
    const res = await request(route, method, body);
    const value = await res.json().catch(() => null);
    assert.ok(res.ok, `${method} ${route} -> ${res.status}: ${JSON.stringify(value)}\n${output}`);
    return value as T;
  }
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  try {
    for (let i = 0; i < 200; i += 1) {
      try {
        if ((await fetch(`${base}/health`)).ok) break;
      } catch {
        /* 等待启动 */
      }
      await wait(50);
    }

    const setup = await request('/auth/setup', 'POST', { username: 'anim-admin', password: 'anim-flow-password' });
    assert.ok(setup.ok, output);
    cookie = setup.headers.get('set-cookie')!.split(';')[0];
    await json('/settings/rag', 'PUT', { mode: 'keyword' });
    await json('/settings/roles/tutor', 'PUT', {
      baseUrl: upstreamUrl,
      apiKey: 'fixture-key',
      model: 'fake-chat',
    });

    const child = await json<{ id: string }>('/children', 'POST', { name: '小动画', grade: '一年级' });
    assert.ok(child.id);

    const ask = async (question: string, sessionId?: string) => {
      const res = await request(`/children/${child.id}/ask`, 'POST', { subject: '数学', question, sessionId });
      assert.equal(res.status, 200, output);
      const text = await res.text();
      const events = text
        .split('\n\n')
        .map((chunk) => chunk.trim())
        .filter((chunk) => chunk.startsWith('data: '))
        .map((chunk) => JSON.parse(chunk.slice(6)) as any);
      const meta = events.find((event) => event.type === 'meta');
      assert.ok(meta, text);
      assert.ok(
        events.some((event) => event.type === 'done'),
        text,
      );
      return meta as {
        sessionId: string;
        assistantId: string;
        anim: any;
      };
    };

    /* ================= 1. 识别结果随 meta 下发并落库 ================= */

    const first = await ask('8 + 5 = ?');
    assert.deepEqual(first.anim, { tpl: 'make10', a: 8, b: 5 });

    const second = await ask('已知 a+b=15，b+c=12，a+c=13，求 a、b、c 各是多少？', first.sessionId);
    assert.equal(second.sessionId, first.sessionId, '追问沿用同一个会话');
    assert.equal(second.anim.tpl, 'pairsum');
    assert.deepEqual(
      second.anim.nodes.map((node: any) => node.value),
      [8, 7, 5],
    );

    const third = await ask('这道题我不会', first.sessionId);
    assert.equal(third.anim, null, '识别不到就不给动画');

    const detail = await json<any>(`/children/${child.id}/sessions/${first.sessionId}`);
    const firstMsg = detail.messages.find((message: any) => message.id === first.assistantId);
    assert.deepEqual(firstMsg.anim, { tpl: 'make10', a: 8, b: 5 }, '重进会话还能拿到动画');
    assert.ok(firstMsg.content.length > 0);
    const secondMsg = detail.messages.find((message: any) => message.id === second.assistantId);
    assert.equal(secondMsg.anim.tpl, 'pairsum');
    const thirdMsg = detail.messages.find((message: any) => message.id === third.assistantId);
    assert.equal(thirdMsg.anim, null);

    /* ================= 2. 观看上报：归属校验与参数校验 ================= */

    const view1 = await request(`/children/${child.id}/anim-views`, 'POST', {
      sessionId: first.sessionId,
      messageId: first.assistantId,
      tpl: 'make10',
    });
    assert.equal(view1.status, 201, output);
    const view2 = await request(`/children/${child.id}/anim-views`, 'POST', {
      sessionId: first.sessionId,
      messageId: second.assistantId,
      tpl: 'pairsum',
    });
    assert.equal(view2.status, 201, output);
    assert.equal(
      (await request(`/children/${child.id}/anim-views`, 'POST', { messageId: 'missing-message', tpl: 'make10' })).status,
      404,
      '不存在的讲题消息不能上报',
    );
    assert.equal(
      (await request(`/children/${child.id}/anim-views`, 'POST', { tpl: 'add10' })).status,
      400,
      '模板只认首批四种',
    );

    const other = await json<{ id: string }>('/children', 'POST', { name: '小别', grade: '二年级' });
    assert.equal(
      (await request(`/children/${other.id}/anim-views`, 'POST', { messageId: first.assistantId, tpl: 'make10' }))
        .status,
      404,
      '别的孩子不能借这条消息上报',
    );

    /* ================= 3. 报告汇总：次数、最近时间、模板分布 ================= */

    const starsBefore = (await json<any>(`/children/${child.id}/stars`)).total;
    const report = await json<any>(`/children/${child.id}/report?days=7`);
    assert.equal(report.anim.count, 2);
    assert.ok(report.anim.lastAt, '报告要带最近观看时间');
    const byTpl = Object.fromEntries(report.anim.templates.map((item: any) => [item.tpl, item.count]));
    assert.deepEqual(byTpl, { make10: 1, pairsum: 1 });
    assert.equal(
      report.anim.templates.find((item: any) => item.tpl === 'pairsum').label,
      '两两和',
    );

    /* ================= 4. 孩子端不计数、不换星星 ================= */

    const view3 = await request(`/children/${child.id}/anim-views`, 'POST', { tpl: 'make10' });
    assert.equal(view3.status, 201, '不带 messageId 的观看也收');
    const starsAfter = (await json<any>(`/children/${child.id}/stars`)).total;
    assert.equal(starsAfter, starsBefore, '看动画不换星星');
    assert.equal((await json<any>(`/children/${child.id}/report?days=7`)).anim.count, 3);
  } finally {
    server.kill('SIGTERM');
    upstream.closeAllConnections();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('anim flow: meta detection, message persistence, view reporting and report aggregation', main);