import 'dotenv/config';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';

const rootDir = path.resolve(__dirname, '..', '..', '..');

export const config = {
  port: Number(process.env.PORT || 3001),
  dataDir: path.resolve(process.env.DATA_DIR || path.join(rootDir, 'data')),
  webDist: path.resolve(process.env.WEB_DIST || path.join(rootDir, 'web', 'dist')),
  cookieSecure: process.env.COOKIE_SECURE === 'true',
  maxUploadMb: Number(process.env.MAX_UPLOAD_MB || 150),
  sessionDays: Number(process.env.SESSION_DAYS || 14),
};

fs.mkdirSync(config.dataDir, { recursive: true });

/** APP_SECRET is used to encrypt provider API keys at rest. */
function resolveSecret(): Buffer {
  const fromEnv = process.env.APP_SECRET?.trim();
  if (fromEnv && fromEnv.length >= 16) {
    return crypto.createHash('sha256').update(fromEnv).digest();
  }
  const keyFile = path.join(config.dataDir, '.secret');
  if (fs.existsSync(keyFile)) {
    return Buffer.from(fs.readFileSync(keyFile, 'utf8').trim(), 'hex');
  }
  const generated = crypto.randomBytes(32);
  fs.writeFileSync(keyFile, generated.toString('hex'), { mode: 0o600 });
  return generated;
}

export const appSecret = resolveSecret();
export const isProd = process.env.NODE_ENV === 'production';
