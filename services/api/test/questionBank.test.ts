import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aihub-question-bank-'));
process.env.DATA_DIR = dir;
process.env.APP_SECRET = 'question-bank-test-secret-0123456789';
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('题库每周去重增量，按知识点练习，答对后移入待复习并能回流', async () => {
  const { db } = await import('../src/db');
  const { childById } = await import('../src/services/children');
  const { answerPractice, practiceById, practiceView } = await import('../src/services/kidstudy');
  const { bankWeek, createBankPractice, questionBankSummary, refreshQuestionBank, recordBankResult } =
    await import('../src/services/questionBank');
  const monday = Date.parse('2026-12-06T20:00:00Z');
  const week = 7 * 86_400_000;
  assert.equal(bankWeek(monday - 1), '2026-11-30');
  assert.equal(bankWeek(monday), '2026-12-07');

  db.prepare("INSERT INTO children(id,name,grade) VALUES('one','测试','一年级'),('two','另一孩子','一年级')").run();
  const insertUnit = db.prepare(
    "INSERT INTO units(id,child_id,subject,name,order_idx,state,done) VALUES(?,?,'数学',?,?,?,?)",
  );
  insertUnit.run('add', 'one', '20以内的进位加法', 0, 'todo', 1);
  insertUnit.run('subtract', 'one', '20以内减法', 1, 'now', 0);
  insertUnit.run('future', 'one', '11~20的加减法(连加)', 2, 'todo', 0);
  insertUnit.run('other', 'two', '20以内减法', 0, 'now', 0);

  const child = childById('one')!;
  assert.equal(await refreshQuestionBank(child, '数学', monday), 16);
  assert.equal(await refreshQuestionBank(child, '数学', monday + 1), 0);
  assert.equal(questionBankSummary('one', '数学', monday).active, 16);
  assert.equal(questionBankSummary('two', '数学', monday).active, 0);
  assert.equal(await refreshQuestionBank(child, '数学', monday + week), 16);
  const bank = questionBankSummary('one', '数学', monday + week);
  assert.equal(bank.unitCount, 2);
  assert.equal(bank.topics.length, 2);
  assert.equal(bank.active, 32);
  assert.deepEqual(new Set(bank.topics.map((topic) => topic.unitId)), new Set(['add', 'subtract']));

  const exam = createBankPractice('one', '数学', { mode: 'exam', count: 6 });
  assert.equal(exam.scope, 'bank-exam');
  assert.equal(exam.total, 6);
  assert.equal(new Set(exam.questions.map((question) => question.bankQuestionId)).size, 6);
  assert.deepEqual(new Set(exam.questions.map((question) => question.unitId)), new Set(['add', 'subtract']));
  const addition = bank.topics.find((topic) => topic.unitId === 'add')!;
  const practice = createBankPractice('one', '数学', { mode: 'practice', topicId: addition.id, count: 4 });
  assert.equal(practice.bankTopicId, addition.id);
  assert.ok(practice.questions.every((question) => question.knowledge === addition.name && question.unitId === 'add'));
  assert.throws(() => createBankPractice('two', '数学', { mode: 'practice', topicId: addition.id, count: 1 }), /没有可用题/);

  const index = practice.questions.findIndex((question) => question.type !== 'short');
  const question = practice.questions[index];
  const id = question.bankQuestionId!;
  assert.equal(practiceView(practiceById('one', practice.id)!).questions[index].bankQuestionId, id);
  const submitted = Date.now();
  assert.equal(answerPractice('one', practice.id, index, question.answer).correct, true);
  assert.equal(answerPractice('one', practice.id, index, question.answer).correct, true);
  assert.deepEqual(db.prepare('SELECT correct_streak FROM kid_question_bank WHERE id=?').get(id), { correct_streak: 1 });
  const retired = questionBankSummary('one', '数学', submitted);
  assert.equal(retired.active, 31);
  const dueAt = retired.review.find((entry) => entry.id === id)!.dueAt;
  assert.ok(dueAt >= submitted + week);
  assert.equal(retired.due, 0);
  assert.equal(questionBankSummary('one', '数学', dueAt).due, 1);
  recordBankResult('one', id, true, dueAt);
  assert.equal(questionBankSummary('one', '数学', dueAt).review[0].dueAt, dueAt + 2 * week);
  recordBankResult('one', id, false, dueAt + 2 * week);
  assert.equal(questionBankSummary('one', '数学', dueAt + 2 * week).active, 32);
  assert.equal(questionBankSummary('one', '数学', dueAt + 2 * week).review.length, 0);
});

