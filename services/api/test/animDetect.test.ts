import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * 动画识别单测：只测纯识别逻辑，不起 HTTP。
 * anim.ts 会连带初始化数据库，所以先把 DATA_DIR 指到临时目录再动态导入。
 */

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aihub-anim-detect-'));
process.env.DATA_DIR = dir;
process.env.APP_SECRET = 'anim-detect-test-secret-0123456789';

const load = () => import('../src/services/anim');

test.after(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

test('动画识别：首批四套模板', async (t) => {
  const { detectAnim } = await load();

  await t.test('凑十法：显式进位加法与加法应用题', () => {
    assert.deepEqual(detectAnim('8 + 5 = ?'), { tpl: 'make10', a: 8, b: 5 });
    assert.deepEqual(detectAnim('９＋４'), { tpl: 'make10', a: 9, b: 4 }, '全角数字和加号也能认');
    assert.deepEqual(detectAnim('小明有 8 颗糖，妈妈又给了 5 颗，一共有多少颗？'), {
      tpl: 'make10',
      a: 8,
      b: 5,
    });
    assert.equal(detectAnim('3 + 4 = ?'), null, '不进位就不套凑十法');
  });

  await t.test('破十法：十几减几需要退位', () => {
    assert.deepEqual(detectAnim('13 - 5 = ?'), { tpl: 'break10', total: 13, minus: 5 });
    assert.deepEqual(detectAnim('15 − 8'), { tpl: 'break10', total: 15, minus: 8 }, '减号写法不同也能认');
    assert.equal(detectAnim('15 - 4 = ?'), null, '个位够减就不套破十法');
    assert.deepEqual(detectAnim('篮子里有 14 个苹果，吃掉了 6 个，还剩几个？'), {
      tpl: 'break10',
      total: 14,
      minus: 6,
    });
  });

  await t.test('乘法阵列：一位数相乘', () => {
    assert.deepEqual(detectAnim('4 × 3 = ?'), { tpl: 'mul', a: 4, b: 3 });
    assert.deepEqual(detectAnim('6x7'), { tpl: 'mul', a: 6, b: 7 });
    assert.equal(detectAnim('12 × 3'), null, '两位数乘法首版不做');
  });

  await t.test('两两和：三个字母两两相加', () => {
    assert.deepEqual(detectAnim('已知 a+b=15，b+c=12，a+c=13，求 a、b、c 各是多少？'), {
      tpl: 'pairsum',
      nodes: [
        { label: 'a', value: 8 },
        { label: 'b', value: 7 },
        { label: 'c', value: 5 },
      ],
      pairs: { topLeft: 15, topRight: 13, bottom: 12 },
      total: 20,
    });
    assert.deepEqual(
      detectAnim('X+Y=10，Y+Z=8，X+Z=6'),
      {
        tpl: 'pairsum',
        nodes: [
          { label: 'x', value: 4 },
          { label: 'y', value: 6 },
          { label: 'z', value: 2 },
        ],
        pairs: { topLeft: 10, topRight: 6, bottom: 8 },
        total: 12,
      },
      '大写字母按小写处理，x 不会被当成乘号',
    );
    assert.equal(detectAnim('a+b=3，b+c=2，a+c=2'), null, '解出来不是整数就放弃');
  });

  await t.test('识别不到就不硬套', () => {
    assert.equal(detectAnim(), null);
    assert.equal(detectAnim('  ', undefined, null), null);
    assert.equal(detectAnim('这道题我不会'), null);
    assert.equal(detectAnim('语文：默写《静夜思》'), null);
    assert.equal(detectAnim('9 加 6 怎么算'), null, '只有中文描述时不出动画');
  });

  await t.test('照片识别文字与孩子的话合并识别', () => {
    assert.deepEqual(detectAnim('帮我看看', '8 + 5 =（ ）'), { tpl: 'make10', a: 8, b: 5 });
  });
});