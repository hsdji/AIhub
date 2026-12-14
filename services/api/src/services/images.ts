import { HttpError } from '../http';

export const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.tif', '.tiff']);
export const IMAGE_ACCEPT = '.png,.jpg,.jpeg,.webp,.gif,.bmp,.tif,.tiff';
export const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
export function detectImage(buffer: Buffer): { ext: string; mime: string } | null {
  if (buffer.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return { ext: 'png', mime: 'image/png' };
  if (buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255) return { ext: 'jpg', mime: 'image/jpeg' };
  if (/^GIF8[79]a/.test(buffer.subarray(0, 6).toString())) return { ext: 'gif', mime: 'image/gif' };
  if (buffer.subarray(0, 4).toString() === 'RIFF' && buffer.subarray(8, 12).toString() === 'WEBP') return { ext: 'webp', mime: 'image/webp' };
  if (buffer.subarray(0, 2).toString() === 'BM') return { ext: 'bmp', mime: 'image/bmp' };
  if (buffer.subarray(0, 4).equals(Buffer.from([73,73,42,0])) || buffer.subarray(0, 4).equals(Buffer.from([77,77,0,42]))) return { ext: 'tiff', mime: 'image/tiff' };
  return null;
}
export function validateImage(buffer: Buffer) {
  if (buffer.length > MAX_IMAGE_BYTES) throw new HttpError(413, '照片最大 12MB，请压缩后重试');
  const format = detectImage(buffer);
  if (!format) throw new HttpError(400, '照片格式无法识别，请使用 JPG、PNG、WebP、GIF、BMP 或 TIFF；HEIC 请先转为 JPG');
  return format;
}
