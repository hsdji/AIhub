import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import Database from 'better-sqlite3';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

/**
 * 「三件事」端到端：模型用途表（按用途一行配置 + 试跑状态）、学科清单（新建/改名全库跟随/删除级联）、
 * 按教材单元进度出多题型练习（目录识别 → 家长确认 → 出题 → 判分/跳过/家长判简答 → 掌握度回写）。
 * 模型侧仍是本地 http 假上游：按提示词关键字派发 JSON，和 learning.test.ts 同一套路。
 */

const PORT = '3202';

/**
 * 出题：紧凑行格式（题干||选项；选项||答案||解析||单元），题型从行内容推断：
 * 有选项→选择、两项正确/错误→判断、有 __→填空、都没→简答。
 * 五行的顺序对应 plan（choice, choice, fill, judge, short）。
 */
const PRACTICE_REPLY = [
  '9 + 6 = ?||13；14；15||15||先凑十：9+1=10，再加 5||11~20各数的认识',
  '12 和 14 中间的数是几？||13；15；11||13||按顺序数：12、13、14||11~20各数的认识',
  '15 里面有 __ 个十和 __ 个一。||||1 个十和 5 个一||十位是 1，个位是 5||11~20各数的认识',
  '11 是两位数。||正确；错误||正确||11 有十位和个位||11~20各数的认识',
  '说一说 8 + 5 怎么算最快。||||把 5 分成 2 和 3，8+2=10，10+3=13。||凑十法。||11~20各数的认识',
].join('\n');

/** 目录识别：总复习/附录这类会被服务层标成不勾选 */
const SCAN_REPLY = JSON.stringify({
  units: [
    '准备课：数一数',
    '1~5 的认识和加减法',
    '6~10 的认识和加减法',
    '11~20各数的认识',
    '认识钟表',
    '总复习',
    '附录：口算卡片',
  ],
  source_label: '人教版 一年级上册 · 数学',
  note: '',
});

const VISION_TEXT = '1. 9 + 6 =（ ）\n2. 12 和 14 中间的数是（ ）';

const TEXTBOOK_TOC = [
  '目录',
  '准备课：数一数',
  '1~5 的认识和加减法',
  '6~10 的认识和加减法',
  '11~20各数的认识',
  '认识钟表',
  '总复习',
  '附录：口算卡片',
  '',
  '准备课 数一数',
  '数一数图中的小棒，1 根、2 根、3 根……说到 10 就是 10 根。',
  '比多少时用一一对应：一个对一个，多了就是多，少了就是少。',
  '1~5 的认识和加减法',
  '先写 1 再写 2，5 后面是 6。3 可以分成 1 和 2，也可以分成 2 和 1。',
  '11~20各数的认识',
  '10 加几就是十几。11 里面有 1 个十和 1 个一，15 里面有 1 个十和 5 个一。',
  '9 加几，先把另一个数分成 1 和几，9 加 1 凑成 10，再加剩下的数。',
].join('\n');

