import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * 星星小铺单测：
 * - 余额 = 练习答对 + 听写写对 − 已提交/已兑现的兑换；
 * - 余额不够不能换；待兑现最多 3 个；
 * - 家长兑现不返还星星，退回自动返还；
 * - 已处理过的兑换不能再处理；家长首页能看到待兑现数量。
 * 数据库在导入时初始化，先把 DATA_DIR 指到临时目录再动态导入。
 */

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aihub-star-shop-'));
process.env.DATA_DIR = dir;
process.env.APP_SECRET = 'star-shop-test-secret-0123456789';

const load = {
  db: () => import('../src/db'),
  children: () => import('../src/services/children'),
  kidstudy: () => import('../src/services/kidstudy'),
};

test.after(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

test('星星小铺：兑换扣星星，兑现扣掉，退回返还', async () => {
  const { db, newId } = await load.db();
  const { createChild, childSummaries } = await load.children();
  const { redeemStarReward, settleStarRedemption, starSummary, STAR_REWARDS } = await load.kidstudy();

  const childId = createChild({ name: '星星测试', grade: '一年级' });
  const givePractice = (correct: number) =>
    db
      .prepare(
        `INSERT INTO kid_practices (id, child_id, subject, title, total, answered, correct, finished_at)
         VALUES (?, ?, '数学', '星星测试练习', ?, ?, ?, datetime('now'))`,
      )
      .run(newId(), childId, correct, correct, correct);
  const giveDictation = (right: number) =>
    db
      .prepare(
        `INSERT INTO dict_sessions (id, child_id, title, total, right_count)
         VALUES (?, ?, '星星测试听写', ?, ?)`,
      )
      .run(newId(), childId, right, right);

  // 目录是固定的三样，价格写死
  assert.deepEqual(
    STAR_REWARDS.map((item) => [item.key, item.cost]),
    [
      ['story', 20],
      ['wish', 30],
      ['game', 40],
    ],
  );

  // 一颗星都没有：换不了
  const empty = starSummary(childId);
  assert.equal(empty.total, 0);
  assert.equal(empty.available, 0);
  assert.equal(empty.rewards.length, 3);
  assert.ok(empty.rewards.every((item) => !item.affordable));
  assert.throws(() => redeemStarReward(childId, 'story'), /星星还不够/);
  assert.throws(() => redeemStarReward(childId, 'rocket'), /没有这个奖励/);

  // 练习 50 颗：三样都换得起
  givePractice(50);
  const rich = starSummary(childId);
  assert.equal(rich.total, 50);
  assert.equal(rich.available, 50);
  assert.ok(rich.rewards.every((item) => item.affordable));

  // 换睡前故事券：星星先冻结，余额减少
  const afterStory = redeemStarReward(childId, 'story', '今晚想听恐龙的故事');
  assert.equal(afterStory.available, 30);
  assert.equal(afterStory.spent, 20);
  assert.equal(afterStory.pendingCount, 1);
  assert.equal(afterStory.redemptions[0].status, 'pending');
  assert.equal(afterStory.redemptions[0].title, '睡前故事券');
  assert.equal(afterStory.redemptions[0].note, '今晚想听恐龙的故事');
  assert.equal(afterStory.redemptions[0].rewardKey, 'story');

  // 再换心愿卡：余额花光
  const afterWish = redeemStarReward(childId, 'wish', '周末去公园野餐');
  assert.equal(afterWish.available, 0);
  assert.equal(afterWish.spent, 50);
  assert.equal(afterWish.pendingCount, 2);
  assert.throws(() => redeemStarReward(childId, 'game'), /星星还不够/);

  // 家长兑现故事券：星星不返还，待兑现少一个
  const afterDone = settleStarRedemption(childId, afterStory.redemptions[0].id, 'done');
  assert.equal(afterDone.available, 0);
  assert.equal(afterDone.spent, 50);
  assert.equal(afterDone.pendingCount, 1);
  assert.equal(afterDone.redemptions.find((item) => item.rewardKey === 'story')?.status, 'done');

  // 家长退回心愿卡：30 颗星星自动还给孩子
  const wishId = afterWish.redemptions.find((item) => item.rewardKey === 'wish')?.id;
  assert.ok(wishId);
  const afterReject = settleStarRedemption(childId, wishId, 'reject');
  assert.equal(afterReject.available, 30);
  assert.equal(afterReject.spent, 20);
  assert.equal(afterReject.pendingCount, 0);
  assert.equal(afterReject.redemptions.find((item) => item.id === wishId)?.status, 'rejected');

  // 处理过的兑换再处理会被拦住
  assert.throws(() => settleStarRedemption(childId, wishId, 'done'), /已经处理过/);
  assert.throws(() => settleStarRedemption(childId, 'no-such-id', 'done'), /不存在/);

  // 听写再攒 40 颗：总额 90，可用 70
  giveDictation(40);
  const earned = starSummary(childId);
  assert.equal(earned.total, 90);
  assert.equal(earned.available, 70);

  // 同时只能挂 3 个待兑现
  const first = redeemStarReward(childId, 'story');
  redeemStarReward(childId, 'story');
  const third = redeemStarReward(childId, 'story');
  assert.equal(third.pendingCount, 3);
  assert.equal(third.available, 10);
  assert.throws(() => redeemStarReward(childId, 'story'), /3 个奖励/);

  // 退回一个后又能换了，奖励的可兑换状态跟着余额走
  const rejectId = first.redemptions.find((item) => item.status === 'pending')?.id;
  assert.ok(rejectId);
  const refunded = settleStarRedemption(childId, rejectId, 'reject');
  assert.equal(refunded.pendingCount, 2);
  assert.equal(refunded.available, 30);
  assert.equal(refunded.rewards.find((item) => item.key === 'story')?.affordable, true);
  assert.equal(refunded.rewards.find((item) => item.key === 'wish')?.affordable, true);
  assert.equal(refunded.rewards.find((item) => item.key === 'game')?.affordable, false);

  // 家长首页能直接看到待兑现数量
  const summary = childSummaries().find((item) => item.id === childId);
  assert.ok(summary);
  assert.equal(summary.pendingRewards, 2);
  assert.equal(summary.stars, 90);

  // 星星结转：清理历史练习前落账的星星独立计入，删掉练习明细也不丢星星
  const carriedChild = createChild({ name: '结转测试', grade: '二年级' });
  db.prepare(
    `INSERT INTO kid_star_credits (id, child_id, stars, note)
     VALUES (?, ?, 117, '历史练习星星结转')`,
  ).run(newId(), carriedChild);
  const carriedSummary = starSummary(carriedChild);
  assert.equal(carriedSummary.carried, 117);
  assert.equal(carriedSummary.total, 117);
  assert.equal(carriedSummary.available, 117);
  assert.equal(carriedSummary.week, 0, '结转不算本周新得');
  assert.equal(
    childSummaries().find((item) => item.id === carriedChild)?.stars,
    117,
    '家长首页孩子卡片同样计入结转',
  );
});
