import test from 'node:test';
import assert from 'node:assert/strict';
import { PRINT_CSS, markdownToHtml, resolveIllustrations } from '../src/services/pdf';

test('tianzi directive renders real grid cells, not tables', () => {
  const html = markdownToHtml('<!--tianzi:2-->');
  assert.match(html, /class="tz-row tz-row--inline"/);
  assert.equal((html.match(/class="tz-cell"/g) ?? []).length, 2);
  assert.doesNotMatch(html, /<table>/);
});

test('a full tianzi row holds 8 cells and spans the page width', () => {
  const html = markdownToHtml('<!--tianzi:8-->');
  assert.equal((html.match(/class="tz-row tz-row--fill"/g) ?? []).length, 1);
  assert.equal((html.match(/class="tz-cell"/g) ?? []).length, 8);
});

test('tianzi rows are padded so the last row is full', () => {
  const html = markdownToHtml('<!--tianzi:10-->');
  assert.equal((html.match(/class="tz-row tz-row--fill"/g) ?? []).length, 2);
  // 10 个要求格 + 补满末行的 6 个空格 = 16
  assert.equal((html.match(/class="tz-cell"/g) ?? []).length, 16);
});

test('tianzi grid cross lines are solid', () => {
  assert.match(PRINT_CSS, /border-top: 0\.2mm solid/);
  assert.match(PRINT_CSS, /border-left: 0\.2mm solid/);
  assert.doesNotMatch(PRINT_CSS, /\.tz-cell[^}]*dashed/);
});

test('tianzi-groups packs several words on one line', () => {
  const html = markdownToHtml('<!--tianzi-groups:chūn tiān|xiǎo niǎo|huā duǒ-->');
  assert.equal((html.match(/class="tz-group"/g) ?? []).length, 3);
  assert.equal((html.match(/class="tz-cell"/g) ?? []).length, 6);
  assert.match(html, /chūn tiān/);
  assert.match(html, /xiǎo niǎo/);
});

test('tianzi-groups ignores numbering and honours explicit word length', () => {
  const html = markdownToHtml('<!--tianzi-groups:1. chūn tiān|2. 春天=春回大地-->');
  const groups = html.split('class="tz-group"').slice(1);
  assert.equal((groups[0]!.match(/class="tz-cell"/g) ?? []).length, 2);
  assert.equal((groups[1]!.match(/class="tz-cell"/g) ?? []).length, 4);
});

test('legacy one-word-per-line output merges into one group row', () => {
  const html = markdownToHtml('1. chūn tiān\n<!--tianzi:2-->\n2. xiǎo niǎo\n<!--tianzi:2-->');
  assert.equal((html.match(/class="tz-groups"/g) ?? []).length, 1);
  assert.equal((html.match(/class="tz-group"/g) ?? []).length, 2);
  assert.equal((html.match(/class="tz-cell"/g) ?? []).length, 4);
  assert.doesNotMatch(html, /<p>/);
});

test('a single label with a grid stays a normal block', () => {
  const html = markdownToHtml('看拼音写词语\n<!--tianzi:2-->');
  assert.doesNotMatch(html, /tz-groups/);
  assert.match(html, /<p>看拼音写词语<\/p>/);
  assert.equal((html.match(/class="tz-cell"/g) ?? []).length, 2);
});

test('tianzi directive with characters shows demo glyphs', () => {
  const html = markdownToHtml('<!--tianzi:春天-->');
  const cells = html.match(/<span class="tz-cell">([^<]*)<\/span>/g) ?? [];
  assert.equal(cells.length, 2);
  assert.match(cells[0]!, /春/);
  assert.match(cells[1]!, /天/);
});

test('box characters fallback to tianzi cells', () => {
  const html = markdownToHtml('□ □');
  assert.equal((html.match(/class="tz-cell"/g) ?? []).length, 2);
});

test('all-blank table becomes tianzi rows', () => {
  const html = markdownToHtml('| 　 | 　 |\n|---|---|\n| 　 | 　 |');
  assert.doesNotMatch(html, /<table>/);
  assert.equal((html.match(/class="tz-row tz-row--inline"/g) ?? []).length, 2);
  assert.equal((html.match(/class="tz-cell"/g) ?? []).length, 4);
});

test('sizi directive renders a four-line band', () => {
  const html = markdownToHtml('<!--sizi:chūn tiān-->');
  assert.match(html, /class="sz-row"/);
  assert.match(html, /chūn tiān/);
});

test('html fence is passed through unescaped', () => {
  const html = markdownToHtml('```html\n<div class="custom">hi</div>\n```');
  assert.match(html, /<div class="custom">hi<\/div>/);
  assert.doesNotMatch(html, /&lt;div/);
});

test('normal table still renders as a table', () => {
  const html = markdownToHtml('| 科目 | 分数 |\n| --- | --- |\n| 语文 | 100 |');
  assert.match(html, /<table>/);
  assert.match(html, /<td>语文<\/td>/);
});

test('pagebreak marker still renders', () => {
  const html = markdownToHtml('a\n\n<!--pagebreak-->\n\nb');
  assert.match(html, /class="page-break"/);
});

test('br tags from the model become real line breaks', () => {
  const html = markdownToHtml('答：<br><br>');
  assert.match(html, /<br\/><br\/>/);
  assert.doesNotMatch(html, /&lt;br/);
});