test('上传题库任务只读新资料，限 50 道且重新索引不重复入库', async () => {
  const { db } = await import('../src/db');
  const { createBankPractice, fillDocumentBank, questionBankSummary } = await import('../src/services/questionBank');
  db.prepare("INSERT INTO children(id,name,grade) VALUES('upload-child','上传测试','一年级')").run();
  db.prepare("INSERT INTO knowledge_bases(id,name,kind,child_id,subject) VALUES('upload-kb','资料','student','upload-child','数学')").run();
  const insert = db.prepare(
    "INSERT INTO documents(id,kb_id,title,status,chunk_count,bank_generate,allow_citation) VALUES(?,'upload-kb',?,?,1,?,?)",
  );
  insert.run('new-doc', '新资料', 'ready', 1, 1);
  insert.run('old-doc', '旧资料', 'ready', 0, 1);
  insert.run('private-doc', '不引用', 'ready', 1, 0);
  insert.run('pending-doc', '解析中', 'pending', 1, 1);
  db.prepare("INSERT INTO chunks(doc_id,kb_id,idx,content) VALUES('new-doc','upload-kb',0,'这份资料讲的是简单算式。')").run();
  let issued = 0;
  const generate = async (source: { id: string }, count: number, excerpt: string, previous: string[]) => {
    assert.equal(source.id, 'new-doc');
    assert.match(excerpt, /简单算式/);
    assert.equal(previous.length, issued);
    return Array.from({ length: count }, () => {
      const a = ++issued;
      return {
        q: `${a}+1=？`, options: [String(a), String(a + 1)], answer: String(a + 1),
        type: 'choice' as const, explain: '', knowledge: '加一', left: [], right: [], blanks: [],
        unitId: '', unitName: '', userAnswer: '', status: '' as const,
      };
    });
  };
  for (const id of ['old-doc', 'private-doc', 'pending-doc']) await fillDocumentBank(id, generate);
  assert.equal(issued, 0);
  await Promise.all([fillDocumentBank('new-doc', generate), fillDocumentBank('new-doc', generate)]);
  const bank = questionBankSummary('upload-child', '数学');
  assert.equal(issued, 50);
  assert.equal(bank.active, 50);
  assert.equal(bank.uploads[0].status, 'done');
  assert.equal(bank.uploads[0].added, 50);
  assert.equal(bank.topics[0].unitName, '新资料');
  const practice = createBankPractice('upload-child', '数学', { mode: 'practice', count: 20, topicId: bank.topics[0].id });
  assert.equal(practice.questions.length, 20);
  assert.ok(practice.questions.every((item) => item.knowledge === '加一' && item.unitId === ''));

  db.prepare("UPDATE documents SET status='pending' WHERE id='new-doc'").run();
  await fillDocumentBank('new-doc', generate);
  db.prepare("UPDATE documents SET status='ready' WHERE id='new-doc'").run();
  await fillDocumentBank('new-doc', generate);
  assert.equal(issued, 50);
  db.prepare("DELETE FROM documents WHERE id='new-doc'").run();
  assert.equal(questionBankSummary('upload-child', '数学').active, 0);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM kid_question_bank WHERE document_id='new-doc'").get() as { n: number }).n, 0);
});

