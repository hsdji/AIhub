import fs from 'node:fs';
import path from 'node:path';
import { workspaceDirectory } from '../db';
import { newId } from '../db';

function exportsDir(): string {
  const directory = path.join(workspaceDirectory(), 'exports');
  fs.mkdirSync(directory, { recursive: true });
  return directory;
}

export function exportFilePath(id: string): string {
  return path.join(exportsDir(), `${id}.pdf`);
}

export function saveExportPdf(buffer: Buffer): string {
  const id = newId();
  fs.writeFileSync(exportFilePath(id), buffer);
  return id;
}

/** 删除会话/消息时同步清理生成的文件 */
export function removeExportFile(id: string): void {
  try {
    fs.unlinkSync(exportFilePath(id));
  } catch {
    // ignore
  }
}
