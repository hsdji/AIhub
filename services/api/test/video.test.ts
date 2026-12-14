import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

/**
 * 知识扩展 + 动画视频端到端。
 * 假上游同时扮演 chat / ModelScope 文生图 / OpenAI 兼容语音合成三个接口，
 * ffmpeg 与 ffprobe 用脚本桩代替，因此本用例能在没装 ffmpeg、没有外网 token 的开发机上
 * 跑完整成片链路；最后再拉起一个「什么都没装」的实例，验证缺 ffmpeg 时任务如实失败。
 */

const EXTENSION_REPLY = JSON.stringify({
  title: '小学奥数拓展',
  items: [
    {
      title: '鸡兔同笼的三种解法',
      summary: '用列表、假设和方程三种方法解同一道鸡兔同笼题。',
      content:
        '## 知识点\n鸡兔同笼已知头数和脚数，求鸡兔各几只。\n## 例题\n笼子里有头 8 个、脚 26 只，问鸡兔各几只？\n## 解析\n假设全是鸡：8×2=16，多出 10 只脚，每把一只鸡换成兔多 2 只脚，所以兔 5 只、鸡 3 只。\n## 迁移练习\n头 10 个、脚 28 只，鸡兔各几只？（答案：鸡 6 只、兔 4 只）',
      difficulty: 3,
      tags: ['奥数', '假设法'],
    },
    {
      title: '植树问题的三种植法',
      summary: '两端都种、一端种、环形种三种情况间隔数与棵数的关系。',
      content:
        '## 知识点\n直线两端都种：棵数 = 间隔数 + 1；环形：棵数 = 间隔数。\n## 例题\n路长 100 米，每隔 10 米种一棵，两端都种要几棵？\n## 解析\n间隔 10 个，两端都种加 1，共 11 棵。\n## 迁移练习\n圆形花坛一圈 60 米，每隔 6 米种一棵，要几棵？（答案：10 棵）',
      difficulty: 2,
      tags: ['奥数', '植树问题'],
    },
  ],
});

const SCRIPT_REPLY = JSON.stringify({
  title: '鸡兔同笼妙解',
  category: '奥数',
  summary: '一句话假设，鸡兔同笼立刻解开。',
  scenes: [
    {
      title: '笼子里的秘密',
      narration: '笼子里有 8 个头、26 只脚，鸡兔各有几只呢？',
      caption: '头 8 个 脚 26 只',
      prompt: '卡通笼子，里面小鸡和兔子，明亮色彩',
    },
    {
      title: '假设全是鸡',
      narration: '先假设全是鸡，8 个头就是 16 只脚，比实际少 10 只。',
      caption: '假设全是鸡',
      prompt: '卡通小鸡排队站立',
    },
    {
      title: '换出一只兔',
      narration: '每把一只鸡换成兔就多两只脚，10 除以 2 等于 5，所以兔 5 只鸡 3 只。',
      caption: '兔 5 只 鸡 3 只',
      prompt: '卡通兔子跳出来',
    },
  ],
});

/** 假 ffmpeg：记录调用参数，并按约定写出产物文件 */
const FAKE_FFMPEG = `#!/bin/sh
for arg in "$@"; do
  if [ "$arg" = "-version" ]; then echo "ffmpeg version fake-6.1 Copyright (c) the fake team"; exit 0; fi
done
if [ -n "$FAKE_FFMPEG_LOG" ]; then
  for arg in "$@"; do printf '%s\\n' "$arg" >> "$FAKE_FFMPEG_LOG"; done
  printf '----\\n' >> "$FAKE_FFMPEG_LOG";
fi
out=""
for arg in "$@"; do out="$arg"; done
case "$out" in
  *.mp4|*.jpg|*.png|*.srt|*.wav|*.mp3) ;;
  *) echo "fake ffmpeg: last argument is not an output file ($out)" >&2; exit 1 ;;
esac
: > "$out"
i=0
while [ $i -lt 120 ]; do printf 'FAKE-CODEC-BYTES-' >> "$out"; i=$((i+1)); done
exit 0
`;

/** 假 ffprobe：固定报 3.25 秒，让旁白时长与成片时长可预测 */
const FAKE_FFPROBE = `#!/bin/sh
if [ "$1" = "-version" ]; then echo "ffprobe version fake-6.1"; exit 0; fi
echo "3.25"
exit 0
`;