test('a line of stacked br tags becomes a real blank block', () => {
  const html = markdownToHtml('<br><br><br><br>');
  assert.match(html, /class="blank-space" style="height:24mm"/);
  assert.doesNotMatch(html, /<br\/>/);
});

test('blank directive reserves real vertical space', () => {
  const html = markdownToHtml('<!--blank:30mm-->');
  assert.match(html, /class="blank-space" style="height:30mm"/);
  assert.match(PRINT_CSS, /\.blank-space \{/);
  assert.match(markdownToHtml('<!--blank-->'), /height:25mm/);
  assert.match(markdownToHtml('<!--blank:1cm-->'), /height:10mm/);
  assert.match(markdownToHtml('<!--blank:999mm-->'), /height:120mm/);
});

test('blank directive inside a question line still reserves space', () => {
  const html = markdownToHtml('1. 请写出你的答案：<!--blank:20mm-->');
  assert.equal((html.match(/class="blank-space"/g) ?? []).length, 1);
  assert.doesNotMatch(html, /<!--blank/);
});

test('short arithmetic items are grouped four per row', () => {
  const html = markdownToHtml('1. 24 + 37 =\n2. 8 + 7 =\n3. 15 - 6 =\n4. 9 + 4 =');
  assert.equal((html.match(/class="math-item"/g) ?? []).length, 4);
  assert.match(html, /grid-template-columns:repeat\(4,1fr\)/);
  assert.doesNotMatch(html, /<ol>/);
});

test('full-width arithmetic signs are grouped too', () => {
  const html = markdownToHtml('1. 2＋3＋5＝\n2. 4＋3＋7＝\n3. 6＋2＋8＝\n4. 1＋6＋9＝');
  assert.equal((html.match(/class="math-item"/g) ?? []).length, 4);
  assert.match(html, /grid-template-columns:repeat\(4,1fr\)/);
  assert.doesNotMatch(html, /<ol>/);

  const fill = markdownToHtml('1. 5＋□＝9\n2. □－3＝7\n3. 8＋□＝14\n4. 16－□＝9');
  assert.equal((fill.match(/class="math-item"/g) ?? []).length, 4);
  assert.doesNotMatch(fill, /<ol>/);
});

test('several numbered items on one line are split and gridded', () => {
  const html = markdownToHtml(
    '1. 9＋6＝　　2. 8＋4＝　　3. 7＋8＝　　4. 6＋9＝\n5. 9＋7＝　　6. 8＋9＝　　7. 5＋8＝　　8. 7＋6＝',
  );
  assert.equal((html.match(/class="math-item"/g) ?? []).length, 8);
  assert.match(html, />1\. 9＋6＝</);
  assert.match(html, />5\. 9＋7＝</);
  assert.match(html, />8\. 7＋6＝</);
  assert.doesNotMatch(html, /<ol>/);
});

test('longer expressions use three columns and long word problems stay full width', () => {
  const html = markdownToHtml(
    '1. 25 × 4 + 18 =\n2. 72 ÷ 8 - 3 =\n3. 46 + 27 - 19 =\n4. 90 - 36 + 14 =',
  );
  assert.match(html, /grid-template-columns:repeat\(3,1fr\)/);

  const word = markdownToHtml(
    '1. 小明有 12 个苹果，送给小红 5 个，还剩多少个？\n2. 一辆汽车每小时行驶 60 千米，3 小时行驶多少千米？',
  );
  assert.match(word, /<ol>/);
  assert.doesNotMatch(word, /math-grid/);
});

test('single arithmetic item keeps normal list layout', () => {
  const html = markdownToHtml('1. 24 + 37 =');
  assert.match(html, /<ol>/);
  assert.doesNotMatch(html, /math-grid/);
});

test('blank table header is omitted when body has content', () => {
  const html = markdownToHtml('|  |  |\n| --- | --- |\n| 答案 | 说明 |');
  assert.doesNotMatch(html, /<thead>/);
  assert.match(html, /<tbody>/);
});

test('missing illustration renders a placeholder, data image renders a figure', () => {
  const missing = markdownToHtml('![小狗](missing)');
  assert.match(missing, /illus--missing/);
  assert.match(missing, /插图暂不可用/);
  assert.doesNotMatch(missing, /!\[/);

  const embedded = markdownToHtml('![小狗](data:image/png;base64,AAAA)');
  assert.match(embedded, /<figure class="illus"><img src="data:image\/png;base64,AAAA"/);
});

test('remote illustration is generated locally, or degrades without a token', async () => {
  const original = process.env.MODELSCOPE_API_TOKEN;
  delete process.env.MODELSCOPE_API_TOKEN;
  try {
    const plain = '没有插图的正文';
    assert.equal(await resolveIllustrations(plain), plain);
    const resolved = await resolveIllustrations('![小猫](https://example.com/cat.png)');
    assert.equal(resolved, '![小猫](missing)');
    const directive = await resolveIllustrations('<!--illustration:一只在草地上放风筝的小猫-->');
    assert.equal(directive, '![插图](missing)');
  } finally {
    if (original === undefined) delete process.env.MODELSCOPE_API_TOKEN;
    else process.env.MODELSCOPE_API_TOKEN = original;
  }
});
