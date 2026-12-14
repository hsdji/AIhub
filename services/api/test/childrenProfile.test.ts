import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { buildTutorPrompt } from '../src/services/tutor';
import type { ChildRow } from '../src/services/children';

/**
 * 孩子档案编辑：年级档位与讲题深度对齐、PATCH 改名同步学生库库名、
 * 头像字与颜色可改可清、PIN 开关、删除档案连带清掉学生库。
 */

const STAGE_HINT: Record<string, string> = {
  学前: '认数',
  一年级: '拼音',
  二年级: '乘法口诀',
  三年级: '万以内',
  四年级: '四则混合',
  五年级: '简易方程',
  六年级: '比和比例',
};

function fakeChild(patch: Partial<ChildRow>): ChildRow {
  return {
    id: 'child-1',
    name: '小明',
    grade: '',
    avatar: '',
    color: '',
    pin_hash: '',
    sort: 1,
    created_at: '',
    updated_at: '',
    ...patch,
  };
}

test('tutor prompt covers every grade the profile form offers', () => {
  Object.entries(STAGE_HINT).forEach(([grade, hint]) => {
    const prompt = buildTutorPrompt(fakeChild({ grade }), '数学', false);
    assert.ok(prompt.includes(`${grade}（`), `${grade} 应带学段描述：${prompt.slice(0, 120)}`);
    assert.ok(prompt.includes(hint), `${grade} 的学段描述要提到「${hint}」`);
  });
  const odd = buildTutorPrompt(fakeChild({ grade: '三年级二班' }), '', false);
  assert.ok(odd.includes('三年级二班'), '非标准年级把原文交给模型');
  const blank = buildTutorPrompt(fakeChild({ grade: '' }), '', false);
  assert.ok(blank.includes('小学低年级'), '没填年级回落到小学低年级');
});

const PORT = '3201';

test('child profile editing works over the API', async () => {
  const root = path.resolve(__dirname, '../../..');
  const dir = fs.mkdtempSync(path.join(root, 'work/child-profile-test-'));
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

    assert.equal((await request('/children')).status, 401, '未登录不能读孩子档案');
    const setup = await request('/auth/setup', 'POST', { username: 'profile-admin', password: 'profile-test-password' });
    assert.ok(setup.ok, output);
    cookie = setup.headers.get('set-cookie')!.split(';')[0];

    const created = await json<{ id: string }>('/children', 'POST', {
      name: '小明',
      grade: '一年级',
      avatar: '明',
      color: '#FFC94A',
    });
    assert.ok(created.id);
    const kb = await json<{ id: string; created: boolean }>(`/children/${created.id}/library/kb`, 'POST', {
      subject: '数学',
    });
    assert.ok(kb.id, '先建一本学生库，用来验证改名同步');

    await json(`/children/${created.id}`, 'PATCH', { name: '明明' });
    let library = await json<{ child: { name: string; grade: string; avatar: string; color: string } }>(
      `/children/${created.id}/library`,
    );
    assert.equal(library.child.name, '明明');
    const studentKbs = await json<{ items: { id: string; name: string; kind: string }[] }>(
      '/knowledge-bases?kind=student',
    );
    const renamed = studentKbs.items.find((item) => item.id === kb.id);
    assert.ok(renamed, '学生库应能按 kind=student 列出');
    assert.equal(renamed!.name, '明明 · 数学', '改名要把库名一起同步，别留旧名字');

    await json(`/children/${created.id}`, 'PATCH', { grade: '四年级', color: '#6FA8FF', avatar: '' });
    library = await json(`/children/${created.id}/library`);
    assert.equal(library.child.grade, '四年级', '年级要能改到新增档位');
    assert.equal(library.child.color, '#6FA8FF');
    assert.equal(library.child.avatar, '', '头像字清空后要真的清空，前端才会回落到名字首字');

    const badName = await request(`/children/${created.id}`, 'PATCH', { name: '' });
    assert.equal(badName.status, 400, '名字不能改空');

    const pinOn = await json(`/children/${created.id}/pin`, 'PUT', { pin: '1234' });
    assert.equal(pinOn.enabled, true);
    assert.equal((await json(`/children/${created.id}/library`)).child.hasPin, true);
    assert.equal((await json(`/children/${created.id}/verify-pin`, 'POST', { pin: '1234' })).ok, true);
    assert.equal((await json(`/children/${created.id}/verify-pin`, 'POST', { pin: '9999' })).ok, false);
    assert.equal((await request(`/children/${created.id}/pin`, 'PUT', { pin: '12' })).status, 400, 'PIN 必须是 4 位');
    const pinOff = await json(`/children/${created.id}/pin`, 'PUT', { pin: '' });
    assert.equal(pinOff.enabled, false);
    assert.equal((await json(`/children/${created.id}/library`)).child.hasPin, false);

    await json(`/children/${created.id}`, 'DELETE');
    assert.deepEqual((await json('/children')).items, [], '删档案后列表应空');
    const leftKbs = await json<{ items: { id: string }[] }>('/knowledge-bases?kind=student');
    assert.ok(!leftKbs.items.some((item) => item.id === kb.id), '删档案要连带删掉学生库');
  } finally {
    server.kill('SIGTERM');
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
