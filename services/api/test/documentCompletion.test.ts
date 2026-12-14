import test from 'node:test';
import assert from 'node:assert/strict';
import { canExportDocument, documentIssue, repeatedContinuation } from '../src/services/documentCompletion';

const firstQuestion = '# 语文单元测试卷\n\n## 一、看拼音写词语（每空 2 分，共 16 分）\n\n1. chūn tiān\n';
const complete = firstQuestion + Array.from({ length: 7 }, (_, i) => `${i + 2}. 题目 ${i + 2}`).join('\n');
const answerPage = '\n# 参考答案与解析\n\n## 一、看拼音写词语（每空 2 分，共 16 分）\n\n1. 春天　夏天　秋天　冬天\n2. 山林　河水　飞鸟　花草\n';

test('detects screenshot exam section promising eight questions but only one present', () => {
  assert.match(documentIssue(firstQuestion, '出一套考试试卷')!, /8.*1/);
  assert.equal(documentIssue(complete, '出一套考试试卷'), null);
  assert.equal(documentIssue('一份简短的通知', '导出为 PDF'), null);
  assert.notEqual(documentIssue(firstQuestion + '\n1. 重复题目', '出一套试卷'), null);
});

test('answer pages are never judged as question sections', () => {
  assert.equal(documentIssue(complete + answerPage, '出一套考试试卷'), null);
  const incompleteAnswers = complete + '\n# 参考答案与解析\n\n## 一、看拼音写词语（每空 2 分，共 16 分）\n\n1. 春天\n2. 山林\n';
  assert.equal(documentIssue(incompleteAnswers, '出一套考试试卷'), null);
});

test('每空 sections count real answer slots, including tianzi groups and packed lines', () => {
  const tianzi = '# 数学测试卷\n\n## 一、看拼音写词语（每空 2 分，共 16 分）\n\n<!--tianzi-groups:chūn tiān|xià tiān|qiū tiān|dōng tiān-->\n\n<!--tianzi-groups:shān lín|hé shuǐ|fēi niǎo|huā cǎo-->\n\n## 二、计算（每题 2 分，共 8 分）\n\n1. 2＋3＝　2. 4＋5＝\n3. 6＋7＝　4. 8＋9＝\n';
  assert.equal(documentIssue(tianzi, '出一套数学试卷'), null);

  const short = tianzi
    .replace('<!--tianzi-groups:chūn tiān|xià tiān|qiū tiān|dōng tiān-->', '<!--tianzi-groups:chūn tiān|xià tiān-->')
    .replace('\n<!--tianzi-groups:shān lín|hé shuǐ|fēi niǎo|huā cǎo-->\n', '\n');
  assert.match(documentIssue(short, '出一套数学试卷')!, /8.*2/);

  // 组词 sections use one tianzi cell per character and may not match the header's score promise exactly.
  const groups = '# 语文期中测评卷\n\n## 三、比一比，再组词（每空 1 分，共 12 分）\n\n<!--tianzi:日-->　<!--tianzi:目-->\n\n<!--tianzi:木-->　<!--tianzi:禾-->\n\n<!--tianzi:人-->　<!--tianzi:入-->\n\n<!--tianzi:大-->　<!--tianzi:天-->\n';
  assert.equal(documentIssue(groups, '出一套语文试卷'), null);

  const blank = '# 语文测试卷\n\n## 一、古诗文积累（每空 2 分，共 6 分）\n\n1. 白日依山尽，______。\n2. ______，疑是地上霜。\n3. 春眠不觉晓，______。\n';
  assert.equal(documentIssue(blank, '出一套语文试卷'), null);
});

test('detects a continuation that restarts the document instead of resuming it', () => {
  const existing = `# 一年级语文期末测试卷\n\n## 一、看拼音写词语\n\n春天　夏天　秋天　冬天\n\n## 二、比一比，再组词\n\n木（木头）　林（树林）\n`;
  const restarted = `# 一年级语文期末测试卷\n\n## 一、看拼音写词语\n\n春天　夏天　秋天　冬天\n\n## 二、比一比，再组词\n\n木（木头）　林（树林）\n`;
  assert.equal(repeatedContinuation(existing, restarted), true);
  const tail = '## 三、连线题\n\n把左边的词语和右边对应的意思用线连起来。\n';
  assert.equal(repeatedContinuation(existing, tail), false);
});

test('never exports length-limited, disconnected, failed, filtered or stopped drafts', () => {
  const opts = { content: complete, finishReason: 'stop', error: '', aborted: false, issue: null };
  assert.equal(canExportDocument(opts), true);
  for (const finishReason of ['length', '', 'content_filter', 'tool_calls']) {
    assert.equal(canExportDocument({ ...opts, finishReason }), false);
  }
  assert.equal(canExportDocument({ ...opts, error: 'upstream disconnected' }), false);
  assert.equal(canExportDocument({ ...opts, aborted: true }), false);
  assert.equal(canExportDocument({ ...opts, content: '' }), false);
  assert.equal(canExportDocument({ ...opts, issue: 'missing questions' }), false);
});