/** 在临时目录里递归找同名文件，用来确认产物落盘位置 */
function findFile(root: string, name: string): string | null {
  const stack = [root];
  while (stack.length) {
    const current = stack.pop()!;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.name === name) return full;
    }
  }
  return null;
}

async function main(): Promise<void> {
  const root = path.resolve(__dirname, '../../..');
  const dir = fs.mkdtempSync(path.join(root, 'work/video-test-'));
  const coldDir = fs.mkdtempSync(path.join(root, 'work/video-cold-'));
  const calls: { system: string; user: string }[] = [];
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(900, 7)]);

  const upstream = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', async () => {
      const url = String(req.url || '');
      if (url.startsWith('/v1/images/generations')) {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ task_id: 'fake-task' }));
        return;
      }
      if (url.startsWith('/v1/tasks/')) {
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({ task_status: 'SUCCEED', output_images: [`http://127.0.0.1:${port}/fixture/scene.png`] }),
        );
        return;
      }
      if (url.startsWith('/fixture/scene.png')) {
        res.setHeader('Content-Type', 'image/png');
        res.end(png);
        return;
      }
      if (url.startsWith('/v1/audio/speech')) {
        res.setHeader('Content-Type', 'audio/mpeg');
        res.end(Buffer.alloc(600, 255));
        return;
      }
      let parsed: { messages?: { role?: string; content?: string }[] } | null = null;
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = null;
      }
      const messages = parsed?.messages || [];
      const system = String(messages[0]?.content || '');
      calls.push({ system, user: String(messages[1]?.content || '') });
      const content = system.includes('竞赛教练')
        ? EXTENSION_REPLY
        : system.includes('分镜师')
          ? SCRIPT_REPLY
          : '好的';
      // SLOWMODE 让扩展生成挂住一会儿，用来验证同模块的并发保护
      if (raw.includes('SLOWMODE')) await new Promise((r) => setTimeout(r, 400));
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          choices: [{ message: { content }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 30, completion_tokens: 30 },
        }),
      );
    });
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const port = (upstream.address() as { port: number }).port;

  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const fakeFfmpeg = path.join(bin, 'ffmpeg');
  const fakeFfprobe = path.join(bin, 'ffprobe');
  const fakeFont = path.join(bin, 'cjk-font.ttf');
  fs.writeFileSync(fakeFfmpeg, FAKE_FFMPEG, { mode: 0o755 });
  fs.writeFileSync(fakeFfprobe, FAKE_FFPROBE, { mode: 0o755 });
  fs.writeFileSync(fakeFont, '');
  const ffmpegLog = path.join(dir, 'ffmpeg.log');

  const baseEnv = {
    ...process.env,
    MODELSCOPE_API_TOKEN: 'fixture',
    MODELSCOPE_API_URL: `http://127.0.0.1:${port}`,
    FFMPEG_PATH: fakeFfmpeg,
    FFPROBE_PATH: fakeFfprobe,
    CJK_FONT_PATH: fakeFont,
    FAKE_FFMPEG_LOG: ffmpegLog,
    // 画面走文生图，桩环境不需要浏览器；显式指向不存在的 Chromium 以确认没有偷偷依赖本机
    CHROME_PATH: path.join(dir, 'no-chromium'),
  };
  const server = spawn(process.execPath, ['services/api/dist/index.js'], {
    cwd: root,
    env: { ...baseEnv, DATA_DIR: dir, PORT: '3199' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  server.stderr.on('data', (b) => (output += b));
  server.stdout.on('data', (b) => (output += b));
  const base = 'http://127.0.0.1:3199/api';
  let cookie = '';

  async function send(route: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) {
    return fetch(base + route, {
      method,
      headers: { Cookie: cookie, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }
  const request = (route: string, method = 'GET', body?: unknown) => send(route, method, body);
  /** 不带 Cookie 的请求，用来验证 ?t= 播放令牌 */
  const bare = (route: string, headers: Record<string, string> = {}) => fetch(base + route, { headers });
  async function json<T = any>(route: string, method = 'GET', body?: unknown): Promise<T> {
    const res = await request(route, method, body);
    const value = await res.json().catch(() => null);
    assert.ok(res.ok, `${method} ${route} -> ${res.status}: ${JSON.stringify(value)}\n${output}`);
    return value as T;
  }
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  /** 轮询直到视频进入终态（ready / failed）；两镜成片大约需要十几秒 */
  async function waitVideo(id: string, attempts = 600) {
    let video: any = null;
    for (let i = 0; i < attempts; i += 1) {
      video = (await json<any>(`/videos/${id}`)).video;
      if (video.status === 'ready' || video.status === 'failed') return video;
      await wait(50);
    }
    return video;
  }

  let cold: ReturnType<typeof spawn> | null = null;

  try {
    for (let i = 0; i < 200; i += 1) {
      try {
        if ((await fetch(`${base}/health`)).ok) break;
      } catch {
        /* 等待启动 */
      }
      await wait(50);
    }

    assert.equal((await request('/extensions')).status, 401);
    const setup = await request('/auth/setup', 'POST', { username: 'video-admin', password: 'video-test-password' });
    assert.ok(setup.ok, output);
    cookie = setup.headers.get('set-cookie')!.split(';')[0];
    const sessionToken = cookie.split('=')[1];

    const provider = await json<any>('/settings/providers', 'POST', {
      name: 'Video fixture',
      baseUrl: `http://127.0.0.1:${port}/v1`,
      apiKey: 'fixture',
      chatModel: 'video-test',
    });
    await json(`/settings/providers/${provider.provider.id}/default`, 'POST', {});
    await json('/settings/rag', 'PUT', { mode: 'keyword' });

    const kb = await json<any>('/knowledge-bases', 'POST', { name: '小学数学' });
    await json(`/knowledge-bases/${kb.id}/documents`, 'POST', {
      title: '奥数讲义',
      content:
        '鸡兔同笼问题：已知头数与脚数求鸡兔只数。假设法是先假设全部是鸡，再把多出来的脚数按每只兔多 2 只脚换算成兔子数量。' +
        '植树问题分三种：直线两端都种时棵数等于间隔数加 1，只种一端时棵数等于间隔数，封闭图形一圈棵数等于间隔数。',
    });
    for (let i = 0; i < 100; i += 1) {
      const docs = await json<any>(`/knowledge-bases/${kb.id}/documents`);
      if (docs.items[0]?.status === 'ready') break;
      await wait(50);
    }

    /* ---------------- 知识扩展 ---------------- */
    const options = await json<any>('/extensions');
    assert.deepEqual(options.items, []);
    assert.ok(options.moduleOptions.includes('奥数'));
    assert.ok(options.stages.includes('小学'));
    assert.ok(options.modules.some((m: any) => m.name === '奥数' && m.count === 0));

    assert.equal((await request('/extensions/generate', 'POST', { kbId: 'nope', offline: true })).status, 400);

    const generated = await json<any>('/extensions/generate', 'POST', {
      kbId: kb.id,
      module: '奥数',
      stage: '小学',
      topic: '鸡兔同笼',
      count: 2,
      offline: true,
    });
    assert.equal(generated.items.length, 2);
    assert.equal(generated.title, '小学奥数拓展');
    assert.deepEqual(generated.searched, [], '离线生成不联网');
    const first = generated.items[0];
    assert.equal(first.module, '奥数');
    assert.equal(first.stage, '小学');
    assert.equal(first.kbId, kb.id);
    assert.equal(first.status, 'ready');
    assert.ok(first.noteId, '扩展条目要同步落成笔记');
    assert.ok(first.tags.includes('奥数'));
    const offlineCall = calls[calls.length - 1];
    assert.match(offlineCall.system, /竞赛教练/);
    assert.match(offlineCall.user, /未联网/);
    assert.match(offlineCall.user, /用户知识库中的相关段落/, '要把知识库段落当锚点资料');

    assert.equal((await json<any>('/extensions?kbId=' + kb.id)).items.length, 2);
    assert.equal((await json<any>('/extensions?module=奥数')).items.length, 2);
    assert.equal((await json<any>('/extensions?module=英语拓展')).items.length, 0);
    assert.equal((await json<any>('/extensions?q=植树')).items.length, 1);
    assert.equal((await json<any>('/extensions?stage=初中')).items.length, 0);
    assert.equal((await json<any>('/extensions')).modules.find((m: any) => m.name === '奥数')?.count, 2);

    const detail = await json<any>(`/extensions/${first.id}`);
    assert.equal(detail.item.id, first.id);
    assert.equal(detail.note.id, first.noteId);
    assert.equal(detail.notes.length, 1);
    assert.equal(detail.note.category, '奥数');
    assert.equal(detail.note.source, 'extension');
    assert.equal(detail.note.links[0].targetId, first.id);

    // 笔记侧：扩展自动生成的笔记按模块分类
    assert.equal((await json<any>('/notes?category=奥数')).total, 2);
    assert.equal((await json<any>(`/notes/for/extension/${first.id}`)).items.length, 1);
    assert.ok((await json<any>('/notes/categories')).items.some((item: any) => item.name === '奥数' && item.count === 2));

    const manual = await json<any>('/notes', 'POST', {
      title: '鸡兔同笼口诀',
      content: '假设全是鸡，多出的脚除以 2 就是兔子。',
      category: '口诀',
      links: [{ targetType: 'extension', targetId: first.id }],
    });
    assert.equal(manual.note.links.length, 1);
    assert.equal((await json<any>(`/notes/for/extension/${first.id}`)).items.length, 2);

    /* ---------------- 视频能力与设置 ---------------- */
    const caps = await json<any>('/videos/capabilities');
    assert.equal(caps.ffmpeg.available, true, '桩 ffmpeg 应被识别');
    assert.equal(caps.settings.aspect, '9:16');
    assert.equal(caps.tts.configured, false, '未配置 TTS 时要如实告知');
    assert.match(caps.tts.reason, /语音合成/);

    const savedSettings = await json<any>('/videos/settings', 'PUT', {
      sceneCount: 2,
      sceneSeconds: 5,
      bgmVolume: 0.2,
      aspect: '1:1',
    });
    assert.equal(savedSettings.settings.sceneCount, 2);
    assert.equal(savedSettings.settings.aspect, '1:1', '只改提交的字段，其余保留');
    assert.equal(savedSettings.settings.sceneSeconds, 5);
    // 越界值直接拒绝，不能悄悄落库
    assert.equal((await request('/videos/settings', 'PUT', { sceneCount: 99 })).status, 400);
    assert.equal((await request('/videos/settings', 'PUT', { bgmVolume: 1.5 })).status, 400);

    await json('/videos/settings', 'PUT', {
      aspect: '9:16',
      ttsProviderId: provider.provider.id,
      ttsModel: 'video-test-tts',
      ttsVoice: 'alloy',
    });
    const capsTts = await json<any>('/videos/capabilities');
    assert.equal(capsTts.tts.configured, true);
    assert.equal(capsTts.tts.providerName, 'Video fixture');

    /* ---------------- 成片：脚本 → 画面 → 配音 → 合成 ---------------- */
    fs.rmSync(ffmpegLog, { force: true });
    const job = await json<any>('/videos', 'POST', {
      kbIds: [kb.id],
      topic: '鸡兔同笼假设法',
      title: '鸡兔同笼妙解',
      category: '奥数',
      style: 'cartoon',
      sceneCount: 2,
    });
    assert.equal(job.video.status, 'queued');
    assert.equal(job.video.category, '奥数');
    assert.deepEqual(job.video.kbIds, [kb.id]);
    const done = await waitVideo(job.video.id);
    assert.equal(done.status, 'ready', `生成失败：${done.error}\n${output}`);
    assert.equal(done.stage, '已完成');
    assert.equal(done.progress, 100);
    assert.equal(done.scenes.length, 2, '分镜数要等于要求');
    assert.equal(done.title, '鸡兔同笼妙解');
    assert.equal(done.width, 720);
    assert.equal(done.height, 1280);
    assert.equal(done.durationMs, 3250);
    assert.ok(done.sizeBytes > 0);
    assert.equal(done.hasAudio, true, '有配音轨道时为 true');
    assert.ok(done.transcript.includes('8 个头'));
    done.scenes.forEach((scene: any, index: number) => {
      assert.equal(scene.idx, index + 1);
      assert.ok(scene.frame, '每镜都要有画面');
      assert.ok(scene.audio && scene.hasVoice, '每镜都要有旁白音频');
      assert.equal(scene.seconds, 5, '旁白念完要留 3 秒，且不短于设置的最短秒数');
      assert.ok(scene.caption.length <= 40);
    });

    // 脚本提示词带上了知识库资料与拓展内容
    const scriptCall = calls.filter((call) => call.system.includes('分镜师')).at(-1)!;
    assert.match(scriptCall.user, /【画面比例】9:16/);
    assert.match(scriptCall.user, /奥数讲义/, '要用知识库资料喂脚本');
    assert.match(scriptCall.user, /可延伸的竞赛\/拓展内容/, '知识拓展要进视频脚本');
    assert.match(scriptCall.user, /【每镜解说】/);
    assert.match(scriptCall.user, /停留 3 秒/);

    // 落盘按「分类 / 视频 id」组织
    const stored = findFile(dir, `${done.id}.mp4`);
    assert.ok(stored, '成片要落盘');
    assert.ok(stored!.includes(`${path.sep}videos${path.sep}奥数${path.sep}${done.id}${path.sep}`), stored);
    assert.ok(findFile(dir, 'scene-1.png'), '分镜画面落盘');
    assert.ok(findFile(dir, 'voice-1-1.mp3'), '逐句旁白音频落盘');
    assert.ok(findFile(dir, 'voice-1.wav'), '逐句配音拼成整镜音轨');
    assert.equal(findFile(dir, 'concat.txt'), null, '中间拼接清单用完要清理');
    assert.equal(findFile(dir, 'clip-1.mp4'), null, '中间片段用完要清理');
    const captionText = fs.readFileSync(findFile(dir, 'caption-1.txt')!, 'utf8');
    assert.match(captionText, /笼子里有 8 个头/, '烧进画面的是解说全文，不是短标题');

    // 合成命令：逐句配音拼接 → 逐镜 → 拼接 → 背景音乐淡入淡出 → 封面
    const ffmpegArgs = fs.existsSync(ffmpegLog) ? fs.readFileSync(ffmpegLog, 'utf8').split('\n') : [];
    assert.ok(ffmpegArgs.length > 20, '桩 ffmpeg 应被多次调用');
    assert.ok(ffmpegArgs.some((line) => line.includes('scene-1.png')), '第一镜输入是分镜画面');
    assert.ok(ffmpegArgs.some((line) => line.includes('voice-1.wav')), '第一镜输入是整镜旁白音轨');
    assert.ok(ffmpegArgs.some((line) => line.includes('concat=n=2')), '一句念完接 3 秒静音再拼下一句');
    assert.ok(ffmpegArgs.some((line) => line === 'apad'), '旁白放完后补静音，句尾停留不被裁掉');
    assert.ok(ffmpegArgs.some((line) => line.includes('drawbox=') && line.includes('black@0.55')), '字幕压在深色底板上');
    assert.ok(ffmpegArgs.some((line) => line.includes('concat.txt')), '按清单拼接片段');
    assert.ok(ffmpegArgs.some((line) => line.startsWith('aevalsrc=')), '背景音乐用合成的柔和音垫');
    assert.ok(ffmpegArgs.some((line) => line.includes('afade=t=in')), '背景音乐淡入');
    assert.ok(ffmpegArgs.some((line) => line.includes('afade=t=out')), '背景音乐淡出');
    assert.ok(ffmpegArgs.some((line) => line.includes('volume=0.2')), '音量按设置压低');
    assert.ok(ffmpegArgs.some((line) => line === 'libx264'), '竖屏 h264 编码');
    assert.ok(ffmpegArgs.some((line) => line.endsWith(`${done.id}.jpg`)), '抽一帧做封面');

    /* ---------------- 播放：鉴权、Range、封面、字幕 ---------------- */
    const streamRes = await request(`/videos/${done.id}/stream`);
    assert.equal(streamRes.status, 200);
    assert.equal(streamRes.headers.get('content-type'), 'video/mp4');
    assert.equal(streamRes.headers.get('accept-ranges'), 'bytes');
    const full = Buffer.from(await streamRes.arrayBuffer());
    assert.match(full.toString(), /FAKE-CODEC-BYTES/);

    const ranged = await send(`/videos/${done.id}/stream`, 'GET', undefined, { Range: 'bytes=0-99' });
    assert.equal(ranged.status, 206);
    assert.equal(ranged.headers.get('content-range'), `bytes 0-99/${full.length}`);
    assert.equal((await ranged.arrayBuffer()).byteLength, 100);
    assert.equal((await send(`/videos/${done.id}/stream`, 'GET', undefined, { Range: 'bytes=999999-' })).status, 416);

    const coverRes = await request(`/videos/${done.id}/cover`);
    assert.equal(coverRes.status, 200);
    assert.equal(coverRes.headers.get('content-type'), 'image/jpeg');

    const srt = await (await request(`/videos/${done.id}/caption`)).text();
    assert.match(srt, /1\n00:00:00,000 --> 00:00:05,000\n/);
    assert.match(srt, /2\n00:00:05,000 --> 00:00:10,000\n/);
    assert.match(srt, /假设全是鸡/);

    // APP 播放器不方便带 Cookie：只读媒体路径允许 ?t=
    assert.equal((await bare(`/videos/${done.id}/stream?t=${sessionToken}`)).status, 200);
    assert.equal((await bare(`/videos/${done.id}/cover?t=${sessionToken}`)).status, 200);
    assert.equal((await bare(`/videos/${done.id}/caption?t=${sessionToken}`)).status, 200);
    assert.equal((await bare(`/videos/${done.id}/stream`)).status, 401);
    assert.equal((await bare(`/videos/${done.id}/stream?t=short`)).status, 401);
    assert.equal((await bare(`/videos?t=${sessionToken}`)).status, 401, '列表等非媒体接口不接受 ?t=');

    /* ---------------- 错题 / 拓展 一键讲解 ---------------- */
    const mistake = await json<any>('/mistakes', 'POST', {
      kbId: kb.id,
      subject: '数学',
      topic: '鸡兔同笼',
      question: '头 8 个脚 26 只，鸡兔各几只？',
      studentAnswer: '鸡 5 兔 3',
      answer: '鸡 3 兔 5',
      analysis: '假设全是鸡，多出的脚除以 2 是兔子数',
    });
    const explain = await json<any>('/videos/explain', 'POST', { mistakeId: mistake.mistake.id });
    assert.equal(explain.video.source, 'kb');
    assert.equal(explain.video.category, '错题讲解');
    assert.match(explain.video.topic, /鸡兔同笼/);
    const explainDone = await waitVideo(explain.video.id);
    assert.equal(explainDone.status, 'ready', `错题讲解失败：${explainDone.error}\n${output}`);
    assert.equal(explainDone.scenes.length, 2);

    const extVideo = await json<any>('/videos/explain', 'POST', { extensionId: first.id });
    assert.equal(extVideo.video.category, '知识拓展');
    assert.match(extVideo.video.topic, /奥数拓展：鸡兔同笼的三种解法/);
    assert.equal((await waitVideo(extVideo.video.id)).status, 'ready');

    assert.equal((await request('/videos/explain', 'POST', {})).status, 400);
    assert.equal((await request('/videos/explain', 'POST', { mistakeId: 'nope' })).status, 404);
    assert.equal((await request('/videos', 'POST', { sceneCount: 2 })).status, 400, '既没有知识库也没有主题');
    assert.equal((await request(`/videos/${done.id}/event`, 'POST', { kind: 'share' })).status, 400);
    assert.equal((await request(`/videos/${done.id}/retry`, 'POST', {})).status, 409, '成片不能重试');

    /* ---------------- 外部视频：收藏、推荐流、播放事件 ---------------- */
    assert.equal((await request('/videos/external', 'POST', { url: 'ftp://example.com/a' })).status, 400);
    const external = await json<any>('/videos/external', 'POST', {
      url: 'https://example.com/watch/chicken-rabbit',
      title: '名师讲鸡兔同笼',
      category: '网络视频',
      kbIds: [kb.id],
      topic: '鸡兔同笼',
      summary: '外部来源的讲解视频',
    });
    assert.equal(external.video.status, 'ready');
    assert.equal(external.video.style, 'external');
    assert.equal(external.video.externalUrl, 'https://example.com/watch/chicken-rabbit');

    const again = await json<any>('/videos/external', 'POST', { url: 'https://example.com/watch/chicken-rabbit' });
    assert.equal(again.video.id, external.video.id, '同一链接只收藏一次');

    for (const kind of ['stream', 'cover', 'caption'] as const) {
      const res = await request(`/videos/${external.video.id}/${kind}`);
      assert.equal(res.status, 400, kind);
      assert.match(((await res.json()) as any).error, /网络/);
    }

    await json(`/videos/${external.video.id}/event`, 'POST', { kind: 'play' });
    await json(`/videos/${external.video.id}/event`, 'POST', { kind: 'like' });
    const counted = (await json<any>(`/videos/${external.video.id}`)).video;
    assert.equal(counted.viewCount, 1);
    assert.equal(counted.likeCount, 1);

    const videoNote = await json<any>('/notes', 'POST', {
      title: '这节网课的板书整理',
      content: '先列表，再假设，最后验算。',
      category: '网络视频',
      links: [{ targetType: 'video', targetId: external.video.id }],
    });
    assert.equal((await json<any>(`/notes/for/video/${external.video.id}`)).items.length, 1);

    // 自制动画 + 收藏视频一起进推荐流
    const feed = await json<any>('/videos/feed?limit=8');
    assert.equal(feed.items.length, 4);
    assert.ok(feed.items.every((item: any) => item.status === 'ready'), '推荐流只给成片');
    assert.ok(feed.items.some((item: any) => item.id === external.video.id));
    assert.ok(feed.items.some((item: any) => item.id === done.id));
    assert.equal(feed.nextCursor, -1);
    assert.equal((await json<any>('/videos/feed?category=奥数')).items.length, 1);
    assert.equal((await json<any>('/videos/feed?limit=2&cursor=2')).items.length, 2);

    const list = await json<any>('/videos?status=all');
    assert.equal(list.items.length, 4, '1 个自制 + 2 个一键讲解 + 1 个收藏');
    assert.equal((await json<any>('/videos?status=ready')).items.length, 4);
    assert.equal((await json<any>(`/videos?kbId=${kb.id}`)).items.length, 4);
    assert.equal((await json<any>('/videos?category=奥数')).items.length, 1);
    assert.deepEqual(
      list.categories.map((c: any) => c.name).sort(),
      ['奥数', '知识拓展', '网络视频', '错题讲解'],
    );

    // 联网搜索讲解视频：无网络时返回空列表 + 原因，不能把请求打成 5xx
    const search = await json<any>('/videos/search?q=%E9%B8%A1%E5%85%94%E5%90%8C%E7%AC%BC');
    assert.ok(Array.isArray(search.items));
    if (!search.items.length) assert.ok(search.warning, '搜索失败要带 warning');
    assert.equal((await request('/videos/search?q=a')).status, 400, '关键词太短');

    /* ---------------- 并发保护 ---------------- */
    const slowBody = { kbId: kb.id, module: '思维训练', stage: '小学', topic: 'SLOWMODE 排队', count: 1, offline: true };
    const inflight = request('/extensions/generate', 'POST', slowBody);
    await wait(120);
    assert.equal((await request('/extensions/generate', 'POST', slowBody)).status, 409);
    const inflightResult = await inflight;
    assert.equal(inflightResult.status, 201, output);
    const queued = (await inflightResult.json()).items[0];
    await json(`/extensions/${queued.id}`, 'DELETE');

    /* ---------------- 账号隔离 ---------------- */
    await json('/settings/accounts', 'PUT', { registrationEnabled: true });
    const member = await request('/auth/register', 'POST', { username: 'video-member', password: 'video-member-password' });
    assert.ok(member.ok, output);
    const adminCookie = cookie;
    cookie = member.headers.get('set-cookie')!.split(';')[0];
    assert.deepEqual((await json<any>('/extensions')).items, []);
    assert.deepEqual((await json<any>('/videos?status=all')).items, []);
    assert.equal((await request(`/videos/${done.id}`)).status, 404);
    assert.equal((await request(`/extensions/${first.id}`)).status, 404);
    assert.equal((await request(`/videos/${external.video.id}/event`, 'POST', { kind: 'play' })).status, 404);
    assert.equal((await request(`/notes/${videoNote.note.id}`, 'PATCH', { title: '别人的笔记' })).status, 404);
    // 自己的工作区重新收藏同一链接，得到的是自己的一条记录
    const memberExternal = await json<any>('/videos/external', 'POST', { url: 'https://example.com/watch/chicken-rabbit' });
    assert.notEqual(memberExternal.video.id, external.video.id);
    cookie = adminCookie;

    /* ---------------- 删除与级联 ---------------- */
    const externalId = external.video.id;
    await json(`/videos/${externalId}`, 'DELETE');
    assert.equal((await request(`/videos/${externalId}`)).status, 404);
    assert.equal((await json<any>(`/notes/for/video/${externalId}`)).items.length, 0, '删视频要清掉关联');
    assert.equal((await json<any>(`/notes/${videoNote.note.id}`)).note.title, '这节网课的板书整理', '笔记本体保留');

    const producedId = done.id;
    await json(`/videos/${producedId}`, 'DELETE');
    assert.equal(findFile(dir, `${producedId}.mp4`), null, '删视频要删掉目录里的产物');

    await json(`/extensions/${first.id}`, 'DELETE');
    assert.equal((await request(`/extensions/${first.id}`)).status, 404);
    assert.equal((await request(`/notes/${first.noteId}`)).status, 404, '删扩展要连带删掉自动生成的笔记');
    assert.equal((await json<any>(`/notes/${manual.note.id}`)).note.links.length, 0, '失效关联要清理');

    assert.ok(calls.length >= 5, '模型应被多次调用');
  } finally {
    server.kill('SIGTERM');
    cold?.kill('SIGTERM');
    upstream.closeAllConnections();
    await new Promise<void>((r) => upstream.close(() => r()));
  }

  /* ---------------- 降级：缺 ffmpeg 的实例必须如实失败 ---------------- */
  try {
    const coldBin = path.join(coldDir, 'bin');
    fs.mkdirSync(coldBin, { recursive: true });
    cold = spawn(process.execPath, ['services/api/dist/index.js'], {
      cwd: root,
      env: {
        ...baseEnv,
        DATA_DIR: coldDir,
        PORT: '3200',
        FFMPEG_PATH: path.join(coldBin, 'missing-ffmpeg'),
        FFPROBE_PATH: path.join(coldBin, 'missing-ffprobe'),
        MODELSCOPE_API_TOKEN: '',
        FAKE_FFMPEG_LOG: '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let coldOutput = '';
    cold.stderr.on('data', (b) => (coldOutput += b));
    const coldBase = 'http://127.0.0.1:3200/api';
    let coldCookie = '';
    const csend = async (route: string, method = 'GET', body?: unknown) => {
      const res = await fetch(coldBase + route, {
        method,
        headers: { Cookie: coldCookie, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const value = await res.json().catch(() => null);
      assert.ok(res.ok, `${method} ${route} -> ${res.status} ${JSON.stringify(value)}\n${coldOutput}`);
      return value as any;
    };
    for (let i = 0; i < 200; i += 1) {
      try {
        if ((await fetch(`${coldBase}/health`)).ok) break;
      } catch {
        /* 等待启动 */
      }
      await wait(50);
    }
    const csetup = await fetch(`${coldBase}/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'cold-admin', password: 'cold-test-password' }),
    });
    assert.ok(csetup.ok, coldOutput);
    coldCookie = csetup.headers.get('set-cookie')!.split(';')[0];

    const caps = await csend('/videos/capabilities');
    assert.equal(caps.ffmpeg.available, false);
    assert.match(caps.ffmpeg.reason, /ffmpeg/);
    assert.equal(caps.illustration.configured, false, '没配文生图也要如实标注');
    assert.match(caps.tts.reason, /语音合成/);

    const provider = await csend('/settings/providers', 'POST', {
      name: 'Cold fixture',
      baseUrl: `http://127.0.0.1:${port}/v1`,
      apiKey: 'fixture',
      chatModel: 'video-test',
    });
    await csend(`/settings/providers/${provider.provider.id}/default`, 'POST', {});

    const job = await csend('/videos', 'POST', { topic: '缺 ffmpeg 也要给结论', sceneCount: 2 });
    assert.equal(job.video.progress, 0);
    let video: any = null;
    for (let i = 0; i < 400; i += 1) {
      video = (await csend(`/videos/${job.video.id}`)).video;
      if (video.status === 'failed' || video.status === 'ready') break;
      await wait(50);
    }
    assert.equal(video.status, 'failed');
    assert.match(video.error, /ffmpeg/);
    assert.equal(video.progress, 0, 'ffmpeg 不可用时不应假装在推进进度');
    assert.equal(
      (await fetch(`${coldBase}/videos/${video.id}/stream`, { headers: { Cookie: coldCookie } })).status,
      404,
      '未成片的视频取流是 404',
    );
    const retry = await csend(`/videos/${video.id}/retry`, 'POST', {});
    assert.equal(retry.video.id, video.id);
    assert.ok(['queued', 'failed'].includes(retry.video.status));

    // 缺 ffmpeg 时列表与推荐流照样可用，只是没有成片
    assert.equal((await csend('/videos?status=all')).items.length, 1);
    assert.deepEqual((await csend('/videos/feed')).items, []);
  } finally {
    cold?.kill('SIGTERM');
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(coldDir, { recursive: true, force: true });
  }
}

test('knowledge extensions and animated videos: generation pipeline, playback auth, external feed and graceful degradation', main);
