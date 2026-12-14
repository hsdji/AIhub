import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

/**
 * 学习闭环端到端：错题本 → 针对性练习 → 判分回写错题 → 笔记关联 → 学习看板。
 * 模型侧用本地 http 假服务，按 system 提示词派发不同 JSON，和 resume.test.ts 同一套路。
 */

const PRACTICE_REPLY = JSON.stringify({
  title: '分数专项练习',
  summary: '考察分数加减与大小比较',
  questions: [
    { type: 'choice', stem: '1/2 + 1/4 等于多少？', options: ['A. 3/4', 'B. 1/2', 'C. 2/3', 'D. 3/8'], answer: 'A', analysis: '通分后 2/4 + 1/4 = 3/4', knowledge: '分数加法', difficulty: 2 },
    { type: 'judge', stem: '1/2 大于 1/3。', options: [], answer: '对', analysis: '分子相同，分母小的分数更大', knowledge: '分数比较', difficulty: 1 },
    { type: 'fill', stem: '把 2/4 约分成最简分数：____', options: [], answer: '1/2｜0.5', analysis: '分子分母同除以 2', knowledge: '约分', difficulty: 2 },
    { type: 'short', stem: '说一说异分母分数相加的步骤。', options: [], answer: '先通分，再相加，最后约分', analysis: '三步走', knowledge: '分数加法', difficulty: 3 },
  ],
});

const MISTAKES_REPLY = JSON.stringify({
  mistakes: [
    { subject: '数学', topic: '分数加法', question: '1/2 + 1/4 = ?', options: ['A. 3/4', 'B. 1/2'], studentAnswer: 'B', answer: 'A', analysis: '先通分再相加', difficulty: 2, tags: ['分数'] },
    { subject: '数学', topic: '约分', question: '把 2/4 约分成最简分数', options: [], studentAnswer: '2/2', answer: '1/2', analysis: '分子分母同除以最大公约数', difficulty: 1, tags: ['分数'] },
  ],
});

