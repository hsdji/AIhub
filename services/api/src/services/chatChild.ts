import { db } from '../db';
import { childById } from './children';
import { learningReport, listMistakes } from './kidstudy';

/**
 * 孩子专属对话的上下文：孩子档案 + 近 7 天学习情况 + 待订正错题，
 * 拼成一段给模型看的中文资料。只读数据库聚合，不额外调用模型，注入开销可控。
 */
export function buildChildProfileBlock(childId: string): { name: string; block: string } | null {
  const child = childById(childId);
  if (!child) return null;
  const report = learningReport({ child, days: 7 });
  const kpis = report.kpis;

  const lines: string[] = [];
  lines.push(
    `【孩子档案】${child.name}${child.grade ? `（${child.grade}）` : ''}正在使用学习助手。这条对话是 ${child.name} 的专属对话，可以读取孩子的学习资料和记录。`,
  );

  const activity: string[] = [];
  if (kpis.tutorSessions) activity.push(`讲题 ${kpis.tutorSessions} 次（共 ${kpis.tutorQuestions} 问）`);
  if (kpis.practices) {
    activity.push(
      `练习 ${kpis.practices} 组，作答 ${kpis.practiceAnswered} 题${
        kpis.practiceAnswered ? `、正确率 ${kpis.practiceAccuracy}%` : ''
      }`,
    );
  }
  if (kpis.dictations) activity.push(`听写 ${kpis.dictations} 次（${kpis.dictationWords} 词、正确率 ${kpis.dictationAccuracy}%）`);
  if (kpis.mistakesAdded || kpis.mistakesResolved || kpis.mistakesOpen) {
    activity.push(`错题新增 ${kpis.mistakesAdded}、订正 ${kpis.mistakesResolved}，还有 ${kpis.mistakesOpen} 道没订正`);
  }
  lines.push(
    activity.length
      ? `【近 7 天学习】${activity.join('；')}。`
      : '【近 7 天学习】还没有记录，建议先从讲题或小练习开始。',
  );

  if (report.weakUnits.length) {
    lines.push(
      `【薄弱单元】${report.weakUnits
        .map(
          (unit) =>
            `${unit.subject} · ${unit.name}（掌握度 ${unit.mastery}%${unit.openMistakes ? `，未订正 ${unit.openMistakes} 道` : ''}）`,
        )
        .join('；')}。`,
    );
  }
  const weakKnowledge = report.knowledge.filter((item) => item.mastery < 80).slice(0, 4);
  if (weakKnowledge.length) {
    lines.push(`【薄弱知识点】${weakKnowledge.map((item) => `${item.name} ${item.mastery}%`).join('；')}。`);
  }

  const open = listMistakes(childId, { resolved: false }).slice(0, 5);
  if (open.length) {
    lines.push(
      `【最近没订正的错题】\n${open
        .map(
          (row, index) =>
            `${index + 1}. ${row.question.slice(0, 80)}${row.subject ? `（${row.subject}${row.knowledge ? ` · ${row.knowledge}` : ''}）` : ''}`,
        )
        .join('\n')}`,
    );
  }
  if (report.advice.length) {
    lines.push(`【系统给家长的建议】${report.advice.join(' ')}`);
  }
  lines.push(
    '【使用要求】回答家长或孩子时结合上面的真实记录，给出具体可执行的建议（练什么、怎么练、做多久）；没有记录支撑的内容不要编造；孩子在场时用简单温和的说法。',
  );
  return { name: child.name, block: lines.join('\n') };
}

/** 新建孩子专属对话的默认标题：豪豪的对话1、豪豪的对话2…… */
export function nextChildConversationTitle(childId: string): string {
  const child = childById(childId);
  const row = db
    .prepare('SELECT COUNT(*) AS n FROM conversations WHERE child_id = ?')
    .get(childId) as { n: number };
  return `${child?.name || '孩子'}的对话${(row?.n || 0) + 1}`;
}
