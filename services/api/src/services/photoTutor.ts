import fs from 'node:fs/promises';
import { completeChat } from './llm';
import type { ModelRole } from './modelroles';
import { photoFinalAnswer } from './tutor';

function splitPhotoReply(content: string) {
  const subjectLine = /(?:^|\n)\s*[*#_]*\s*学科\s*[*_]*\s*[:：][ \t*]*([^\r\n]+)/u;
  const name = (content.match(subjectLine)?.[1] || '').normalize('NFKC').replace(/[*_]/g, '').trim();
  const subject = /^(?:未知|不确定|无法识别|无法判断|无|其他|综合|多学科)$/u.test(name)
    || !/^[\p{L}\p{N}][\p{L}\p{N} ·_-]{0,19}$/u.test(name) ? '' : name;
  const withoutSubject = content.replace(subjectLine, '').trim();
  const original = withoutSubject.match(/(?:^|\n)\s*[*#_]*\s*原题(?:文字)?\s*[*_]*\s*[:：]\s*[*_]*\s*([\s\S]*?)(?=\n\s*[*#_]*\s*(?:讲解|最终答案)\s*[*_]*\s*[:：])/u);
  const transcript = (original?.[1] || '').trim().slice(0, 4000);
  return {
    subject,
    transcript: /^(?:无|无法识别|看不清|无法读取)[。\s]*$/u.test(transcript) ? '' : transcript,
    answer: (original ? withoutSubject.slice((original.index ?? 0) + original[0].length) : withoutSubject).trim(),
  };
}

export async function solvePhotoQuestion(input: {
  image: { file: string; mime: string };
  question: string;
  system: string;
  subjects: string[];
  role: ModelRole;
  signal: AbortSignal;
}) {
  const bytes = await fs.readFile(input.image.file, { signal: input.signal });
  const imageUrl = `data:${input.image.mime};base64,${bytes.toString('base64')}`;
  const format = [
    '直接看原图解题，结合图形、表格和题号。用户可补充文字或语音转写，有补充时和原图一起理解。',
    '按顺序输出「学科：」「原题文字：」「讲解：」「最终答案：」四个独立段落。',
    `根据题面判断学科。已有题库学科是 ${JSON.stringify(input.subjects)}，只有明确匹配时才用其中的名称；能判断但没有对应题库时写实际学科，判断不了或题目混合多科时写「无法判断」。`,
    '原题文字只抄题面，保留题号、选项、单位和作答所需图示关系。最终答案逐题对应，缺条件的题明确指出。',
  ].join('\n');
  const result = await completeChat([
    { role: 'system', content: `${input.system}\n${format}` },
    { role: 'user', content: input.question || '请讲解图片里的题目并给出最终答案。', images: [imageUrl] },
  ], {
    role: input.role, thinking: false, temperature: 0, maxTokens: 2200, kind: 'kid-photo-direct',
    signal: AbortSignal.any([input.signal, AbortSignal.timeout(85_000)]),
  });
  const reply = splitPhotoReply(result.content);
  return {
    ...reply,
    answer: !['length', 'content_filter'].includes(result.finishReason) && photoFinalAnswer(reply.answer) ? reply.answer : '',
  };
}