test('每科低于 30 才补到 60，保留 3:4:2:1 和错题权重', async () => {
  const { db } = await import('../src/db');
  const { childById } = await import('../src/services/children');
  const { bankQuotas, ensureBankMinimum, questionBankSummary, createBankPractice, recordBankResult, weightedBankOrder } =
    await import('../src/services/questionBank');
  assert.deepEqual(bankQuotas(10, { new: 10, repeated: 10, untried: 10, other: 10 }), {
    new: 3, repeated: 4, untried: 2, other: 1,
  });
  assert.deepEqual(bankQuotas(10, { new: 8, repeated: 0, untried: 0, other: 8 }), {
    new: 6, repeated: 0, untried: 0, other: 4,
  });

  db.prepare("INSERT INTO children(id,name,grade) VALUES('floor-child','最低题量测试','一年级')").run();
  db.prepare(`INSERT INTO units(id,child_id,subject,name,order_idx,state,done) VALUES
    ('floor-new','floor-child','数学','20以内进位加法',0,'now',0),
    ('floor-learned','floor-child','数学','20以内减法',1,'todo',1)`).run();
  const child = childById('floor-child')!;
  assert.equal(await ensureBankMinimum(child, '数学'), 60);
  assert.equal(await ensureBankMinimum(child, '数学'), 0);
  const bank = questionBankSummary(child.id, '数学');
  assert.equal(bank.active, 60);
  assert.equal(bank.minimum, 30);
  assert.equal(bank.refillTarget, 60);
  const ids = (unit: string) => (db.prepare('SELECT id FROM kid_question_bank WHERE unit_id=? ORDER BY id LIMIT 10').all(unit) as { id: string }[]).map((item) => item.id);
  const repeated = new Set(ids('floor-new'));
  const other = new Set(ids('floor-learned'));
  for (const id of repeated) {
    recordBankResult(child.id, id, false);
    recordBankResult(child.id, id, false);
  }
  for (const id of other) recordBankResult(child.id, id, false);
  assert.deepEqual(weightedBankOrder([{ miss_count: 0 }, { miss_count: 4 }], () => 0.5),
    [{ miss_count: 4 }, { miss_count: 0 }]);

  for (const mode of ['exam', 'practice'] as const) {
    const draw = createBankPractice(child.id, '数学', { mode, count: 10 });
    const actual = { new: 0, repeated: 0, untried: 0, other: 0 };
    for (const item of draw.questions) {
      if (repeated.has(item.bankQuestionId!)) actual.repeated += 1;
      else if (other.has(item.bankQuestionId!)) actual.other += 1;
      else if (item.unitId === 'floor-new') actual.new += 1;
      else actual.untried += 1;
    }
    assert.deepEqual(actual, { new: 3, repeated: 4, untried: 2, other: 1 });
  }

  const id = [...repeated][0];
  recordBankResult(child.id, id, true);
  const afterCorrect = questionBankSummary(child.id, '数学');
  assert.equal(afterCorrect.categories.repeated, 9);
  assert.equal(afterCorrect.active, 59);
  assert.equal(afterCorrect.review.length, 1);
  const activeIds = (db.prepare('SELECT id FROM kid_question_bank WHERE child_id=? AND review_due_at IS NULL LIMIT 30')
    .all(child.id) as {id: string}[]).map(row => row.id);
  for (const id of activeIds.slice(0, 29)) recordBankResult(child.id, id, true);
  assert.equal(questionBankSummary(child.id, '数学').active, 30);
  assert.equal(await ensureBankMinimum(child, '数学'), 0);
  recordBankResult(child.id, activeIds[29], true);
  assert.equal(questionBankSummary(child.id, '数学').active, 29);
  assert.equal(await ensureBankMinimum(child, '数学'), 31);
  assert.equal(questionBankSummary(child.id, '数学').active, 60);
});

test('作答判错保留题库有效题并按题 ID 记错，重复提交不累计', async () => {
  const { db } = await import('../src/db');
  const { answerPractice } = await import('../src/services/kidstudy');
  const { questionBankSummary } = await import('../src/services/questionBank');
  const q = db.prepare("SELECT id,question FROM kid_question_bank WHERE child_id='floor-child' AND review_due_at IS NULL LIMIT 1")
    .get() as { id: string; question: string };
  const item = { ...JSON.parse(q.question), bankQuestionId: q.id };
  const make = db.prepare("INSERT INTO kid_practices(id,child_id,subject,questions,total) VALUES(?,'floor-child','数学',?,1)");
  for (const id of ['wrong-a', 'wrong-b']) {
    make.run(id, JSON.stringify([item]));
    assert.equal(answerPractice('floor-child', id, 0, '__fixture_wrong__').correct, false);
  }
  assert.equal(answerPractice('floor-child', 'wrong-b', 0, '__fixture_wrong__').correct, false);
  const mistake = db.prepare('SELECT wrong_count FROM kid_mistakes WHERE child_id=? AND bank_question_id=?').get('floor-child', q.id);
  assert.deepEqual(mistake, { wrong_count: 2 });
  assert.equal(questionBankSummary('floor-child', '数学').active, 60);
  assert.ok((db.prepare('SELECT miss_count FROM kid_question_bank WHERE id=?').get(q.id) as {miss_count:number}).miss_count >= 2);
});