async function main(): Promise<void> {
  const root = path.resolve(__dirname, '../../..');
  const dir = fs.mkdtempSync(path.join(root, 'work/kid-study-test-'));
  const photoCalls: { text: string; image: string }[] = [];
  let practicePrompt = '';
  const practicePrompts: string[] = [];
  let malformedPracticeOnce = false;
  let simulateShortFirstWave = false;
  let simulateBackgroundPartial = false;
  let exactCountRound: number | undefined;
  const verifyPrompts: string[] = [];
  let scanPrompt = '';

  const upstream = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname.endsWith('/models')) {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ data: [{ id: 'fake-vl' }, { id: 'fake-chat' }] }));
      return;
    }
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', async () => {
      if (url.pathname.endsWith('/embeddings')) {
        const input = (JSON.parse(raw || '{}').input ?? '') as string | string[];
        const n = Array.isArray(input) ? input.length : 1;
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            data: Array.from({ length: n }, (_, i) => ({
              index: i,
              embedding: [0.1 + i * 0.01, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8],
            })),
            usage: { prompt_tokens: 8 * n, total_tokens: 8 * n },
          }),
        );
        return;
      }
      if (url.pathname.endsWith('/audio/speech')) {
        res.setHeader('Content-Type', 'audio/mpeg');
        res.end(Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x00]), Buffer.alloc(600, 7)]));
        return;
      }
      if (!url.pathname.endsWith('/chat/completions')) {
        res.statusCode = 404;
        res.end(JSON.stringify({ error: { message: 'unknown path' } }));
        return;
      }
      const body = JSON.parse(raw);
      const text = (body.messages || [])
        .map((m: { content: unknown }) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
        .join('\n');
      let content = '我们先看题目里的数字，再一步一步算。';
      if (text.includes('出一组练习')) {
        practicePrompt = text;
        practicePrompts.push(text);
        content = malformedPracticeOnce ? '模型没有按约定返回题目行' : PRACTICE_REPLY;
        malformedPracticeOnce = false;
        if (simulateBackgroundPartial) {
          await new Promise((resolve) => setTimeout(resolve, /这批是第 [123] 批/.test(text) ? 7_800 : 2_500));
          content = PRACTICE_REPLY.split('\n').slice(0, 3).join('\n');
        }
        if (simulateShortFirstWave) {
          const lines = PRACTICE_REPLY.split('\n');
          content = /一共 5 题/.test(text) ? lines.slice(0, 3).join('\n') : lines.slice(3).join('\n');
        }
        if (exactCountRound !== undefined) {
          // 第一片给 11 行、其余片给 9 行：并集恰好 20 个不同题面，用来验证小片并行补齐
          const first = exactCountRound++ === 0;
          content = Array.from({ length: first ? 11 : 9 }, (_, index) => {
            const left = (first ? index : 11 + index) % 10 + 1;
            const right = first ? (index === 10 ? 8 : 7) : 9;
            return `${left} + ${right} = ?||${left + right - 1}；${left + right}；${left + right + 1}||${left + right}||把两个数相加||11~20各数的认识`;
          }).join('\n');
        }
      } else if (text.includes('逐题复核')) {
        verifyPrompts.push(text);
        content = JSON.stringify({ issues: [] });
      } else if (text.includes('单元目录')) {
        scanPrompt = text;
        content = SCAN_REPLY;
      } else if (text.includes('直接看原图解题')) {
        const parts = body.messages.at(-1).content;
        photoCalls.push({ text, image: parts.find((item: any) => item.type === 'image_url')?.image_url?.url });
        const subject = text.includes('语音补充样题') ? '无法判断' : '数学';
        content = `学科：${subject}\n原题文字：\n${VISION_TEXT}\n讲解：先算加法，再找中间的数。\n最终答案：第 1 题 15；第 2 题 13。`;
      } else if (text.includes('作业或课本照片')) {
        content = VISION_TEXT;
      }
      // empty-model 什么都不返回，用来验证「试跑失败」的状态落库
      if (body.model === 'empty-model') content = '';

      res.setHeader('Content-Type', body.stream ? 'text/event-stream' : 'application/json');
      if (body.stream) {
        if (content) res.write('data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\n');
        res.write('data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 30, completion_tokens: 20, total_tokens: 50 } }) + '\n\n');
        res.end('data: [DONE]\n\n');
        return;
      }
      res.end(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }], usage: { prompt_tokens: 30, completion_tokens: 20, total_tokens: 50 } }));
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
  const roleOf = (items: any[], role: string) => items.find((item) => item.role === role);

  try {
    for (let i = 0; i < 200; i += 1) {
      try {
        if ((await fetch(`${base}/health`)).ok) break;
      } catch {
        /* 等待启动 */
      }
      await wait(50);
    }

    const setup = await request('/auth/setup', 'POST', { username: 'kid-admin', password: 'kid-study-password' });
    assert.ok(setup.ok, output);
    cookie = setup.headers.get('set-cookie')!.split(';')[0];
    await json('/settings/rag', 'PUT', { mode: 'keyword' });

    /* ================= 1. 模型用途表：一行一个用途，缺配就不可用 ================= */

    const initial = await json<any>('/settings/roles');
    assert.deepEqual(
      initial.items.map((item: any) => item.role),
      ['tutor', 'practice', 'ocr', 'embed', 'tts', 'parent'],
      '设置页要按用途列出 6 行',
    );
    assert.ok(
      initial.items.every((item: any) => item.state === 'off' && item.stateLabel === '未配置'),
      '新库里每一行都从未配置开始',
    );
    assert.equal(initial.capabilities.askReady, false);
    assert.equal(initial.capabilities.practiceReady, false);
    assert.equal(initial.capabilities.ocrReady, true, '拍照缺配也永远可用（退回本机 OCR）');
    assert.equal(initial.capabilities.ttsReady, false);
    assert.deepEqual(initial.capabilities.missing, ['作业讲题', '出题与解析', '家长侧问答与报告']);

    const child = await json<{ id: string }>('/children', 'POST', { name: '小测', grade: '一年级', avatar: '测' });
    assert.ok(child.id);

    const blockedAsk = await request(`/children/${child.id}/ask`, 'POST', { question: '9+6 怎么算' });
    assert.equal(blockedAsk.status, 400);
    assert.match((await blockedAsk.json()).error, /作业讲题/);
    assert.deepEqual((await json<any>(`/children/${child.id}/sessions`)).items, [], '缺配要在建会话前拦住，不留半条记录');
    const blockedPractice = await request(`/children/${child.id}/practices/generate`, 'POST', { subject: '数学' });
    assert.equal(blockedPractice.status, 400);
    assert.match((await blockedPractice.json()).error, /出题与解析/);

    assert.equal((await request('/settings/roles/tutor', 'PUT', { baseUrl: '123.57.62.152/v1' })).status, 400, '地址必须带协议');

    const putTutor = await json<any>('/settings/roles/tutor', 'PUT', {
      baseUrl: upstreamUrl,
      apiKey: 'fixture-key',
      model: 'fake-chat',
      temperature: 0.3,
      maxTokens: 1200,
    });
    assert.equal(putTutor.item.state, 'saved', '配置一变就退回「已保存 · 未试跑」');
    assert.equal(putTutor.item.stateLabel, '已保存 · 未试跑');
    assert.equal(putTutor.item.hasApiKey, true);
    assert.ok(!JSON.stringify(putTutor).includes('fixture-key'), '接口不能把明文 Key 吐回前端');
    assert.equal(putTutor.capabilities.askReady, true);
    await json('/settings/roles/practice', 'PUT', { baseUrl: upstreamUrl, apiKey: 'fixture-key', model: 'fake-chat', maxTokens: 3000 });
    await json('/settings/roles/embed', 'PUT', { baseUrl: upstreamUrl, apiKey: 'fixture-key', model: 'fake-embed' });
    await json('/settings/roles/tts', 'PUT', { baseUrl: upstreamUrl, apiKey: 'fixture-key', model: 'fake-tts', voice: 'alloy' });
    await json('/settings/roles/ocr', 'PUT', { baseUrl: upstreamUrl, apiKey: 'fixture-key', model: 'fake-vl' });

    const tutorTest = await json<any>('/settings/roles/tutor/test', 'POST', {});
    assert.equal(tutorTest.ok, true, JSON.stringify(tutorTest));
    assert.equal(tutorTest.item.state, 'ok');
    assert.equal(tutorTest.item.stateLabel, '可用');
    assert.ok(tutorTest.item.lastTest && tutorTest.item.lastTest.ok === true);
    const embedTest = await json<any>('/settings/roles/embed/test', 'POST', {});
    assert.equal(embedTest.ok, true);
    assert.match(embedTest.message, /维度 8/);
    assert.equal(embedTest.item.state, 'ok');
    const ttsTest = await json<any>('/settings/roles/tts/test', 'POST', {});
    assert.equal(ttsTest.ok, true, JSON.stringify(ttsTest));
    const ocrTest = await json<any>('/settings/roles/ocr/test', 'POST', {});
    assert.equal(ocrTest.ok, true, JSON.stringify(ocrTest));
    const models = await json<any>('/settings/roles/practice/models');
    assert.deepEqual(models.models, ['fake-chat', 'fake-vl'], '模型列表只认这一行自己填的地址');

    /* 试跑失败：状态写回「试跑失败」，改回配置后又退回「已保存 · 未试跑」 */
    await json('/settings/roles/practice', 'PUT', { model: 'empty-model' });
    const badTest = await json<any>('/settings/roles/practice/test', 'POST', {});
    assert.equal(badTest.ok, false);
    assert.equal(badTest.item.state, 'err');
    assert.equal(badTest.item.stateLabel, '试跑失败');
    assert.match(badTest.item.lastTest.error, /没有返回正文/);
    const restored = await json<any>('/settings/roles/practice', 'PUT', { model: 'fake-chat' });
    assert.equal(restored.item.state, 'saved');
    assert.ok(roleOf((await json<any>('/settings/roles')).items, 'practice').lastTest, '试跑记录留着给界面解释上次结果');

    /* 复制：只搬地址与同类模型名，Key 要重新输入 */
    const copied = await json<any>('/settings/roles/copy', 'POST', { from: 'tutor', to: 'parent' });
    assert.equal(copied.item.baseUrl, upstreamUrl);
    assert.equal(copied.item.model, 'fake-chat');
    assert.equal(copied.item.hasApiKey, false, 'Key 不跟着复制');
    assert.equal(copied.item.state, 'off', '没有 Key 就还是「未配置」，界面据此提示重新输入');
    assert.equal(copied.capabilities.parent, false);

    /* ================= 2. 学科清单：自由命名、可改名可删除 ================= */

    const seed = await json<any>(`/children/${child.id}/subjects`);
    assert.deepEqual(seed.items.map((item: any) => item.name), ['语文', '数学', '英语'], '新建档案默认语数英');
    assert.deepEqual(seed.defaults, ['语文', '数学', '英语']);
    assert.equal(seed.nameMax, 10);

    const addedSubject = await json<any>(`/children/${child.id}/subjects`, 'POST', { name: ' 科学 ' });
    assert.equal(addedSubject.item.name, '科学');
    assert.ok(addedSubject.item.kbId, '新建学科就把资料库备好，上传时不用再建');
    assert.equal((await request(`/children/${child.id}/subjects`, 'POST', { name: '科学' })).status, 409);
    assert.equal((await request(`/children/${child.id}/subjects`, 'POST', { name: '自然科学拓展课程很长呀' })).status, 400);
    assert.equal((await request(`/children/${child.id}/subjects`, 'POST', { name: '   ' })).status, 400);
    const reordered = await json<any>(`/children/${child.id}/subjects/reorder`, 'POST', {
      names: ['数学', '语文', '英语', '科学'],
    });
    assert.deepEqual(reordered.items.map((item: any) => item.name), ['数学', '语文', '英语', '科学']);
    assert.equal((await request(`/children/${child.id}/library/kb`, 'POST', { subject: '体育' })).status, 400, '材料只能落进已存在的学科');

    /* 语文先手输一个单元，用来验证「跨学科挂单元」被挡住 */
    const chineseUnit = await json<any>(`/children/${child.id}/subjects/语文/units`, 'POST', { name: '第一单元 识字' });
    assert.equal(chineseUnit.item.confirmed, true, '家长手输的单元算已确认');
    assert.equal(chineseUnit.item.name, '第一单元识字', '手输的单元名去掉空白后原样保留');
    assert.equal(chineseUnit.overview.items[chineseUnit.overview.items.length - 1].name, '第一单元识字');

    /* ================= 3. 单元进度：识别目录 → 家长确认 → 只补新增 ================= */

    const kb = await json<{ id: string; created: boolean }>(`/children/${child.id}/library/kb`, 'POST', { subject: '数学' });
    assert.equal(kb.created, true);

    const preUnits = await json<any>(`/children/${child.id}/subjects/数学/units`);
    assert.equal(preUnits.total, 7, '一年级数学按年级骨架有 7 个单元');
    assert.equal(preUnits.source, 'skeleton');
    assert.equal(preUnits.confirmed, false);
    assert.equal(preUnits.current, null);
    assert.match(preUnits.sourceLabel, /年级常见学习顺序/);

    const skeletonFirst = preUnits.items[0];
    const doc = await json<{ id: string; unitId: string }>(`/knowledge-bases/${kb.id}/documents`, 'POST', {
      title: '人教版一年级上册数学',
      content: TEXTBOOK_TOC,
      materialType: '课本',
      unitId: skeletonFirst.id,
    });
    assert.equal(doc.unitId, skeletonFirst.id, '上传时就能把材料挂到某个单元');
    for (let i = 0; i < 200; i += 1) {
      const docs = await json<any>(`/knowledge-bases/${kb.id}/documents`);
      if (docs.items?.[0]?.status === 'ready') break;
      await wait(50);
    }
    const ready = await json<any>(`/knowledge-bases/${kb.id}/documents`);
    assert.equal(ready.items[0].status, 'ready', `${JSON.stringify(ready.items[0])}\n${output}`);

    const scan = await json<any>(`/children/${child.id}/subjects/数学/units/scan`, 'POST', {});
    assert.equal(scan.items.length, 7);
    assert.equal(scan.sourceLabel, '人教版 一年级上册 · 数学');
    assert.match(scanPrompt, /一年级|数学/, '识别目录只读孩子自己上传的材料原文');
    assert.equal(scan.items.find((item: any) => item.name === '总复习').keep, false);
    assert.match(scan.items.find((item: any) => item.name === '附录：口算卡片').reason, /不像单元/);
    assert.equal(scan.items.find((item: any) => item.name === '11~20各数的认识').keep, true);
    assert.equal(scan.existing, 7, '扫描本身一个字都不写库');
    assert.equal((await json<any>(`/children/${child.id}/subjects/数学/units`)).total, 7);
    assert.match(scan.note, /勾选/);

    const picked = scan.items.filter((item: any) => item.keep).map((item: any) => ({ name: item.name }));
    const applied = await json<any>(`/children/${child.id}/subjects/数学/units/apply`, 'POST', {
      items: picked,
      current: '11~20各数的认识',
      sourceLabel: scan.sourceLabel,
    });
    assert.equal(applied.added, 5);
    assert.equal(applied.removed, 7, '教材目录采用后，年级骨架那套整体脱钩');
    assert.equal(applied.currentUnit, '11~20各数的认识');
    const appliedOverview = applied.overview;
    assert.equal(appliedOverview.total, 5);
    assert.equal(appliedOverview.source, 'textbook');
    assert.equal(appliedOverview.confirmed, true);
    assert.match(appliedOverview.sourceLabel, /家长已确认/);
    assert.equal(appliedOverview.current.name, '11~20各数的认识');
    assert.equal(appliedOverview.current.state, 'now');
    assert.equal(appliedOverview.doneCount, 0);
    const currentUnit = appliedOverview.items.find((item: any) => item.name === '11~20各数的认识');

    /* 家长手动「已学完」：不靠掌握度也能标，出题复习范围会带上它；标的不是在学单元就不动在学 */
    const readyUnit = appliedOverview.items.find((item: any) => item.name === '准备课：数一数');
    const doneMark = await json<any>(`/children/${child.id}/units/${readyUnit.id}`, 'PATCH', { done: true });
    assert.equal(doneMark.item.done, true);
    assert.equal(doneMark.overview.doneCount, 1);
    assert.equal(doneMark.advancedTo, '');
    assert.equal(doneMark.overview.current.name, '11~20各数的认识', '标的不是在学单元，在学不动');

    const unbound = await json<any>(`/children/${child.id}/library`);
    assert.equal(unbound.materials[0].unitId, '', '脱钩后材料不再算进那个已删除的单元');
    assert.equal(unbound.subjects.find((s: any) => s.subject === '数学').unitCount, 5);

    const rebound = await json<any>(`/documents/${doc.id}/meta`, 'PATCH', { unitId: currentUnit.id });
    assert.equal(rebound.unitId, currentUnit.id);
    assert.equal((await request(`/documents/${doc.id}/meta`, 'PATCH', { unitId: chineseUnit.item.id })).status, 400);

    /* 向量真的按「资料向量化」那一行建；换模型 = 旧向量全标待重建，重建前检索退回关键词不报错 */
    assert.equal(unbound.embed.canEmbed, true);
    assert.match(unbound.embed.signature, /fake-embed/);
    assert.ok(unbound.embed.embeddedChunks > 0, '入库时按用途表里的向量模型建了向量');
    assert.equal(unbound.embed.staleDocs, 0);

    const embedSwap = await json<any>('/settings/roles/embed', 'PUT', { model: 'fake-embed-v2' });
    assert.equal(embedSwap.item.state, 'saved', '改了向量配置就退回「已保存 · 未试跑」');
    assert.ok(embedSwap.item.pendingReindex >= 1, '旧向量与新模型不可比，界面要报出待重建份数');
    const staleLib = await json<any>(`/children/${child.id}/library`);
    assert.equal(staleLib.embed.staleDocs, 1);
    assert.equal(staleLib.embed.canEmbed, true, '待重建期间功能不断，只是找得不准');
    const embedRetest = await json<any>('/settings/roles/embed/test', 'POST', {});
    assert.equal(embedRetest.item.state, 'warn');
    assert.equal(embedRetest.item.stateLabel, '可用 · 待重建');

    const reindex = await json<any>(`/children/${child.id}/library/reindex`, 'POST', { subject: '数学' });
    assert.equal(reindex.count, 1);
    for (let i = 0; i < 200; i += 1) {
      const again = await json<any>(`/children/${child.id}/library`);
      if (again.embed.staleDocs === 0 && again.materials[0].status === 'ready') break;
      await wait(50);
    }
    const rebuilt = await json<any>(`/children/${child.id}/library`);
    assert.equal(rebuilt.materials[0].status, 'ready', `${output}`);
    assert.equal(rebuilt.embed.staleDocs, 0, '重建完就不该再挂着待重建');
    assert.match(rebuilt.embed.signature, /fake-embed-v2/);
    assert.equal((await json<any>('/settings/roles')).items.find((item: any) => item.role === 'embed').state, 'ok');
    await json('/settings/roles/embed', 'PUT', { model: 'fake-embed' });

    /* ================= 4. 练习中心与按进度出题 ================= */

    const center = await json<any>(`/children/${child.id}/practice-center`);
    assert.equal(center.capabilities.practiceReady, true);
    const mathCenter = center.subjects.find((item: any) => item.name === '数学');
    assert.equal(mathCenter.source, 'textbook');
    assert.equal(mathCenter.unitCount, 5);
    assert.equal(mathCenter.current.name, '11~20各数的认识');
    assert.equal(mathCenter.doneCount, 1, '练习中心要带出家长标过的已学完数量');
    assert.equal(mathCenter.recentPractices.length, 0);
    assert.deepEqual(center.options.scopes.map((item: any) => item.value), ['mix', 'now', 'mistake', 'weak', 'special', 'pages']);
    assert.deepEqual(
      center.options.types.filter((item: any) => item.default).map((item: any) => item.value),
      ['choice', 'multi', 'fill', 'judge', 'match'],
      '默认勾能自动判分的题型；简答要家长判，默认不勾',
    );
    assert.deepEqual(center.options.counts.map((item: any) => item.value), [5, 8, 12]);
    assert.match(center.options.counts[0].minutes, /约 8 分钟/);
    assert.deepEqual(center.options.custom, { min: 1, max: 60, default: 5 });
    assert.deepEqual(center.options.difficulties.map((item: any) => item.value), [1, 2, 3]);
    assert.deepEqual(center.options.difficulties.map((item: any) => item.label), ['基础', '进阶', '挑战']);
    assert.equal(center.options.difficultyDefault, 2);

    const noMistakes = await request(`/children/${child.id}/practices/generate`, 'POST', { subject: '数学', scope: 'mistake' });
    assert.equal(noMistakes.status, 400);
    assert.match((await noMistakes.json()).error, /没订正过的题/);

    const noWeakness = await request(`/children/${child.id}/practices/generate`, 'POST', { subject: '数学', scope: 'weak' });
    assert.equal(noWeakness.status, 400);
    const emptySpecial = await request(`/children/${child.id}/practices/generate`, 'POST', { subject: '数学', scope: 'special' });
    assert.equal(emptySpecial.status, 400);
    const wrongSubjectUnit = await request(`/children/${child.id}/practices/generate`, 'POST', {
      subject: '数学', scope: 'special', unitIds: [chineseUnit.item.id],
    });
    assert.equal(wrongSubjectUnit.status, 400);
    const verifyBefore = verifyPrompts.length;
    const fastStart = practicePrompts.length;
    const practice = await json<any>(`/children/${child.id}/practices/generate`, 'POST', {
      subject: '数学',
      scope: 'now',
      count: 5,
      types: ['choice', 'fill', 'judge', 'short'],
    });
    assert.equal(practice.total, 5);
    assert.equal(practice.scope, 'now');
    assert.equal(practice.scopeLabel, '当前在学习的');
    assert.deepEqual(practice.typeSummary, { choice: 2, fill: 1, judge: 1, short: 1 });
    assert.deepEqual(practice.units.map((u: any) => u.name), ['11~20各数的认识']);
    assert.ok(practice.questions.every((q: any) => q.unitId === currentUnit.id), '范围只圈当前在学单元');
    assert.equal(practice.questions[4].type, 'short');
    assert.equal(verifyPrompts.length, verifyBefore, '快速路径（≤20 题）跳过模型复核，保证 5 秒交付');
    assert.equal(practice.pending, 0);
    assert.equal(practice.difficulty, 2, '没传难度默认进阶');
    assert.equal(practice.difficultyLabel, '进阶');
    assert.match(practicePrompt, /难度：进阶/);
    assert.match(practicePrompt, /范围依据：人教版 一年级上册 · 数学 · 家长已确认/);
    assert.match(practicePrompt, /当前在学：11~20各数的认识/);
    assert.ok(
      practicePrompts.slice(fastStart).some((prompt) => /1\) 单选题/.test(prompt)),
      '题型清单从单选题开头（并行片按窗口轮转题型）',
    );
    assert.match(practicePrompt, /11\. 学科要求：/);
    assert.match(practicePrompt, /数感/, '数学要养数感');
    assert.match(practicePrompt, /比较大小/, '一年级数学要出比较大小');
    assert.match(practicePrompt, /\[">", "<", "="\]/, '比较大小按单选 > < = 出，孩子点选不敲符号');
    assert.match(practicePrompt, /说理题/, '开了简答就让数学出说理题');

    const recoveryStart = practicePrompts.length;
    malformedPracticeOnce = true;
    const recovered = await json<any>(`/children/${child.id}/practices/generate`, 'POST', {
      subject: '数学', scope: 'now', count: 5,
    });
    assert.equal(recovered.total, 5, '并行片里有一片格式异常时仍能交付有效题目');
    assert.ok(
      practicePrompts.slice(recoveryStart).every((prompt) => /一共 5 题/.test(prompt)),
      '5 题最多两路首轮并发，单路可交付整组',
    );
    await json(`/children/${child.id}/practices/${recovered.id}`, 'DELETE');

    simulateShortFirstWave = true;
    const rescueStart = practicePrompts.length;
    const rescued = await json<any>(`/children/${child.id}/practices/generate`, 'POST', {
      subject: '数学', scope: 'special', unitIds: [currentUnit.id], count: 5,
    });
    simulateShortFirstWave = false;
    assert.equal(rescued.total, 5);
    assert.ok(practicePrompts.slice(rescueStart).some((prompt) => /一共 3 题/.test(prompt)), '首波少两题时只按缺口补题');
    await json(`/children/${child.id}/practices/${rescued.id}`, 'DELETE');

    const warmInput = { subject: '数学', scope: 'now', count: 5 };
    const beforeWarm = (await json<any>(`/children/${child.id}/practices`)).items.length;
    await json(`/children/${child.id}/practices/prepare`, 'POST', warmInput);
    assert.equal((await json<any>(`/children/${child.id}/practices`)).items.length, beforeWarm);
    const callsAfterWarm = practicePrompts.length;
    const warmed = await json<any>(`/children/${child.id}/practices/generate`, 'POST', warmInput);
    assert.equal(warmed.total, 5);
    assert.equal(practicePrompts.length, callsAfterWarm, '预备题组命中时不得再调用出题模型');
    await json(`/children/${child.id}/practices/${warmed.id}`, 'DELETE');

    exactCountRound = 0;
    const twentyInput = { subject: '数学', scope: 'now', count: 20, types: ['choice'] };
    await json(`/children/${child.id}/practices/prepare`, 'POST', twentyInput);
    const prepareCalls = exactCountRound;
    assert.ok(prepareCalls >= 2 && prepareCalls <= 5, `20 题首波最多 5 路，实际 ${prepareCalls} 次`);
    const twenty = await json<any>(`/children/${child.id}/practices/generate`, 'POST', twentyInput);
    assert.equal(twenty.total, 20, '两片合起来 20 个不同题面，凑满 20 道就收');
    assert.equal(exactCountRound, prepareCalls, '点击时复用已校验题组，不再请求模型');
    exactCountRound = undefined;
    await json(`/children/${child.id}/practices/${twenty.id}`, 'DELETE');

    /* 模型重复返回同一批题时，保存去重后的题目并标注目标题量。 */
    const sevenStart = practicePrompts.length;
    const seven = await request(`/children/${child.id}/practices/generate`, 'POST', {
      subject: '数学',
      scope: 'now',
      count: 7,
      types: ['choice'],
    });
    assert.ok(
      practicePrompts.slice(sevenStart).some((prompt) => /一共 5 题/.test(prompt)),
      '首波最多每路 5 题，去重后仍须满足完整题量',
    );
    assert.equal(seven.status, 201);
    const partial = await seven.json();
    assert.equal(partial.requestedTotal, 7);
    assert.equal(partial.total, 5);
    const listWithPartial = await json<any>(`/children/${child.id}/practice-center`);
    assert.equal(listWithPartial.unfinishedPractices.find((item: any) => item.id === partial.id)?.remaining, 5);
    await json(`/children/${child.id}/practices/${partial.id}/answer`, 'POST', { index: 0, answer: '15' });
    const listAfterAnswer = await json<any>(`/children/${child.id}/practice-center`);
    assert.equal(listAfterAnswer.unfinishedPractices.find((item: any) => item.id === partial.id)?.remaining, 4);
    await json(`/children/${child.id}/practices/${partial.id}/finish`, 'POST', {});
    const listAfterFinish = await json<any>(`/children/${child.id}/practice-center`);
    assert.ok(listAfterFinish.unfinishedPractices.every((item: any) => item.id !== partial.id));
    await json(`/children/${child.id}/practices/${partial.id}`, 'DELETE');

    const backgroundInput = { subject: '数学', scope: 'now', count: 7, types: ['choice'], difficulty: 1 };
    simulateBackgroundPartial = true;
    const deferred = await request(`/children/${child.id}/practices/generate`, 'POST', backgroundInput);
    assert.equal(deferred.status, 409);
    assert.match((await deferred.json()).error, /自动保存/);
    let savedInBackground;
    for (let check = 0; check < 40 && !savedInBackground; check += 1) {
      await wait(100);
      const nextCenter = await json<any>(`/children/${child.id}/practice-center`);
      savedInBackground = nextCenter.unfinishedPractices.find((item: any) => item.requestedTotal === 7);
    }
    simulateBackgroundPartial = false;
    assert.equal(savedInBackground?.remaining, 3, '响应超时后自动落库，不用再次请求生成');
    const fromRetry = await json<any>(`/children/${child.id}/practices/generate`, 'POST', backgroundInput);
    assert.equal(fromRetry.id, savedInBackground.id, '重复领取复用同一份练习');
    await json(`/children/${child.id}/practices/${fromRetry.id}`, 'DELETE');
    const tooManyStart = practicePrompts.length;
    const tooMany = await request(`/children/${child.id}/practices/generate`, 'POST', {
      subject: '数学',
      scope: 'now',
      count: 99,
      types: ['choice'],
    });
    assert.ok(practicePrompts.slice(tooManyStart).some((prompt) => /一共 4 题/.test(prompt)), '超过上限按 60 题，分批出题每批最多 4 题');
    assert.equal(tooMany.status, 201);
    const partialLarge = await tooMany.json();
    assert.equal(partialLarge.requestedTotal, 60);
    assert.equal(partialLarge.total, 5);
    await json(`/children/${child.id}/practices/${partialLarge.id}`, 'DELETE');
    assert.ok(verifyPrompts.length >= 1, '大套题（>20）仍交给模型复核');
    assert.match(verifyPrompts[0], /待复核的题/);
    const tooFew = await json<any>(`/children/${child.id}/practices/generate`, 'POST', {
      subject: '数学',
      scope: 'now',
      count: 0,
      types: ['choice'],
    });
    assert.ok(practicePrompts.some((prompt) => /一共 1 题/.test(prompt)), '小于下限按 1 题');
    assert.equal(tooFew.total, 1);
    /* 难度等级：越级请求夹到 1~3，等级要原样进提示词并跟着练习存下来 */
    const challenge = await json<any>(`/children/${child.id}/practices/generate`, 'POST', {
      subject: '数学',
      scope: 'now',
      count: 2,
      types: ['choice'],
      difficulty: 3,
    });
    assert.equal(challenge.difficulty, 3);
    assert.equal(challenge.difficultyLabel, '挑战');
    assert.ok(practicePrompts.some((prompt) => /难度：挑战/.test(prompt)), '难度等级进提示词');
    const clamped = await json<any>(`/children/${child.id}/practices/generate`, 'POST', {
      subject: '数学',
      scope: 'now',
      count: 1,
      types: ['choice'],
      difficulty: 99,
      popup: true,
    });
    assert.equal(clamped.difficulty, 3, '超过 3 按挑战算');
    /* 弹窗作答配置跟着练习走：传了就存，没传默认页面作答 */
    assert.equal(clamped.popup, true, '弹窗配置跟着练习存下来');
    assert.equal(challenge.popup, false, '没传 popup 时默认页面作答');
    for (const extra of [tooFew, challenge, clamped]) {
      await request(`/children/${child.id}/practices/${extra.id}`, 'DELETE');
    }

    const special = await json<any>(`/children/${child.id}/practices/generate`, 'POST', {
      subject: '数学', scope: 'special', count: 2, types: ['choice'],
      unitIds: [currentUnit.id], knowledge: '20以内进位加法',
    });
    assert.equal(special.scope, 'special');
    assert.equal(special.unitId, currentUnit.id);
    const specialPrompt = practicePrompts[practicePrompts.length - 1];
    assert.match(specialPrompt, /【指定知识点】20以内进位加法/);
    assert.doesNotMatch(specialPrompt.split('【最近练过')[0], /准备课：数一数/);
    await json(`/children/${child.id}/practices/${special.id}`, 'DELETE');

    /* 学科口子：语文有简答题就出仿写（先给例句再照样子写），考表达不考背默 */
    const chinese = await json<any>(`/children/${child.id}/practices/generate`, 'POST', {
      subject: '语文',
      scope: 'now',
      count: 2,
      types: ['choice', 'short'],
      unitIds: [chineseUnit.item.id],
    });
    assert.equal(chinese.total, 2);
    const chinesePrompt = practicePrompts[practicePrompts.length - 1];
    assert.match(chinesePrompt, /11\. 学科要求：/);
    assert.match(chinesePrompt, /表达/, '语文要养表达');
    assert.match(chinesePrompt, /仿写/, '有简答题就优先出仿写');
    assert.match(chinesePrompt, /例：/, '仿写要先给例句');
    await json(`/children/${child.id}/practices/${chinese.id}`, 'DELETE');

    /* 作答：对 1、错 1、跳过 1、判断对 1、简答家长判错 1 → 掌握度 = 50 − 2×2 = 46 */
    const first = await json<any>(`/children/${child.id}/practices/${practice.id}/answer`, 'POST', { index: 0, answer: '15' });
    assert.equal(first.correct, true);
    assert.equal(first.progress.answered, 1);
    const second = await json<any>(`/children/${child.id}/practices/${practice.id}/answer`, 'POST', { index: 1, answer: '15' });
    assert.equal(second.correct, false);
    assert.match(second.answer, /13/);
    const skipped = await json<any>(`/children/${child.id}/practices/${practice.id}/skip`, 'POST', { index: 2 });
    assert.equal(skipped.progress.skipped, 1);
    assert.equal((await json<any>(`/children/${child.id}/mistakes`)).items.length, 1, '跳过的题不进错题本');
    const short = await json<any>(`/children/${child.id}/practices/${practice.id}/answer`, 'POST', {
      index: 4,
      answer: '先算 8+2 再加 3',
    });
    assert.equal(short.pending, true, '简答题不自动判分');
    assert.equal((await json<any>(`/children/${child.id}/practices/${practice.id}`)).pending, 1);
    const gradedWrong = await json<any>(`/children/${child.id}/practices/${practice.id}/grade`, 'POST', {
      index: 4,
      correct: false,
    });
    assert.equal(gradedWrong.correct, false);
    assert.equal(gradedWrong.progress.finished, false, '还有一题没作答');
    const judgeRight = await json<any>(`/children/${child.id}/practices/${practice.id}/answer`, 'POST', { index: 3, answer: '正确' });
    assert.equal(judgeRight.correct, true);
    assert.equal(judgeRight.progress.finished, true);
    assert.equal(judgeRight.progress.correct, 2);
    assert.equal(judgeRight.progress.skipped, 1);
    assert.equal((await request(`/children/${child.id}/practices/${practice.id}/grade`, 'POST', { index: 0, correct: true })).status, 400);

    const book = await json<any>(`/children/${child.id}/mistakes`);
    assert.equal(book.stats.unresolved, 2);
    assert.ok(book.items.every((item: any) => item.unitName === '11~20各数的认识'), '错题自动带上出题时的单元');
    assert.equal(book.units[0].unresolved, 2);
    assert.equal(book.units[0].unitName, '11~20各数的认识');

    const afterPractice = await json<any>(`/children/${child.id}/subjects/数学/units`);
    const practiced = afterPractice.items.find((item: any) => item.id === currentUnit.id);
    assert.equal(practiced.attempts, 1);
    assert.equal(practiced.mastery, 46, '最近 20 题正确率 50%，扣掉 2 道未订正错题各 2 个百分点');
    assert.equal(practiced.state, 'now', '在学单元不被掌握度改走状态');
    assert.equal(practiced.openMistakes, 2);
    assert.equal(afterPractice.weakest.name, '11~20各数的认识', '练过又没掌握的就是薄弱点');
    assert.equal(afterPractice.weakest.mastery, 46);
    assert.equal(afterPractice.mastered, 0);
    assert.equal(afterPractice.avgMastery, 46);

    /* 再确认一次目录（家长补了一个单元）：同名单元的记录必须留着 */
    const reapply = await json<any>(`/children/${child.id}/subjects/数学/units/apply`, 'POST', {
      items: [...picked, { name: '整理与复习' }],
      current: '11~20各数的认识',
      sourceLabel: scan.sourceLabel,
    });
    assert.equal(reapply.added, 1);
    assert.equal(reapply.kept, 5);
    assert.equal(reapply.removed, 0);
    const keptUnit = reapply.overview.items.find((item: any) => item.id === currentUnit.id);
    assert.equal(keptUnit.attempts, 1, '重新识别目录不能把练过的记录清掉');
    assert.equal(keptUnit.mastery, 46);

    /* 已学完 + 正在学混合复习 + 提前交卷：没判的题按跳过记账，交卷才算「练过一组」 */
    const mixPractice = await json<any>(`/children/${child.id}/practices/generate`, 'POST', {
      subject: '数学',
      scope: 'mix',
      count: 5,
    });
    assert.equal(mixPractice.scope, 'mix');
    assert.equal(mixPractice.scopeLabel, '已学完 + 正在学');
    assert.equal(mixPractice.units[0].name, '11~20各数的认识', '混合范围里在学排最前');
    assert.match(practicePrompt, /准备课：数一数（已学完）/, '家长标过已学完的单元进复习范围');
    assert.match(practicePrompt, /标「已学完」的单元出复习/, '提示词要区分复习题与新题');
    assert.equal(mixPractice.finished, false);
    const submitted = await json<any>(`/children/${child.id}/practices/${mixPractice.id}/finish`, 'POST', {});
    assert.equal(submitted.finished, true);
    assert.equal(submitted.skipped, submitted.total, '没作答的题按跳过记账，不进错题本');
    assert.equal((await json<any>(`/children/${child.id}/mistakes`)).stats.unresolved, 2);
    const afterMix = await json<any>(`/children/${child.id}/subjects/数学/units`);
    const mixed = afterMix.items.find((item: any) => item.id === currentUnit.id);
    assert.equal(mixed.attempts, 2, '错题订正那一组没交卷，不占练过的次数');
    assert.equal(mixed.mastery, 46, '全是跳过的样本不进掌握度');

    /* 错题订正范围：只练没订正的题，出题用的是在学单元 */
    const fixPractice = await json<any>(`/children/${child.id}/practices/generate`, 'POST', {
      subject: '数学',
      scope: 'mistake',
      count: 5,
    });
    assert.equal(fixPractice.scope, 'mistake');
    assert.equal(fixPractice.scopeLabel, '订正错题');
    assert.equal(fixPractice.total, 2, '只重做两道待订正原题');

    /* 没做完就删掉的练习不动「练过几组」；已交卷的那份删掉才当场回退 */
    await json(`/children/${child.id}/practices/${fixPractice.id}`, 'DELETE');
    assert.equal((await request(`/children/${child.id}/practices/${fixPractice.id}`)).status, 404);
    assert.equal((await json<any>(`/children/${child.id}/subjects/数学/units`)).items.find((i: any) => i.id === currentUnit.id).attempts, 2);
    await json(`/children/${child.id}/practices/${mixPractice.id}`, 'DELETE');
    const afterDelete = await json<any>(`/children/${child.id}/subjects/数学/units`);
    const rolledBack = afterDelete.items.find((item: any) => item.id === currentUnit.id);
    assert.equal(rolledBack.attempts, 1);
    assert.equal(rolledBack.mastery, 46);
    assert.equal(afterDelete.items.find((item: any) => item.name === '整理与复习').state, 'todo');

    /* ============ 4b. 单元改名 / 设在学 / 排序 / 删除 + 家长手输错题 ============ */

    const clock = afterDelete.items.find((item: any) => item.name === '认识钟表');
    const renamedUnit = await json<any>(`/children/${child.id}/units/${clock.id}`, 'PATCH', { name: '认识钟表与时间' });
    assert.equal(renamedUnit.item.name, '认识钟表与时间');
    assert.equal(renamedUnit.overview.items.filter((item: any) => item.state === 'now').length, 1, '改名不动在学');
    assert.equal(
      (await request(`/children/${child.id}/units/${clock.id}`, 'PATCH', { name: '11~20各数的认识' })).status,
      409,
      '同一科里单元名不能撞车',
    );
    assert.equal((await request(`/children/${child.id}/units/${clock.id}`, 'PATCH', {})).status, 400);
    assert.equal((await request(`/children/${child.id}/units/not-a-unit`, 'PATCH', { name: '随便' })).status, 404);

    /* 把「在学」挪到别的单元：一个学科同时只有一个在学，原来那个按掌握度归回薄弱 */
    const setNow = await json<any>(`/children/${child.id}/units/${clock.id}`, 'PATCH', { current: true });
    assert.deepEqual(
      setNow.overview.items.filter((item: any) => item.state === 'now').map((item: any) => item.name),
      ['认识钟表与时间'],
    );
    assert.equal(setNow.overview.items.find((item: any) => item.id === currentUnit.id).state, 'weak');

    /* 把正在学的单元标成已学完：在学自动顺延下一课；取消已学完不丢任何练习记录 */
    const clockDone = await json<any>(`/children/${child.id}/units/${clock.id}`, 'PATCH', { done: true });
    assert.equal(clockDone.item.done, true);
    assert.ok(clockDone.advancedTo, '在学单元标学完要顺延到下一课');
    assert.equal(clockDone.overview.current.name, clockDone.advancedTo);
    assert.notEqual(clockDone.overview.current.id, clock.id);
    assert.equal(clockDone.overview.doneCount, 2);
    const undoDone = await json<any>(`/children/${child.id}/units/${readyUnit.id}`, 'PATCH', { done: false });
    assert.equal(undoDone.item.done, false);
    assert.equal(undoDone.overview.doneCount, 1, '取消已学完不动掌握度与练习次数');
    await json(`/children/${child.id}/units/${readyUnit.id}`, 'PATCH', { done: true });

    const reversed = [...setNow.overview.items].reverse();
    const subtractUnit = await json<any>(`/children/${child.id}/subjects/数学/units`, 'POST', { name: '20以内减法' });
    const callsBeforeMixedDrill = practicePrompts.length;
    const mixedDrill = await json<any>(`/children/${child.id}/practices/generate`, 'POST', {
      subject: '数学', scope: 'special', unitIds: [subtractUnit.item.id], knowledge: '20以内的进位加法', count: 5,
    });
    assert.equal(mixedDrill.total, 5);
    assert.equal(practicePrompts.length, callsBeforeMixedDrill, '这个组合直接生成，无需等待模型');
    assert.ok(mixedDrill.questions.some((item: any) => item.unitId === subtractUnit.item.id));
    assert.ok(mixedDrill.questions.some((item: any) => item.knowledge === '20以内的进位加法'));
    await json(`/children/${child.id}/practices/${mixedDrill.id}`, 'DELETE');
    await json(`/children/${child.id}/units/${subtractUnit.item.id}`, 'DELETE');

    const reorderedUnits = await json<any>(`/children/${child.id}/subjects/数学/units/reorder`, 'POST', {
      names: reversed.map((item: any) => item.name),
    });
    assert.deepEqual(reorderedUnits.items.map((item: any) => item.name), reversed.map((item: any) => item.name));
    assert.equal((await request(`/children/${child.id}/subjects/数学/units/reorder`, 'POST', { names: [] })).status, 400);

    /* 删除单元：练习与错题记录留着，只是不再算进出题范围 */
    const doomed = reorderedUnits.items.find((item: any) => item.name === '整理与复习');
    const unitGone = await json<any>(`/children/${child.id}/units/${doomed.id}`, 'DELETE');
    assert.ok(!unitGone.overview.items.some((item: any) => item.id === doomed.id));
    assert.equal(unitGone.overview.total, reorderedUnits.items.length - 1);
    assert.equal((await request(`/children/${child.id}/units/${doomed.id}`, 'DELETE')).status, 404);
    await json(`/children/${child.id}/units/${currentUnit.id}`, 'PATCH', { current: true });

    const manual = await json<any>(`/children/${child.id}/mistakes`, 'POST', {
      subject: '数学',
      knowledge: '20以内进位加法',
      question: '7 + 5 = ?',
      reason: '凑十法没会用',
      unitId: currentUnit.id,
    });
    assert.equal(manual.unitId, currentUnit.id, '家长手输错题也能挂单元');
    assert.equal((await request(`/children/${child.id}/mistakes`, 'POST', { subject: '数学', question: '   ' })).status, 400);
    assert.equal(
      (await request(`/children/${child.id}/mistakes`, 'POST', { subject: '数学', question: '挂错学科', unitId: chineseUnit.item.id }))
        .status,
      400,
      '单元必须和错题的学科一致',
    );

    const manualBook = await json<any>(`/children/${child.id}/mistakes`);
    assert.equal(manualBook.items.find((item: any) => item.id === manual.id).unitName, '11~20各数的认识');
    assert.equal(manualBook.stats.unresolved, 3);
    const openBefore = (await json<any>(`/children/${child.id}/subjects/数学/units`)).items.find(
      (item: any) => item.id === currentUnit.id,
    );
    assert.equal(openBefore.openMistakes, 3);

    await json(`/children/${child.id}/mistakes/${manual.id}`, 'PATCH', { resolved: true });
    const openAfter = (await json<any>(`/children/${child.id}/subjects/数学/units`)).items.find(
      (item: any) => item.id === currentUnit.id,
    );
    assert.equal(openAfter.openMistakes, 2);
    assert.ok(openAfter.mastery > openBefore.mastery, '订正一道错题，扣掉的掌握度当场还回来');

    await json(`/children/${child.id}/mistakes/${manual.id}`, 'DELETE');
    assert.ok(!(await json<any>(`/children/${child.id}/mistakes`)).items.some((item: any) => item.id === manual.id));
    assert.equal((await request(`/children/${child.id}/mistakes/${manual.id}`, 'PATCH', { resolved: true })).status, 404);

    /* 没有教材、或教材是扫描件：按年级骨架显式生成一次，第二次就是 0 */
    const skeletonAgain = await json<any>(`/children/${child.id}/subjects/科学/units/skeleton`, 'POST', {});
    assert.equal(skeletonAgain.count, 4, '科学没有教材，按通用骨架兜底');
    assert.match(skeletonAgain.overview.sourceLabel, /年级常见学习顺序/);
    assert.equal((await json<any>(`/children/${child.id}/subjects/科学/units/skeleton`, 'POST', {})).count, 0);
    assert.equal((await request(`/children/${child.id}/subjects/不存在/units/skeleton`, 'POST', {})).status, 400);

    /* ================= 5. 讲题、拍照、朗读都按用途表走 ================= */

    const askRes = await request(`/children/${child.id}/ask`, 'POST', { subject: '数学', question: '9+6 怎么算' });
    assert.equal(askRes.status, 200, output);
    const sse = await askRes.text();
    assert.match(sse, /"type":"delta"/);
    assert.match(sse, /"type":"done"/);
    const sessions = await json<any>(`/children/${child.id}/sessions`);
    assert.equal(sessions.items[0].subject, '数学');
    const detail = await json<any>(`/children/${child.id}/sessions/${sessions.items[0].id}`);
    assert.ok(detail.messages.some((m: any) => m.role === 'assistant' && m.content.length > 0));

    const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(64)]);
    const visionForm = new FormData();
    visionForm.append('file', new Blob([png]), '作业.png');
    const vision = await json<any>(`/children/${child.id}/photo-ocr`, 'POST', visionForm);
    assert.equal(vision.engine, 'vision', '配了「拍照认题」就走视觉模型');
    assert.equal(vision.status, 'ready');
    assert.equal(vision.text, VISION_TEXT);
    assert.ok(vision.image.url.startsWith('/api/chat/images/'));

    const photoAnswer = await request(`/children/${child.id}/ask`, 'POST', {
      question: '语音补充样题：请重点讲第二题', ocrText: '旧的 OCR 识别内容不应该进入模型',
      imageId: vision.image.id, photoBank: true,
    });
    assert.equal(photoAnswer.status, 200);
    const photoSse = await photoAnswer.text();
    assert.match(photoSse, /最终答案：第 1 题 15；第 2 题 13。/);
    assert.match(photoSse, /"type":"photo_classification","detectedSubject":"","bankSubject":""/);
    assert.equal(photoCalls.length, 1);
    assert.match(photoCalls[0].text, /语音补充样题：请重点讲第二题/);
    assert.doesNotMatch(photoCalls[0].text, /旧的 OCR 识别内容/);
    assert.equal(photoCalls[0].image, `data:image/png;base64,${png.toString('base64')}`);
    assert.match(photoSse, /"type":"done"/);
    const photoHistory = await json<any>(`/children/${child.id}/sessions?photos=1`);
    assert.equal(photoHistory.items.length, 1, '拍照历史不显示纯文字会话');
    const photoSessionId = photoHistory.items[0].id;
    const savedPhoto = await json<any>(`/children/${child.id}/sessions/${photoSessionId}`);
    assert.ok(savedPhoto.messages.some((row: any) => row.role === 'user' && row.imageId === vision.image.id));
    const original = await request(`/chat/images/${vision.image.id}`);
    assert.equal(original.status, 200);
    assert.deepEqual(Buffer.from(await original.arrayBuffer()), png, '历史能取回上传的原始图像字节');
    const photoDb = new Database(path.join(dir, 'app.db'));
    const bankDocuments = () => photoDb.prepare("SELECT id FROM documents WHERE source_type='photo-question'").all() as { id: string }[];
    assert.equal(bankDocuments().length, 0, '学科无法识别时保留讲解，不自动入库');
    const manualBank = await json<any>(`/children/${child.id}/sessions/${photoSessionId}/photo-bank`, 'POST', {
      subject: '科学实验', create: true,
    });
    assert.equal(manualBank.bankSubject, '科学实验');
    assert.equal(bankDocuments().length, 1);
    const repeatedManual = await json<any>(`/children/${child.id}/sessions/${photoSessionId}/photo-bank`, 'POST', {
      subject: '科学实验',
    });
    assert.equal(repeatedManual.bankSubject, '科学实验');
    assert.equal(bankDocuments().length, 1);
    assert.equal((await request(`/children/${child.id}/sessions/${photoSessionId}/photo-bank`, 'POST', {
      subject: '数学',
    })).status, 409);
    await json(`/children/${child.id}/subjects/${encodeURIComponent('科学实验')}`, 'DELETE', { confirm: '科学实验' });
    await json(`/children/${child.id}/sessions/${photoSessionId}`, 'DELETE');
    assert.deepEqual((await json<any>(`/children/${child.id}/sessions?photos=1`)).items, []);

    const storeForm = new FormData();
    storeForm.append('file', new Blob([png]), '原图.png');
    const callsBeforeUpload = photoCalls.length;
    const stored = await json<any>(`/children/${child.id}/photo-ocr?mode=store`, 'POST', storeForm);
    assert.equal(stored.text, '');
    assert.equal(photoCalls.length, callsBeforeUpload);
    const directPhoto = await request(`/children/${child.id}/ask`, 'POST', {
      imageId: stored.image.id, photoBank: true,
    });
    const directSse = await directPhoto.text();
    assert.match(directSse, /最终答案：第 1 题 15；第 2 题 13。/);
    assert.match(directSse, /"type":"photo_classification","detectedSubject":"数学","bankSubject":"数学"/);
    assert.doesNotMatch(directSse, /正在用 OCR/);
    assert.equal(photoCalls.length, callsBeforeUpload + 1);
    const directId = (await json<any>(`/children/${child.id}/sessions?photos=1`)).items[0].id;
    const savedDirect = await json<any>(`/children/${child.id}/sessions/${directId}`);
    assert.equal(savedDirect.messages[0].ocrText, VISION_TEXT);
    await json(`/children/${child.id}/sessions/${directId}`, 'DELETE');
    const photoDoc = bankDocuments()[0];
    assert.ok(photoDoc);
    await json(`/documents/${photoDoc.id}`, 'DELETE');
    photoDb.close();

    await json('/settings/roles/ocr', 'PUT', { apiKey: '__clear__' });
    assert.equal((await json<any>('/children/capabilities')).capabilities.visionOcr, false);
    const tesseractForm = new FormData();
    tesseractForm.append('file', new Blob([png]), '作业2.png');
    const fallback = await json<any>(`/children/${child.id}/photo-ocr`, 'POST', tesseractForm);
    assert.equal(fallback.engine, 'tesseract', '缺配退回本机识别，功能不消失');
    assert.ok(['ready', 'empty'].includes(fallback.status));
    await json('/settings/roles/ocr', 'PUT', { apiKey: 'fixture-key', model: 'fake-vl' });

    const audio = await request(`/children/${child.id}/tts`, 'POST', { text: '春眠不觉晓' });
    assert.equal(audio.status, 200, output);
    assert.equal(audio.headers.get('content-type'), 'audio/mpeg');
    assert.ok((await audio.arrayBuffer()).byteLength >= 200);
    await json('/settings/roles/tts', 'PUT', { apiKey: '__clear__' });
    const ttsOff = await request(`/children/${child.id}/tts`, 'POST', { text: '春眠不觉晓' });
    assert.equal(ttsOff.status, 400);
    assert.match((await ttsOff.json()).error, /朗读发音|浏览器语音/);

    /* ============ 5b. 源资料逐页打标与按页出题 ============ */

    // 文本上传的材料只有 1 页占位；多页与低质量页要真实 PDF 才能产生。
    // 这里按 doc_pages 的落库形状直接补几页，逐页预览接口与出题逻辑才是被测对象。
    // 管理员直接落在根库，成员才有 workspaces/<hash>/app.db。
    const pageDb = new Database(path.join(dir, 'app.db'));
    pageDb.pragma('busy_timeout = 5000');
    const insertPage = pageDb.prepare(
      `INSERT OR REPLACE INTO doc_pages (doc_id, page_no, text, chars, quality, status, updated_at)
       VALUES (?, ?, ?, ?, ?, 'todo', datetime('now'))`,
    );
    const seedPage = (no: number, text: string) =>
      insertPage.run(doc.id, no, text, text.length, text.replace(/\s+/g, '').length >= 20 ? 'ok' : 'low');
    seedPage(1, '10 加几就是十几。11 里面有 1 个十和 1 个一，15 里面有 1 个十和 5 个一。');
    seedPage(2, '9 加几，先把另一个数分成 1 和几，9 加 1 凑成 10，再加剩下的数。');
    seedPage(3, '认识钟表：表盘上短针是时针，长针是分针，整点时分针指向 12。');
    seedPage(4, '钟表。');

    const pagesView = await json<any>(`/documents/${doc.id}/pages`);
    assert.equal(pagesView.pages.length, 4);
    assert.deepEqual(pagesView.summary, { total: 4, done: 0, now: 0, todo: 4, low: 1, marked: 0 });
    assert.equal(pagesView.pages[3].quality, 'low', '去掉空白不足 20 字算识别不清');
    assert.match(pagesView.pages[0].textPreview, /10 加几就是十几/);
    assert.equal(pagesView.imageReady, false, '文本材料没有页图，正文摘要照样能标');

    /* 单页打标：已学完 / 学习中；多页可以同时学习中，再点一次取消回没标 */
    const markDone = await json<any>(`/documents/${doc.id}/pages/1`, 'PATCH', { status: 'done' });
    assert.equal(markDone.page.status, 'done');
    assert.equal(markDone.summary.done, 1);
    await json(`/documents/${doc.id}/pages/2`, 'PATCH', { status: 'now' });
    const multiNow = await json<any>(`/documents/${doc.id}/pages/3`, 'PATCH', { status: 'now' });
    assert.equal(multiNow.summary.now, 2, '多页可以同时是学习中');
    const unmask = await json<any>(`/documents/${doc.id}/pages/3`, 'PATCH', { status: 'todo' });
    assert.equal(unmask.summary.now, 1, '再点一次取消回没标');
    await json(`/documents/${doc.id}/pages/4`, 'PATCH', { status: 'done' });
    assert.equal((await request(`/documents/${doc.id}/pages/99`, 'PATCH', { status: 'now' })).status, 404);
    assert.equal((await request(`/documents/${doc.id}/pages/1/image`)).status, 404);

    /* 练习中心带出这科的页进度，界面据此显示「已学完 2 页 · 学习中 1 页」 */
    const pagesCenter = await json<any>(`/children/${child.id}/practice-center`);
    assert.deepEqual(
      pagesCenter.subjects.find((item: any) => item.name === '数学').pages,
      { total: 4, done: 2, now: 1, todo: 1, low: 1, marked: 3 },
    );

    const specialDocuments = pagesCenter.subjects.find((item: any) => item.name === '数学')
      .libraries.flatMap((library: any) => library.documents);
    assert.deepEqual(specialDocuments.find((item: any) => item.id === doc.id).pages, [1, 2, 4]);
    const wrongSubjectSource = await request(`/children/${child.id}/practices/generate`, 'POST', {
      subject: '语文', scope: 'special', sources: [{ documentId: doc.id, page: 1 }],
    });
    assert.equal(wrongSubjectSource.status, 400);
    const unmarkedSource = await request(`/children/${child.id}/practices/generate`, 'POST', {
      subject: '数学', scope: 'special', sources: [{ documentId: doc.id, page: 3 }],
    });
    assert.equal(unmarkedSource.status, 400);

    /* 按页出题：只取已学完 + 学习中页的正文；没标的页不参与，识别不清的页跳过并提示 */
    const byPages = await json<any>(`/children/${child.id}/practices/generate`, 'POST', {
      subject: '数学',
      scope: 'pages',
      count: 5,
    });
    assert.equal(byPages.scope, 'pages');
    assert.equal(byPages.scopeLabel, '按页进度（已学完 + 学习中）');
    assert.equal(byPages.total, 5);
    assert.match(practicePrompt, /【这次只从下面这些页出题（家长标的「已学完 \+ 学习中」页）】/);
    assert.match(practicePrompt, /第 1 页 · 已学完/);
    assert.match(practicePrompt, /第 2 页 · 学习中/);
    assert.doesNotMatch(practicePrompt, /表盘上短针是时针/, '没标的页不参与出题');
    assert.match(byPages.pagesNote, /识别不清已跳过：人教版一年级上册数学 第 4 页/);
    assert.ok(
      byPages.questions.every((item: any) => item.unitId === currentUnit.id),
      '页所属单元排在最前，判分后掌握度回到对应单元',
    );

    /* 后来补标的页立刻跟进；跳过提示只在有低质量页时出现 */
    await json(`/documents/${doc.id}/pages/3`, 'PATCH', { status: 'now' });
    const byPagesAgain = await json<any>(`/children/${child.id}/practices/generate`, 'POST', {
      subject: '数学',
      scope: 'pages',
      count: 5,
    });
    assert.match(practicePrompt, /表盘上短针是时针/, '后来标的页跟着进出题范围');
    assert.match(byPagesAgain.pagesNote, /第 4 页/);

    /* 这两组只是验证出题范围，没交卷就删掉：不留练习记录，不影响后面的统计 */
    await json(`/children/${child.id}/practices/${byPages.id}`, 'DELETE');
    await json(`/children/${child.id}/practices/${byPagesAgain.id}`, 'DELETE');

    /* 批量补标：只动没标的页，家长标过的 now/done 一概不覆盖 */
    const bulkNone = await json<any>(`/documents/${doc.id}/pages`, 'PATCH', { upTo: 4, status: 'done' });
    assert.equal(bulkNone.changed, 0, '全部标过时批量补标什么都不改');
    await json(`/documents/${doc.id}/pages/3`, 'PATCH', { status: 'todo' });
    const bulkOne = await json<any>(`/documents/${doc.id}/pages`, 'PATCH', { upTo: 4, status: 'done' });
    assert.equal(bulkOne.changed, 1, '只补第 3 页这一页没标的');
    assert.equal(bulkOne.summary.done, 3);
    assert.equal(bulkOne.summary.now, 1, '家长标的学习中不被批量补标覆盖');

    /* 标过的页全都识别不清：明确说换几页标或改按单元，不静默换范围 */
    for (const no of [1, 2, 3]) await json(`/documents/${doc.id}/pages/${no}`, 'PATCH', { status: 'todo' });
    const lowOnly = await request(`/children/${child.id}/practices/generate`, 'POST', { subject: '数学', scope: 'pages' });
    assert.equal(lowOnly.status, 400);
    assert.match((await lowOnly.json()).error, /没识别出可用文字/);

    /* 一页都没标（语文从没标过）：给出可操作的下一步 */
    const noMarked = await request(`/children/${child.id}/practices/generate`, 'POST', { subject: '语文', scope: 'pages' });
    assert.equal(noMarked.status, 400);
    assert.match((await noMarked.json()).error, /还没标过「学到哪儿」/);

    /* 恢复现场：后面学科改名要按原样统计资料与练习 */
    await json(`/documents/${doc.id}/pages/1`, 'PATCH', { status: 'done' });
    await json(`/documents/${doc.id}/pages/2`, 'PATCH', { status: 'now' });
    pageDb.close();

    /* ================= 6. 改名 = 全库跟随；删除 = 级联 ================= */

    const renamed = await json<any>(`/children/${child.id}/subjects/数学`, 'PATCH', { to: '奥数' });
    assert.equal(renamed.item.name, '奥数');
    assert.equal((await request(`/children/${child.id}/subjects/奥数`, 'PATCH', { to: '奥数' })).status, 400);
    assert.equal((await request(`/children/${child.id}/subjects/数学`, 'PATCH', { to: '语文' })).status, 404);

    const movedUnits = await json<any>(`/children/${child.id}/subjects/奥数/units`);
    assert.equal(movedUnits.total, 5, '改名后单元进度整科跟过来（删掉的那个不算回来）');
    assert.equal(movedUnits.current.name, '11~20各数的认识');
    assert.equal(movedUnits.items.find((item: any) => item.id === currentUnit.id).attempts, 1);
    assert.equal(movedUnits.doneCount, 2, '家长标的已学完跟着学科改名走');
    assert.equal((await request(`/children/${child.id}/subjects/数学/units`)).status, 400, '旧学科名不再铺一套野单元');
    const movedLibrary = await json<any>(`/children/${child.id}/library`);
    const aoshu = movedLibrary.subjects.find((item: any) => item.subject === '奥数');
    assert.equal(aoshu.count, 1, '资料数按新学科名统计');
    assert.equal(aoshu.unitCount, 5);
    assert.equal(aoshu.currentUnit, '11~20各数的认识', '资料库列表里的「在学」也跟随改名');
    assert.equal(movedLibrary.materials[0].unitName, '11~20各数的认识');
    assert.equal(movedLibrary.materials[0].subject, '奥数');
    assert.ok(!movedLibrary.subjects.some((item: any) => item.subject === '数学'));
    const movedPractices = await json<any>(`/children/${child.id}/practices?subject=奥数`);
    assert.equal(movedPractices.items.length, 1, '历史练习记录的学科名跟着走');
    assert.equal((await json<any>(`/children/${child.id}/sessions`)).items[0].subject, '奥数');
    assert.ok((await json<any>(`/children/${child.id}/report?days=7`)).subjects.some((item: any) => item.subject === '奥数'));
    assert.equal((await json<any>(`/children/${child.id}/subjects`)).items.find((i: any) => i.name === '奥数').unresolvedMistakes, 2);

    const badConfirm = await request(`/children/${child.id}/subjects/奥数`, 'DELETE', { confirm: '数学' });
    assert.equal(badConfirm.status, 400);
    assert.match((await badConfirm.json()).error, /请输入学科名/);
    const removed = await json<any>(`/children/${child.id}/subjects/奥数`, 'DELETE', { confirm: '奥数' });
    assert.equal(removed.removed.materials, 1);
    assert.equal(removed.removed.units, 5);
    assert.equal(removed.removed.mistakes, 2);
    assert.equal(removed.removed.practices, 1);
    assert.ok(removed.kept.tutorSessions >= 1, '讲题会话保留，历史文字不动');
    assert.ok(!removed.items.some((item: any) => item.name === '奥数'));
    assert.deepEqual((await json<any>(`/children/${child.id}/mistakes`)).items, []);
    assert.deepEqual((await json<any>(`/children/${child.id}/practices`)).items, []);
    assert.ok((await json<any>(`/children/${child.id}/library`)).subjects.some((item: any) => item.subject === '奥数') === false);
    assert.equal((await request(`/children/${child.id}/subjects/奥数`, 'DELETE', { confirm: '奥数' })).status, 404);
    assert.ok((await json<any>(`/children/${child.id}/sessions`)).items.length >= 1);

    const emptySubject = await json<any>(`/children/${child.id}/subjects/科学`, 'DELETE', { confirm: '科学' });
    assert.deepEqual(emptySubject.removed, { materials: 0, chunks: 0, units: 4, mistakes: 0, practices: 0, dictLists: 0 }, '只删这一科的单元，别的科不动');
    assert.deepEqual(emptySubject.items.map((item: any) => item.name), ['语文', '英语']);
    assert.equal((await request(`/children/not-a-child/subjects`)).status, 404);

    /* ================= 7. 成员拿不到用途表，也看不到别人的孩子 ================= */

    await json('/settings/accounts', 'PUT', { registrationEnabled: true });
    const member = await request('/auth/register', 'POST', { username: 'kid-member', password: 'kid-member-password' });
    assert.ok(member.ok, output);
    const adminCookie = cookie;
    cookie = member.headers.get('set-cookie')!.split(';')[0];
    assert.equal((await request('/settings/roles')).status, 403);
    const memberCaps = await json<any>('/settings/roles/capabilities');
    assert.equal(memberCaps.capabilities.askReady, true, '孩子侧只需要知道能不能用');
    assert.equal((await request(`/children/${child.id}/subjects`)).status, 404);
    assert.equal((await request(`/children/${child.id}/practice-center`)).status, 404);
    cookie = adminCookie;
    assert.ok((await json<any>('/settings/roles')).items.some((item: any) => item.role === 'tutor' && item.state === 'ok'));
  } finally {
    server.kill('SIGTERM');
    upstream.closeAllConnections();
    await new Promise<void>((r) => upstream.close(() => r()));
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('kid study: role table, subject list and unit-based practice generation', main);
