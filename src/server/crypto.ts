import crypto from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const KEY_SALT = 'campuspulse-institutional-mail-v1';

function getEncryptionKeyMaterial(): string | null {
  const key = process.env['MAIL_ENCRYPTION_KEY']?.trim() || process.env['SESSION_SECRET']?.trim();
  return key && key.length >= 16 ? key : null;
}

export function hasPersistentEncryptionKey(): boolean {
  return getEncryptionKeyMaterial() !== null;
}

function deriveKey(secretMaterial: string): Buffer {
  return crypto.scryptSync(secretMaterial, KEY_SALT, 32);
}

/**
 * Encrypts sensitive operational credentials (such as institutional Gmail App Passwords)
 * using AES-256-GCM before persisting to PostgreSQL.
 */
export function encryptSecret(plaintext: string): string {
  const material = getEncryptionKeyMaterial();
  if (!material) {
    throw new Error(
      'Set SESSION_SECRET or MAIL_ENCRYPTION_KEY (minimum 16 characters) in .env before storing encrypted SMTP credentials.',
    );
  }
  const key = deriveKey(material);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `v1:${iv.toString('base64url')}:${authTag.toString('base64url')}:${encrypted.toString('base64url')}`;
}

export function decryptSecret(ciphertext: string): string {
  const material = getEncryptionKeyMaterial();
  if (!material) {
    throw new Error(
      'SESSION_SECRET or MAIL_ENCRYPTION_KEY is required to decrypt stored SMTP credentials.',
    );
  }
  const parts = ciphertext.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Stored secret payload format is invalid.');
  }
  const [, ivB64, tagB64, dataB64] = parts;
  const key = deriveKey(material);
  const decipher = crypto.createDecipheriv(ALGORITHM, key, Buffer.from(ivB64, 'base64url'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataB64, 'base64url')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

export function maskEmailAddress(email: string): string {
  const trimmed = email.trim();
  const atIdx = trimmed.indexOf('@');
  if (atIdx <= 1) return trimmed ? `***${trimmed.slice(atIdx)}` : '';
  const local = trimmed.slice(0, atIdx);
  const domain = trimmed.slice(atIdx);
  const visible = local.slice(0, Math.min(2, local.length));
  return `${visible}${'*'.repeat(Math.max(2, local.length - visible.length))}${domain}`;
}