test('答对导致跌破 30 后会自动补到 60，补题途中超过 30 后继续补齐', async () => {
  const { db } = await import('../src/db');
  const { answerPractice } = await import('../src/services/kidstudy');
  const { childById } = await import('../src/services/children');
  const { createBankPractice, ensureBankMinimum, questionBankSummary, recordBankResult } = await import('../src/services/questionBank');
  const child = childById('floor-child')!;
  const reduce = (count: number) => {
    const rows = db.prepare('SELECT id FROM kid_question_bank WHERE child_id=? AND review_due_at IS NULL LIMIT ?')
      .all(child.id, count) as { id: string }[];
    for (const row of rows) recordBankResult(child.id, row.id, true);
  };

  reduce(24);
  assert.equal(questionBankSummary(child.id, '数学').active, 36);
  db.prepare("UPDATE kid_question_bank_floor_jobs SET refill_pending=1,retry_at=0 WHERE child_id=? AND subject='数学'").run(child.id);
  assert.equal(await ensureBankMinimum(child, '数学'), 24);
  reduce(30);
  assert.equal(questionBankSummary(child.id, '数学').active, 30);
  const practice = createBankPractice(child.id, '数学', { mode: 'practice', count: 1 });
  const item = practice.questions[0];
  assert.equal(answerPractice(child.id, practice.id, 0, item.answer).correct, true);
  assert.equal(questionBankSummary(child.id, '数学').active, 29);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(questionBankSummary(child.id, '数学').active, 60);
});

test('订正原题需独立连续答对两次，练习标题和看板按实际学科显示', async () => {
  const { db } = await import('../src/db');
  const { childById } = await import('../src/services/children');
  const { answerPractice, generatePractice, learningReport, unfinishedPractices } = await import('../src/services/kidstudy');
  db.prepare("INSERT INTO children(id,name,grade) VALUES('correction-child','订正测试','一年级')").run();
  const child = childById('correction-child')!;
  const question = { q: '13+2=？', type: 'choice', options: ['14', '15'], answer: '15', status: 'wrong' };
  db.prepare("INSERT INTO kid_practices(id,child_id,subject,title,scope,questions,total,answered,finished_at) VALUES('old-math',?,'数学','练习','now',?,1,1,datetime('now')),('old-english',?,'英语','数学练习','now',?,1,0,'')")
    .run(child.id, JSON.stringify([question]), child.id, JSON.stringify([{ q: "Choose a word", status: "" }]));
  db.prepare("INSERT INTO kid_mistakes(id,child_id,subject,question) VALUES('original-mistake',?,'数学',?)")
    .run(child.id, question.q);
  assert.match(unfinishedPractices(child.id).find((item) => item.subject === '英语')!.title, /^英语 ·/);
  assert.equal(learningReport({ child, days: 7, subject: '英语' }).kpis.mistakesOpen, 0);
  assert.equal(learningReport({ child, days: 7, subject: '数学' }).kpis.mistakesOpen, 1);
  const overall = learningReport({ child, days: 7 });
  assert.equal(overall.kpis.mistakesOpen, 1);
  assert.deepEqual(new Set(overall.subjects.map((item) => item.subject)), new Set(['英语', '数学']));

  const grade = async (answer: string) => {
    const practice = (await generatePractice({ child, subject: '数学', scope: 'mistake', mistakeIds: ['original-mistake'], count: 1 }))!;
    assert.equal(practice.questions[0].q, question.q);
    answerPractice(child.id, practice.id, 0, answer);
    answerPractice(child.id, practice.id, 0, answer);
    return db.prepare("SELECT correction_correct, resolved, wrong_count FROM kid_mistakes WHERE id='original-mistake'").get();
  };
  assert.deepEqual(await grade('15'), { correction_correct: 1, resolved: 0, wrong_count: 1 });
  assert.deepEqual(await grade('14'), { correction_correct: 0, resolved: 0, wrong_count: 2 });
  assert.deepEqual(await grade('15'), { correction_correct: 1, resolved: 0, wrong_count: 2 });
  assert.deepEqual(await grade('15'), { correction_correct: 2, resolved: 1, wrong_count: 2 });
});

