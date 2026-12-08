import crypto from 'node:crypto';
import { config } from '../config.js';

// Social tokens are secrets: they let anyone act as the user on that network. We never store them
// in plain text — same AES-256-GCM scheme the TikTok connector uses, with its own key so the two
// features can be rotated independently.

function key() {
  const buffer = Buffer.from(config.socialTokenEncryptionKey || '', 'base64');
  return buffer.length === 32 ? buffer : null;
}

/** Whether account-connecting is available at all (i.e. a valid encryption key is configured). */
export function socialConnectionsEnabled() {
  return key() !== null;
}

/** `iv.authTag.ciphertext`, each base64url. Throws if no key is configured. */
export function encryptToken(value) {
  const secret = key();
  if (!secret) throw new Error('SOCIAL_TOKEN_ENCRYPTION_KEY is not configured.');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', secret, iv);
  const encrypted = Buffer.concat([cipher.update(String(value), 'utf8'), cipher.final()]);
  return `${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${encrypted.toString('base64url')}`;
}

export function decryptToken(value) {
  const secret = key();
  if (!secret) throw new Error('SOCIAL_TOKEN_ENCRYPTION_KEY is not configured.');
  const [ivPart, tagPart, encryptedPart] = String(value || '').split('.');
  if (!ivPart || !tagPart || !encryptedPart) throw new Error('Stored social token is malformed.');
  const decipher = crypto.createDecipheriv('aes-256-gcm', secret, Buffer.from(ivPart, 'base64url'));
  decipher.setAuthTag(Buffer.from(tagPart, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(encryptedPart, 'base64url')), decipher.final()]).toString('utf8');
}
