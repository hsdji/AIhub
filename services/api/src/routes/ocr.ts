import { Router } from 'express';
import multer from 'multer';
import { asyncHandler, rateLimit } from '../http';
import { newId } from '../db';
import { ocrImage } from '../services/extract';
import { saveChatImage } from '../services/chatImages';
import { validateImage, MAX_IMAGE_BYTES } from '../services/images';
import { HttpError } from '../http';

export const ocrRouter = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_IMAGE_BYTES, files: 1 } });
ocrRouter.post('/ocr', rateLimit({ windowMs: 60_000, max: 12 }), upload.single('file'), asyncHandler(async (req, res) => {
  if (!req.file) throw new HttpError(400, '请选择或拍摄一张照片');
  const { ext } = validateImage(req.file.buffer);
  const id = newId();
  const name = Buffer.from(req.file.originalname, 'latin1').toString('utf8');
  const controller=new AbortController();
  const cancel=()=>{if(!res.writableEnded)controller.abort();};res.once('close',cancel);
  let text = ''; let warning = ''; let status: 'ready' | 'empty' | 'failed' = 'ready';
  try {
    text = await ocrImage(req.file.buffer, ext,controller.signal);
    if (!text.trim()) { status = 'empty'; warning = '未识别出文字。请重新拍摄清晰、正向的照片，或直接手动填写。'; }
  } catch (err) { status = 'failed'; warning = err instanceof Error ? err.message : '照片识别失败，请重试或手动填写'; }
  res.off('close',cancel);
  if(controller.signal.aborted || res.destroyed)return;
  saveChatImage({ id, name, ext, text }, req.file.buffer);
  res.status(201).json({ status, text, warning, image: { id, name, text, url: `/api/chat/images/${id}`, warning } });
}));