async function main(): Promise<void> {
  const root = path.resolve(__dirname, '../../..');
  const dir = fs.mkdtempSync(path.join(root, 'work/learning-test-'));
  let captured: { messages?: { content?: string }[] } | null = null;

  const upstream = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', async () => {
      captured = JSON.parse(raw);
      const system = String(captured.messages?.[0]?.content || '');
      const content = system.includes('命题老师')
        ? PRACTICE_REPLY
        : system.includes('错题录入助手')
          ? MISTAKES_REPLY
          : '好的';
      // SLOWMODE 让出题请求挂住一会儿，用来验证同一主题的并发保护
      if (raw.includes('SLOWMODE')) await new Promise((r) => setTimeout(r, 400));
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          choices: [{ message: { content }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 20, completion_tokens: 20 },
        }),
      );
    });
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const port = (upstream.address() as { port: number }).port;

  const server = spawn(process.execPath, ['services/api/dist/index.js'], {
    cwd: root,
    env: { ...process.env, DATA_DIR: dir, PORT: '3195' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  server.stderr.on('data', (b) => (output += b));
  server.stdout.on('data', (b) => (output += b));
  const base = 'http://127.0.0.1:3195/api';
  let cookie = '';

  async function request(route: string, method = 'GET', body?: unknown) {
    return fetch(base + route, {
      method,
      headers: { Cookie: cookie, ...(body instanceof FormData ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: body instanceof FormData ? body : JSON.stringify(body) }),
    });
  }
  async function json<T = any>(route: string, method = 'GET', body?: unknown): Promise<T> {
    const res = await request(route, method, body);
    const value = await res.json().catch(() => null);
    assert.ok(res.ok, `${method} ${route} -> ${res.status}: ${JSON.stringify(value)}\n${output}`);
    return value as T;
  }
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  try {
    for (let i = 0; i < 200; i += 1) {
      try {
        if ((await fetch(`${base}/health`)).ok) break;
      } catch {
        /* 等待启动 */
      }
      await wait(50);
    }

    assert.equal((await request('/mistakes')).status, 401);
    const setup = await request('/auth/setup', 'POST', { username: 'learn-admin', password: 'learning-test-password' });
    assert.ok(setup.ok, output);
    cookie = setup.headers.get('set-cookie')!.split(';')[0];

    const provider = await json<any>('/settings/providers', 'POST', {
      name: 'Learning fixture',
      baseUrl: `http://127.0.0.1:${port}/v1`,
      apiKey: 'fixture',
      chatModel: 'learning-test',
    });
    await json(`/settings/providers/${provider.provider.id}/default`, 'POST', {});
    await json('/settings/rag', 'PUT', { mode: 'keyword' });

    /* ---------------- 知识库：出题要有资料 ---------------- */
    const kb = await json<any>('/knowledge-bases', 'POST', { name: '小学数学' });
    await json(`/knowledge-bases/${kb.id}/documents`, 'POST', {
      title: '分数讲义',
      content:
        '分数加法需要先通分，把异分母分数化为同分母分数再相加。例如 1/2 + 1/4，公分母是 4，1/2 化为 2/4，' +
        '所以 1/2 + 1/4 = 3/4。比较分数大小时，分子相同则分母小的分数更大，所以 1/2 大于 1/3。约分是把分子分母同除以它们的最大公约数，2/4 约分后是 1/2。',
    });
    for (let i = 0; i < 100; i += 1) {
      const docs = await json<any>(`/knowledge-bases/${kb.id}/documents`);
      if (docs.items[0]?.status === 'ready') break;
      await wait(50);
    }

    /* ---------------- 错题本 ---------------- */
    const created = await json<any>('/mistakes', 'POST', {
      kbId: kb.id,
      subject: '数学',
      topic: '分数加法',
      question: '1/2 + 1/4 = ?',
      options: ['A. 3/4', 'B. 1/2'],
      studentAnswer: 'B',
      answer: 'A',
      analysis: '先通分再相加',
      difficulty: 2,
      tags: ['分数', '易错'],
    });
    const mistakeId = created.mistake.id;
    assert.equal(created.mistake.status, 'open');
    assert.equal(created.mistake.mastery, 0);

    // 同题干（忽略空白与标点差异）重复录入：合并成一条，错次累加
    const again = await request('/mistakes', 'POST', {
      kbId: kb.id,
      subject: '数学',
      question: '  1/2+1/4=？ ',
      answer: 'A',
    });
    assert.equal(again.status, 200);
    const againBody = await again.json();
    assert.equal(againBody.merged, true);
    assert.equal(againBody.mistake.id, mistakeId);
    assert.equal(againBody.mistake.wrongCount, 2);
    const merged = await json<any>('/mistakes', 'POST', { kbId: kb.id, subject: '数学', question: '1/2 + 1/4 = ?', answer: 'A' });
    assert.equal(merged.mistake.id, mistakeId);
    assert.equal(merged.mistake.wrongCount, 3);

    const list = await json<any>('/mistakes?limit=20');
    assert.equal(list.total, 1);
    assert.equal(list.stats.total, 1);
    assert.equal(list.stats.due, 1);
    assert.ok(list.stats.subjects.some((s: any) => s.subject === '数学'));

    // 筛选：按知识库 / 学科 / 关键词
    assert.equal((await json<any>(`/mistakes?kbId=${kb.id}`)).total, 1);
    assert.equal((await json<any>('/mistakes?subject=语文')).total, 0);
    assert.equal((await json<any>('/mistakes?q=通分')).total, 1);
    assert.equal((await json<any>('/mistakes?tag=易错')).total, 1);

    const patched = await json<any>(`/mistakes/${mistakeId}`, 'PATCH', { topic: '异分母加法', difficulty: 4 });
    assert.equal(patched.mistake.topic, '异分母加法');
    assert.equal(patched.mistake.difficulty, 4);

    // 复习推进：答对两次进入 reviewing，掌握度上升
    let reviewed = await json<any>(`/mistakes/${mistakeId}/review`, 'POST', { ok: true });
    assert.equal(reviewed.mistake.status, 'reviewing');
    assert.equal(reviewed.mistake.reviewCount, 1);
    assert.equal(reviewed.mistake.mastery, Math.round((1 / 7) * 100));
    reviewed = await json<any>(`/mistakes/${mistakeId}/review`, 'POST', { ok: false });
    assert.equal(reviewed.mistake.reviewCount, 0);
    assert.equal(reviewed.mistake.status, 'open');
    assert.equal(reviewed.mistake.wrongCount, 4);

    // 配图上传 / 读取
    const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(64)]);
    const form = new FormData();
    form.append('file', new Blob([png]), '错题.png');
    const withImage = await json<any>(`/mistakes/${mistakeId}/image`, 'POST', form);
    assert.ok(withImage.mistake.hasImage);
    const imageRes = await request(`/mistakes/${mistakeId}/image`);
    assert.equal(imageRes.status, 200);
    assert.equal(imageRes.headers.get('content-type'), 'image/png');

    // 文字录题：模型抽出两道，重题干合并
    const extracted = await json<any>('/mistakes/extract', 'POST', { text: '1/2 + 1/4 = ? 选 B 错，正确答案 A', kbId: kb.id });
    assert.equal(extracted.items.length, 2);
    assert.equal(extracted.merged, 1);
    assert.equal((await json<any>('/mistakes')).total, 2);

    /* ---------------- 针对性练习 ---------------- */
    const set = await json<any>('/practice/sets', 'POST', {
      kbIds: [kb.id],
      focus: '分数加减与比较',
      count: 4,
      stage: '小学',
      title: '分数过关练',
    });
    assert.equal(set.set.status, 'ready');
    assert.equal(set.set.questions.length, 4);
    assert.equal(set.set.questions[0].type, 'choice');
    assert.ok(set.set.summary.length > 0);
    const setId = set.set.id;

    const md = await (await request(`/practice/sets/${setId}/markdown?answers=1`)).text();
    assert.match(md, /分数过关练/);
    assert.match(md, /分数加法/);
    assert.match(md, /- A\. 3\/4/, '选项按 A/B/C/D 序号导出');
    assert.match(md, /\*\*答案\*\*：A（A\. 3\/4）/, '答案键附带对应选项内容');

    // 判分：单选对、判断错、填空对、简答待确认；错题回写错题本
    const qs = set.set.questions;
    const graded = await json<any>(`/practice/sets/${setId}/grade`, 'POST', {
      answers: [
        { questionId: qs[0].id, answer: 'A' },
        { questionId: qs[1].id, answer: '错' },
        { questionId: qs[2].id, answer: '1/2' },
        { questionId: qs[3].id, answer: '先通分再约分' },
      ],
    });
    assert.equal(graded.correct, 2);
    assert.equal(graded.pending.length, 1);
    assert.equal(graded.wrong.length, 1);
    assert.equal(graded.addedMistakes, 1);
    assert.ok(graded.wrong[0].mistakeId, '判错的题要绑定错题');

    const afterGrade = await json<any>('/mistakes');
    assert.equal(afterGrade.stats.total, 3);

    // 简答人工判定
    const manual = await json<any>(`/practice/sets/${setId}/grade`, 'POST', {
      answers: [],
      manual: [{ questionId: qs[3].id, correct: true }],
      addToMistakes: false,
    });
    assert.equal(manual.correct, 3);
    assert.equal(manual.addedMistakes, 0);

    // 前端提交的是选项原文：字母键和文本必须判出同一个结果
    const byText = await json<any>(`/practice/sets/${setId}/grade`, 'POST', {
      answers: [
        { questionId: qs[0].id, answer: '3/4' },
        { questionId: qs[1].id, answer: '错误' },
        { questionId: qs[2].id, answer: '0.5' },
      ],
      manual: [{ questionId: qs[3].id, correct: true }],
      addToMistakes: false,
    });
    assert.equal(byText.correct, 3, '按选项原文判分应与字母键一致');
    assert.equal(byText.score, 75);
    assert.equal(byText.wrong.length, 1);
    assert.equal(byText.wrong[0].idx, 2, '错题序号从 1 开始计');
    assert.equal(byText.addedMistakes, 0);

    const stats = await json<any>('/practice/stats');
    assert.equal(stats.sets, 1);
    assert.equal(stats.avgScore, 75);
    assert.ok(stats.weakKnowledge.some((row: any) => row.knowledge === '分数比较'));

    // 错题重练：不消耗模型
    const reroll = await json<any>('/practice/sets/from-mistakes', 'POST', { limit: 5, title: '错题重练' });
    assert.ok(reroll.set.questions.length >= 1);
    assert.equal(reroll.set.source, 'mistakes');

    // 单题转错题
    const single = await json<any>(`/practice/questions/${qs[1].id}/to-mistake`, 'POST', {});
    assert.match(single.mistake.question, /1\/2 大于/);

    /* ---------------- 笔记 ---------------- */
    const note = await json<any>('/notes', 'POST', {
      title: '分数通分口诀',
      content: '先找最小公分母，再按倍数放大分子。',
      category: '数学',
      tags: ['口诀'],
      kbId: kb.id,
      links: [{ targetType: 'mistake', targetId: mistakeId }],
    });
    assert.equal(note.note.links[0].targetType, 'mistake');
    assert.match(note.note.links[0].label, /1\/2/);
    const noteId = note.note.id;

    const byTarget = await json<any>(`/notes/for/mistake/${mistakeId}`);
    assert.equal(byTarget.items.length, 1);
    const mistakeDetail = await json<any>(`/mistakes/${mistakeId}`);
    assert.equal(mistakeDetail.notes.length, 1);

    assert.equal((await json<any>('/notes?category=数学')).total, 1);
    assert.equal((await json<any>('/notes?q=公分母')).total, 1);
    assert.equal((await json<any>('/notes?category=未分类')).total, 0);
    const starred = await json<any>(`/notes/${noteId}`, 'PATCH', { starred: true });
    assert.equal(starred.note.starred, true);
    assert.equal((await json<any>('/notes?starred=1')).total, 1);

    const linked = await json<any>(`/notes/${noteId}/links`, 'POST', { targetType: 'practice', targetId: setId });
    assert.equal(linked.note.links.length, 2);
    const unlinked = await json<any>(`/notes/${noteId}/links`, 'DELETE', { targetType: 'practice', targetId: setId });
    assert.equal(unlinked.note.links.length, 1);

    const categories = await json<any>('/notes/categories');
    assert.ok(categories.items.some((item: any) => item.name === '数学' && item.count === 1));
    assert.equal((await request('/notes/categories/数学', 'DELETE')).status, 409);

    /* ---------------- 学习看板 ---------------- */
    const overview = await json<any>('/learning/overview');
    assert.equal(overview.mistakes.total, 3);
    assert.ok(overview.due.items.length >= 1);
    assert.equal(overview.practice.sets, 2);
    assert.equal(overview.notes.total, 1);
    assert.ok(overview.countsByKb[kb.id] >= 1);
    const review = await json<any>('/learning/review');
    assert.ok(Array.isArray(review.items));

    /* ---------------- 越权与隔离 ---------------- */
    await json('/settings/accounts', 'PUT', { registrationEnabled: true });
    const member = await request('/auth/register', 'POST', { username: 'learn-member', password: 'learning-member-password' });
    assert.ok(member.ok, output);
    const adminCookie = cookie;
    cookie = member.headers.get('set-cookie')!.split(';')[0];
    assert.deepEqual((await json<any>('/mistakes')).items, []);
    assert.equal((await request(`/mistakes/${mistakeId}`)).status, 404);
    assert.equal((await request('/practice/sets')).status, 200);
    assert.deepEqual((await json<any>('/practice/sets')).items, []);
    assert.equal((await request(`/notes/${noteId}`, 'PATCH', { title: '别人的笔记' })).status, 404);
    cookie = adminCookie;

    /* ---------------- 并发保护与清理 ---------------- */
    const slow = { kbIds: [kb.id], focus: 'SLOWMODE 分数', count: 2, useMistakes: false };
    const inflight = request('/practice/sets', 'POST', slow);
    await wait(120);
    assert.equal((await request('/practice/sets', 'POST', slow)).status, 409);
    const inflightResult = await inflight;
    assert.equal(inflightResult.status, 201, output);
    const slowSet = (await inflightResult.json()).set;
    await json(`/practice/sets/${slowSet.id}`, 'DELETE');
    assert.equal((await request(`/practice/sets/${slowSet.id}`)).status, 404);

    await json(`/mistakes/${mistakeId}`, 'DELETE');
    assert.equal((await request(`/mistakes/${mistakeId}`)).status, 404);
    assert.equal((await json<any>(`/notes/for/mistake/${mistakeId}`)).items.length, 0);
    await json(`/notes/${noteId}`, 'DELETE');
    await json(`/practice/sets/${setId}`, 'DELETE');
    assert.equal((await request(`/practice/sets/${setId}`)).status, 404);
    assert.ok(captured, '模型应被调用过');
  } finally {
    server.kill('SIGTERM');
    upstream.closeAllConnections();
    await new Promise<void>((r) => upstream.close(() => r()));
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('learning modules: mistake book, targeted practice, notes and dashboard stay isolated per account', main);
