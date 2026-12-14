import test from 'node:test';
import assert from 'node:assert/strict';
import {zipSync, strToU8} from 'fflate';
import {extractText} from '../src/services/extract';
test('chat documents parse modern Excel, PowerPoint and source text without executing content',async()=>{
 const xlsx=zipSync({'xl/sharedStrings.xml':strToU8('<sst><si><t>销售 &amp; 计划</t></si></sst>'),'xl/worksheets/sheet1.xml':strToU8('<worksheet><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>123</v></c></row></worksheet>')});
 const result=await extractText('report.xlsx',Buffer.from(xlsx));
 assert.match(result.text,/A1: 销售 & 计划/); assert.match(result.text,/B1: 123/);
 const pptx=zipSync({'ppt/slides/slide1.xml':strToU8('<p:sp><a:t>季度总结</a:t></p:sp>')});
 assert.match((await extractText('deck.pptx',Buffer.from(pptx))).text,/季度总结/);
 assert.equal((await extractText('source.py',Buffer.from('print("hello")'))).text,'print("hello")');
 await assert.rejects(()=>extractText('old.xls',Buffer.from('x')),/暂不支持/);
 const bomb=zipSync({'ppt/slides/slide1.xml':new Uint8Array(9*1024*1024)});
 await assert.rejects(()=>extractText('large.pptx',Buffer.from(bomb)),/解压后过大/);
});