test('拍照同类题任务按学科归入题库，重复提交只生成十道', async () => {
  const { db } = await import('../src/db');
  const { childById, citationDocIds } = await import('../src/services/children');
  const { enqueuePhotoQuestionBank, fillDocumentBank, questionBankSummary } = await import('../src/services/questionBank');
  db.prepare("INSERT INTO children(id,name,grade) VALUES('photo-child','拍照测试','一年级')").run();
  const child = childById('photo-child')!;
  enqueuePhotoQuestionBank(child, '数学', 'same-photo', '看照片，算一算：5+1');
  enqueuePhotoQuestionBank(child, '数学', 'same-photo', '看照片，算一算：5+1');
  const sources = db.prepare("SELECT d.id, d.bank_target FROM documents d JOIN knowledge_bases k ON k.id=d.kb_id WHERE k.child_id=?").all(child.id) as { id: string; bank_target: number }[];
  assert.equal(sources.length, 1);
  assert.equal(sources[0].bank_target, 10);
  assert.deepEqual(citationDocIds(child.id, '数学'), []);
  db.prepare('UPDATE kid_document_bank_jobs SET retry_at=0 WHERE doc_id=?').run(sources[0].id);
  let issued = 7;
  await fillDocumentBank(sources[0].id, async (source, count, excerpt) => {
    assert.equal(source.subject, '数学');
    assert.match(excerpt, /5\+1/);
    return Array.from({ length: count }, () => {
      const a = ++issued;
      return { q: `${a}+1=？`, options: [String(a), String(a+1)], answer: String(a+1),
        type: 'choice', knowledge: '加一', explain: '', left: [], right: [], blanks: [],
        unitId: '', unitName: '', userAnswer: '', status: '' };
    });
  });
  assert.equal(questionBankSummary(child.id, '数学').active, 10);
  assert.equal(questionBankSummary(child.id, '英语').active, 0);
  assert.deepEqual(db.prepare('SELECT added, status FROM kid_document_bank_jobs WHERE doc_id=?').get(sources[0].id), { added: 10, status: 'done' });
});

test('手动扩充独立于自动补题阈值，同学科重复点击只运行一次', async () => {
  const { db } = await import('../src/db');
  const { childById } = await import('../src/services/children');
  const { ensureBankMinimum, queueBankExpansion, questionBankSummary } = await import('../src/services/questionBank');
  db.prepare("INSERT INTO children(id,name,grade) VALUES('expansion-child','扩充测试','一年级')").run();
  const child = childById('expansion-child')!;
  db.prepare("INSERT INTO units(id,child_id,subject,name,order_idx,state,done) VALUES('expansion-unit',?,'数学','20以内的进位加法',0,'now',0)").run(child.id);
  assert.equal(await ensureBankMinimum(child, '数学'), 60);
  queueBankExpansion(child, '数学');
  queueBankExpansion(child, '数学');
  assert.equal(questionBankSummary(child.id, '数学').expansion?.status, 'running');
  await new Promise<void>((resolve) => setImmediate(resolve));
  const result = questionBankSummary(child.id, '数学');
  assert.deepEqual(result.expansion, { status: 'done', requested: 20, added: 20 });
  assert.equal(result.active, 80);
  assert.equal(questionBankSummary(child.id, '英语').active, 0);
  assert.throws(() => queueBankExpansion(child, '英语'), /学科资料/);
  assert.equal(await ensureBankMinimum(child, '数学'), 0);
});

test('可按学科分页浏览并按勾选顺序出题，拒绝其他科目或已移入复习的题', async () => {
  const { childById } = await import('../src/services/children');
  const { listBankQuestions, createSelectedBankPractice, recordBankResult } = await import('../src/services/questionBank');
  const child = childById('expansion-child')!;
  const page = listBankQuestions(child.id, '数学');
  assert.equal(page.items.length, 30);
  assert.ok(page.nextBefore);
  const more = listBankQuestions(child.id, '数学', page.nextBefore ?? undefined);
  assert.equal(more.items.length, 30);
  assert.ok(more.items.every((item) => !page.items.some((prior) => prior.id === item.id)));
  assert.ok(!Object.hasOwn(page.items[0], 'answer'));
  const ids = [more.items[3].id, page.items[1].id];
  const practice = createSelectedBankPractice(child.id, '数学', ids, true);
  assert.equal(practice.scope, 'bank-selected');
  assert.equal(practice.scopeLabel, '题库选题练习');
  assert.deepEqual(practice.questions.map((item) => item.bankQuestionId), ids);
  assert.throws(() => createSelectedBankPractice(child.id, '英语', ids), /已移出/);
  assert.throws(() => createSelectedBankPractice(child.id, '数学', [ids[0], ids[0]]), /不同的题目/);
  recordBankResult(child.id, ids[0], true);
  assert.throws(() => createSelectedBankPractice(child.id, '数学', ids), /已移出/);
});
