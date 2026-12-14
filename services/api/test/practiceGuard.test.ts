import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PracticeQuestion } from '../src/services/kidstudy';

/**
 * 出题交验与判分宽松化单测：
 * - validatePracticeQuestion 拦住缺答案、答案不在选项、选项重复、连线重复等错题；
 * - repairMathQuestion 用算法改正比大小与一步算式的答案；
 * - buildMatch 左右列都去重；
 * - 英语写单词判分兼容大小写、全半角、连字符与空格。
 * kidstudy.ts 会连带初始化数据库，先把 DATA_DIR 指到临时目录再动态导入。
 */

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aihub-practice-guard-'));
process.env.DATA_DIR = dir;
process.env.APP_SECRET = 'practice-guard-test-secret-0123456789';

const loadKid = () => import('../src/services/kidstudy');
const loadPractice = () => import('../src/services/practice');

test.after(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function question(patch: Partial<PracticeQuestion> = {}): PracticeQuestion {
  return {
    q: '9 + 6 = ?',
    type: 'choice',
    options: ['13', '14', '15'],
    answer: '15',
    explain: '',
    knowledge: '',
    unitId: '',
    unitName: '',
    userAnswer: '',
    status: '',
    left: [],
    right: [],
    blanks: [],
    ...patch,
  };
}

test('交验：确定性校验逐题拦住错题', async (t) => {
  const { validatePracticeQuestion } = await loadKid();

  await t.test('单选题：答案缺失 / 不在选项 / 多答案 / 选项重复', () => {
    assert.equal(validatePracticeQuestion(question()), '');
    assert.equal(validatePracticeQuestion(question({ answer: '' })), '缺少答案');
    assert.equal(validatePracticeQuestion(question({ answer: '略' })), '缺少答案', '占位答案不算答案');
    assert.equal(validatePracticeQuestion(question({ q: '   ' })), '题干为空');
    assert.equal(validatePracticeQuestion(question({ answer: '12' })), '答案不在选项中');
    assert.equal(validatePracticeQuestion(question({ answer: 'A｜C' })), '单选题答案不是唯一一项');
    assert.equal(
      validatePracticeQuestion(question({ options: ['13', '13', '15'], answer: '13' })),
      '选项有重复',
    );
    assert.equal(
      validatePracticeQuestion(question({ options: ['A. 苹果', '苹果'], answer: 'A. 苹果' })),
      '选项有重复',
      '带字母前缀的选项与原文相同也算重复',
    );
    assert.equal(validatePracticeQuestion(question({ options: ['13'], answer: '13' })), '选项不足两项');
  });

  await t.test('多选题：答案至少两项且都在选项里', () => {
    assert.equal(validatePracticeQuestion(question({ type: 'multi', answer: '13｜15' })), '');
    assert.equal(validatePracticeQuestion(question({ type: 'multi', answer: '13' })), '多选题答案不足两项');
    assert.equal(validatePracticeQuestion(question({ type: 'multi', answer: '13｜16' })), '答案不在选项中');
  });

  await t.test('判断题：答案必须能折算成对或错', () => {
    const judge: Partial<PracticeQuestion> = { type: 'judge', options: ['正确', '错误'] };
    assert.equal(validatePracticeQuestion(question({ ...judge, answer: '正确' })), '');
    assert.equal(validatePracticeQuestion(question({ ...judge, answer: '对' })), '');
    assert.equal(validatePracticeQuestion(question({ ...judge, answer: 'B' })), '');
    assert.equal(validatePracticeQuestion(question({ ...judge, answer: '不知道' })), '判断题答案与选项不匹配');
    assert.equal(
      validatePracticeQuestion(question({ type: 'judge', options: ['对', '错', '不确定'], answer: '对' })),
      '判断题选项不是两项',
    );
  });

  await t.test('填空题：缺答案、空数不一致', () => {
    assert.equal(
      validatePracticeQuestion(question({ type: 'fill', options: [], q: '8 + 5 = __', answer: '13', blanks: [['13']] })),
      '',
    );
    assert.equal(
      validatePracticeQuestion(question({ type: 'fill', options: [], q: '8 + 5 = __', answer: '13', blanks: [] })),
      '填空题缺少可接受答案',
    );
    const multi = question({ type: 'fill', options: [], q: '15 里面有 __ 个十和 __ 个一。' });
    assert.equal(validatePracticeQuestion({ ...multi, answer: '1，5', blanks: [['1'], ['5']] }), '');
    assert.equal(
      validatePracticeQuestion({ ...multi, answer: '1，5，9', blanks: [['1'], ['5'], ['9']] }),
      '填空题答案与空数不一致',
    );
    assert.equal(
      validatePracticeQuestion({ ...multi, answer: '1 个十和 5 个一', blanks: [['1 个十和 5 个一']] }),
      '',
      '模型给整句答案时按单空处理，不误伤',
    );
  });

  await t.test('连线题：左右列数量、重复与配对关系', () => {
    const match = question({
      type: 'match',
      q: '连一连，把字和读音配对。',
      options: [],
      answer: '山—shān，水—shuǐ',
      left: ['山', '水'],
      right: ['shuǐ', 'shān'],
      blanks: [],
    });
    assert.equal(validatePracticeQuestion(match), '');
    assert.equal(
      validatePracticeQuestion({ ...match, answer: '山—shān，水—shān', right: ['shān', 'shān'] }),
      '连线题右列有重复',
    );
    assert.equal(validatePracticeQuestion({ ...match, left: ['山', '山'], right: ['shān', 'shuǐ'] }), '连线题左列有重复');
    assert.equal(validatePracticeQuestion({ ...match, answer: '山—shān' }), '连线题答案组数与左右列不一致');
    assert.equal(validatePracticeQuestion({ ...match, answer: '山—huǒ，水—shuǐ' }), '连线题答案与左右列不匹配');
  });

  await t.test('简答题有参考答案即可', () => {
    assert.equal(validatePracticeQuestion(question({ type: 'short', options: [], answer: '先凑十再相加。' })), '');
    assert.equal(validatePracticeQuestion(question({ type: 'short', options: [], answer: '' })), '缺少答案');
  });
});

test('数学验算：比大小与一步算式以算法结果为准', async (t) => {
  const { repairMathQuestion } = await loadKid();

  await t.test('比大小改答案，选项里没有正确符号就丢题', () => {
    const fixed = repairMathQuestion(
      question({ q: '12 ○ 9，○ 里填什么？', options: ['>', '<', '='], answer: '<' }),
    );
    assert.equal(fixed?.answer, '>');
    const prefixed = repairMathQuestion(
      question({ q: '12 ○ 9', options: ['A. >', 'B. <', 'C. ='], answer: 'B. <' }),
    );
    assert.equal(prefixed?.answer, 'A. >');
    assert.equal(
      repairMathQuestion(question({ q: '9 ○ 12', options: ['>', '='], answer: '>' })),
      null,
      '选项里没有 < 就说明题本身没法做',
    );
    const equal = repairMathQuestion(question({ q: '9 ○ 9', options: ['>', '<', '='], answer: '>' }));
    assert.equal(equal?.answer, '=');
    const fill = repairMathQuestion(
      question({ type: 'fill', options: [], q: '12 ○ 9，○ 里填什么？', answer: '<', blanks: [['<']] }),
    );
    assert.equal(fill?.answer, '>');
    assert.deepEqual(fill?.blanks, [['>']]);
  });

  await t.test('比大小被标成判断题时改成填符号单选', () => {
    const fixed = repairMathQuestion(
      question({ type: 'judge', options: ['正确', '错误'], q: '13+2 ○ 16，○里填什么？', answer: '错误' }),
    );
    assert.equal(fixed?.type, 'choice', '不是判断对错，是填比较符号');
    assert.deepEqual(fixed?.options, ['>', '<', '=']);
    assert.equal(fixed?.answer, '<');
    const keep = question({
      type: 'judge',
      options: ['正确', '错误'],
      q: '13+2 ○ 16，○里填 >，这句话对吗？',
      answer: '错误',
    });
    assert.equal(repairMathQuestion(keep)?.type, 'judge', '已经给出待判断的填法，保留判断题');
    assert.equal(repairMathQuestion(keep)?.answer, '错误');
    const choose = repairMathQuestion(
      question({ type: 'judge', options: ['正确', '错误'], q: '12 ○ 9，○里填 >、< 或 =', answer: '错误' }),
    );
    assert.equal(choose?.type, 'choice', '列出多个符号让孩子挑，也是填符号题');
    assert.equal(choose?.answer, '>');
  });

  await t.test('比大小两边是算式时也按计算结果改', () => {
    const exprRight = repairMathQuestion(
      question({ q: '12 ○ 17-9+4，○ 里填什么？', options: ['>', '<', '='], answer: '<' }),
    );
    assert.equal(exprRight?.answer, '=', '17-9+4=12，12 和 12 相等');
    const fillForm = repairMathQuestion(
      question({ type: 'fill', options: [], q: '15 - 3 ○ 9 + 2', answer: '=', blanks: [['=']] }),
    );
    assert.equal(fillForm?.answer, '>', '12 > 11');
    assert.deepEqual(fillForm?.blanks, [['>']]);
    const precedence = repairMathQuestion(
      question({ q: '2 + 3 × 4 ○ 13', options: ['>', '<', '='], answer: '<' }),
    );
    assert.equal(precedence?.answer, '>', '先乘除后加减：14 > 13');
    const uneven = question({ q: '7 ÷ 2 ○ 3', options: ['>', '<', '='], answer: '>' });
    assert.equal(repairMathQuestion(uneven), uneven, '除不尽不硬算，原样返回');
  });

  await t.test('一步算式按计算改答案', () => {
    assert.equal(repairMathQuestion(question({ q: '9 + 6 = ?', answer: '14' }))?.answer, '15');
    const fullwidth = repairMathQuestion(
      question({ type: 'fill', options: [], q: '１５ － ８ = ？', answer: '9', blanks: [['9']] }),
    );
    assert.equal(fullwidth?.answer, '7', '全角数字与符号也认');
    const fill = repairMathQuestion(
      question({ type: 'fill', options: [], q: '15 - 8 = __', answer: '9', blanks: [['9']] }),
    );
    assert.equal(fill?.answer, '7');
    assert.deepEqual(fill?.blanks, [['7']]);
    assert.equal(
      repairMathQuestion(question({ q: '9 + 6 = ?', options: ['12', '13', '14'], answer: '13' })),
      null,
      '正确结果不在选项里就丢题',
    );
    const nonNumeric = question({ q: '9 + 6 = ?', options: ['15 个', '14 个'], answer: '15 个' });
    assert.equal(repairMathQuestion(nonNumeric), nonNumeric, '选项不是纯数字时不硬改');
  });

  await t.test('多步算式按整条算式算，不按最后两个数算', () => {
    const mixed = question({ q: '14-6+5=?', options: ['13', '12', '11'], answer: 'C. 11' });
    assert.equal(repairMathQuestion(mixed)?.answer, '13', '14-6+5=13，不能被尾部的 6+5=11 带偏');
    const fillMixed = repairMathQuestion(
      question({ type: 'fill', options: [], q: '14 - 6 + 5 = __', answer: '11', blanks: [['11']] }),
    );
    assert.equal(fillMixed?.answer, '13');
    assert.deepEqual(fillMixed?.blanks, [['13']]);
    const precedence = repairMathQuestion(question({ q: '2 + 3 × 4 = ?', options: ['14', '20', '24'], answer: '20' }));
    assert.equal(precedence?.answer, '14', '先乘除后加减');
    const chain = repairMathQuestion(question({ q: '12 + 3 - 5 = ?', options: ['10', '4', '20'], answer: '4' }));
    assert.equal(chain?.answer, '10', '连续加减从左往右');
    assert.equal(
      repairMathQuestion(question({ q: '14-6+5=?', options: ['10', '12', '14'], answer: 'B' })),
      null,
      '整条算式的正确结果 13 不在选项里，题本身没法做',
    );
    const uneven = question({ type: 'fill', options: [], q: '7 ÷ 2 + 1 = __', answer: '5', blanks: [['5']] });
    assert.equal(repairMathQuestion(uneven), uneven, '除不尽不硬算，原样返回');
    const paren = question({ q: '(14 - 6) + 5 = ?', options: ['13', '6', '14'], answer: 'B' });
    assert.equal(repairMathQuestion(paren), paren, '带括号不硬算，原样返回');
  });

  await t.test('非算式题原样返回', () => {
    const plain = question({ q: '12 和 14 中间的数是几？', answer: '13' });
    assert.equal(repairMathQuestion(plain), plain);
  });
});

test('连线题：右列重复的配对要去掉', async () => {
  const { buildMatch, validatePracticeQuestion } = await loadKid();
  const base = {
    q: '连一连。',
    explain: '',
    knowledge: '',
    unitId: '',
    unitName: '',
    userAnswer: '',
    status: '' as const,
  };
  const match = buildMatch(base, '山—shān，水—shuǐ，火—huǒ');
  assert.ok(match);
  assert.deepEqual(match.left, ['山', '水', '火']);
  assert.deepEqual([...match.right].sort(), ['huǒ', 'shān', 'shuǐ'].sort());
  assert.equal(new Set(match.right).size, match.right.length, '右列不能有重复选项');
  assert.equal(validatePracticeQuestion(match), '');

  const dropped = buildMatch(base, '山—shān，水—shān，火—huǒ');
  assert.ok(dropped);
  assert.deepEqual(dropped.left, ['山', '火'], '右列重复的配对整组丢掉，剩下的仍可连');
  assert.equal(new Set(dropped.right).size, dropped.right.length);

  assert.equal(buildMatch(base, '山—shān，水—shān'), null, '去重后不足两组就放弃这道题');
  assert.equal(buildMatch(base, '山—shān，山—shuǐ'), null, '左列重复同理');
});

test('学科要求：英语写单词要把要求写清、答案只写单词本身', async () => {
  const { subjectRuleLines } = await loadKid();
  const lines = subjectRuleLines('英语', '三年级', ['fill']);
  assert.ok(lines.some((line) => line.includes('写单词')), '英语要有写单词的口径');
  assert.ok(lines.some((line) => line.includes('只写单词或句子本身')), '答案只写单词本身');
  assert.equal(subjectRuleLines('数学', '一年级', ['fill']).some((line) => line.includes('比较大小')), false);
  assert.ok(subjectRuleLines('数学', '一年级', ['choice']).some((line) => line.includes('比较大小')));
});

test('答案展示：比大小符号不补选项字母', async () => {
  const { answerDisplay } = await loadPractice();
  assert.equal(answerDisplay(question({ q: '13+2 ○ 16，○里填什么？', options: ['>', '<', '='], answer: '<' })), '<');
});

test('英语写单词：大小写、全半角、连字符与空格都不计较', async () => {
  const { gradeAnswer } = await loadPractice();
  const apple = { type: 'fill' as const, options: [] as string[], answer: 'apple', blanks: [['apple']] };
  assert.equal(gradeAnswer(apple, 'Apple'), 1);
  assert.equal(gradeAnswer(apple, '  APPLE  '), 1);
  assert.equal(gradeAnswer(apple, 'Ａｐｐｌｅ'), 1);
  assert.equal(gradeAnswer(apple, 'banana'), 0);

  const iceCream = {
    type: 'fill' as const,
    options: [] as string[],
    answer: 'ice cream',
    blanks: [['ice cream']],
  };
  assert.equal(gradeAnswer(iceCream, 'ice-cream'), 1);
  assert.equal(gradeAnswer(iceCream, 'Ice Cream'), 1);
  assert.equal(gradeAnswer(iceCream, 'icecream'), 1);

  const twoBlanks = {
    type: 'fill' as const,
    options: [] as string[],
    answer: 'ice，cream',
    blanks: [['ice'], ['cream']],
  };
  assert.equal(gradeAnswer(twoBlanks, 'Ice，Cream'), 1);
  assert.equal(gradeAnswer(twoBlanks, 'ice，milk'), 0);
});

test('截图回归：比较符号、算式判断及连线题可正确作答', async () => {
  const { repairMathQuestion, validatePracticeQuestion } = await loadKid();
  const { gradeAnswer } = await loadPractice();
  const cases: Array<[Partial<PracticeQuestion>, string, string]> = [
    [{ type: 'judge', q: '13+2 ○ 16，○里填什么？', options: ['正确', '错误'], answer: '错误' }, '<', 'choice'],
    [{ type: 'judge', q: '12+3 ○ 14，○里填>对吗？', options: ['正确', '错误'], answer: '错误' }, '正确', 'judge'],
    [{ q: '11+2+5=18，这个算式对吗？', options: ['对', '不对'], answer: '不对' }, '对', 'choice'],
    [{ type: 'judge', q: '10+3+2=15，对吗？', options: ['错误', '正确'], answer: '错误' }, '正确', 'judge'],
    [{ type: 'judge', q: '10+3+2=16，对吗？', options: ['正确', '错误'], answer: '正确' }, '错误', 'judge'],
  ];
  for (const [patch, expected, type] of cases) {
    const fixed = repairMathQuestion(question({ explain: '原解析与实际答案相反', ...patch }));
    assert.ok(fixed);
    assert.equal(fixed.type, type);
    assert.equal(fixed.answer, expected);
    assert.equal(validatePracticeQuestion(fixed), '');
    assert.equal(gradeAnswer(fixed, expected), 1);
    assert.doesNotMatch(fixed.explain, /原解析/);
  }

  const match = question({
    q: '豪豪有10颗糖，妈妈给2颗，爸爸给3颗，把算式和总数连起来',
    type: 'match', options: [],
    left: ['10+2+3', '11+1+4', '12+2+4', '13+3+3'],
    right: ['19', '16', '18', '15'],
    answer: '10+2+3—19，11+1+4—16，12+2+4—18，13+3+3—15',
  });
  const fixed = repairMathQuestion(match);
  assert.ok(fixed);
  assert.match(fixed.q, /每个算式/);
  assert.equal(validatePracticeQuestion(fixed), '');
  assert.equal(gradeAnswer(fixed, '10+2+3—15，11+1+4—16，12+2+4—18，13+3+3—19'), 1);
  assert.equal(repairMathQuestion({ ...match, left: ['10+2+3', '11+1+3'] }), null);
  const queue = repairMathQuestion({
    ...match, q: '排队时左边11人，右边2人，加上自己，把算式和总人数连起来',
    left: ['11+2+1', '10+3+2', '12+1+3', '13+2+2'], right: ['17', '14', '16', '15'],
  });
  assert.ok(queue);
  assert.equal(validatePracticeQuestion(queue), '');
  assert.equal(gradeAnswer(queue, '11+2+1—14，10+3+2—15，12+1+3—16，13+2+2—17'), 1);
});

test('连加补题保留题量、单元和题型，答案可以独立验算', async () => {
  const { arithmeticTopics, arithmeticPractice, validatePracticeQuestion } = await loadKid();
  const { gradeAnswer, pairListOf } = await loadPractice();
  const unit = {
    id: 'addition', name: '11~20的加减法(连加)', orderIdx: 0, state: 'now' as const, stateLabel: '在学',
    mastery: 0, source: 'textbook' as const, sourceLabel: '', confirmed: true,
    attempts: 0, openMistakes: 0, lastPracticeAt: '', done: false,
  };
  const sum = (expr: string) => expr.split('+').reduce((total, term) => total + Number(term), 0);
  for (const type of ['choice', 'fill', 'judge', 'multi', 'match', 'short'] as const) {
    const plan = Array<typeof type>(20).fill(type);
    const initial = arithmeticPractice(arithmeticTopics([unit], ''), plan, 2);
    assert.equal(initial.length, 20, type);
    for (const question of initial) {
      assert.equal(question.type, type);
      assert.equal(question.unitId, unit.id);
      assert.equal(validatePracticeQuestion(question), '');
      if (question.type === 'match') {
        assert.equal(new Set((question.right || []).map(Number)).size, 4);
        for (const pair of pairListOf(question.answer)) assert.equal(sum(pair.left), Number(pair.right));
      } else if (question.type === 'multi') {
        const reference = question.q.match(/\d+\+\d+\+\d+/)![0];
        const correct = question.options.filter((option) => sum(option) === sum(reference));
        assert.equal(correct.length, 2);
        assert.equal(gradeAnswer(question, correct.join('｜')), 1);
      } else if (question.type === 'judge') {
        const [expr, total] = question.q.split(/[=，]/);
        assert.equal(gradeAnswer(question, sum(expr) === Number(total) ? '正确' : '错误'), 1);
      } else if (question.type === 'choice' || question.type === 'fill') {
        const [expr, right] = question.q.split('=');
        const expected = expr.includes('__') ? Number(right) - sum(expr.replace('__', '0')) : sum(expr);
        assert.equal(gradeAnswer(question, String(expected)), 1);
      }
    }
  }
});

test('数学专项同时保留所选减法和手填进位加法，未识别的考点不套用模板', async () => {
  const { arithmeticTopics, arithmeticPractice, validatePracticeQuestion } = await loadKid();
  const { gradeAnswer } = await loadPractice();
  const unit = {
    id: 'subtract', name: '20以内减法', orderIdx: 0, state: 'now' as const, stateLabel: '在学',
    mastery: 0, source: 'textbook' as const, sourceLabel: '', confirmed: true,
    attempts: 0, openMistakes: 0, lastPracticeAt: '', done: false,
  };
  for (const selected of [unit.name, '20以内加减法']) {
    const topics = arithmeticTopics([{ ...unit, name: selected }], '20以内的进位加法');
    assert.deepEqual(topics.map((item) => item.kind), ['subtract', 'carry']);
    const questions = arithmeticPractice(topics, ['choice', 'fill', 'judge', 'multi', 'match'], 1);
    assert.equal(questions.length, 5);
    assert.equal(questions[0].unitId, unit.id);
    assert.equal(questions[1].knowledge, '20以内的进位加法');
    assert.equal(questions[1].unitId, '');
    for (const question of questions) assert.equal(validatePracticeQuestion(question), '');
    const carry = questions[1].q.match(/(\d+)\+(\d+)=/);
    assert.ok(carry);
    const [left, right] = carry.slice(1).map(Number);
    assert.ok(left < 10 && right < 10 && left + right > 10 && left + right <= 20);
    assert.equal(gradeAnswer(questions[1], String(left + right)), 1);
  }
  assert.deepEqual(arithmeticTopics([unit], '认识图形'), []);
});
