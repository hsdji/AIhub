import fs from 'node:fs';
import { Router } from 'express';
import { HttpError } from '../http';
import { exportFilePath } from '../services/exports';

export const exportsRouter = Router();

/** 下载技能生成的 PDF 文件 */
exportsRouter.get('/:id', (req, res) => {
  const id = req.params.id.replace(/[^a-zA-Z0-9-]/g, '');
  if (!id) throw new HttpError(404, '文件不存在');
  const file = exportFilePath(id);
  if (!fs.existsSync(file)) throw new HttpError(404, '文件不存在或已被清理');
  const raw = typeof req.query.name === 'string' ? req.query.name : 'document.pdf';
  const name = raw.replace(/[\r\n"\\]/g, '').slice(0, 100) || 'document.pdf';
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
  );
  res.sendFile(file);
});
