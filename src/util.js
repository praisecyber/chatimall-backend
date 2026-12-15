import crypto from 'node:crypto';

/** "+1 (555) 123-4567" -> "15551234567". Normalizes local Nigerian 11-digit numbers to 234 format. */
export function normalizePhone(input) {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  let digits = trimmed.replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('0')) {
    digits = `234${digits.slice(1)}`;
  }
  return digits.length >= 7 && digits.length <= 15 ? digits : null;
}

export function normalizeEmail(input) {
  if (typeof input !== 'string') return null;
  const email = input.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return email;
}

export function phoneEmailAccountConflict(phoneUser, emailUser, phone, email) {
  const phoneHasDifferentEmail = Boolean(phoneUser?.email && phoneUser.email !== email);
  const emailHasDifferentPhone = Boolean(emailUser?.phone && emailUser.phone !== phone);
  const accountsDiffer = Boolean(phoneUser && emailUser && String(phoneUser._id) !== String(emailUser._id));
  if (accountsDiffer) return 'ACCOUNT_DETAILS_MISMATCH';
  if (phoneHasDifferentEmail) return 'PHONE_ALREADY_USED';
  if (emailHasDifferentPhone) return 'EMAIL_ALREADY_USED';
  if (phoneUser && (!phoneUser.email || !phoneUser.emailVerifiedAt)) return 'PHONE_EMAIL_NOT_LINKED';
  return null;
}

export function hashOtp(secret, phone, code) {
  return crypto.createHmac('sha256', secret).update(`${phone}:${code}`).digest('hex');
}

export function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

export function publicEncryptionKeyId(value) {
  if (!value || value.kty !== 'EC' || value.crv !== 'P-256'
    || typeof value.x !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value.x)
    || typeof value.y !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value.y)
    || Object.hasOwn(value, 'd')) return null;
  return crypto.createHash('sha256').update(`${value.crv}:${value.x}:${value.y}`).digest('base64');
}

/**
 * Every device key an account has published. Newer builds publish a bundle
 * `{ ...jwk, devices: [{ id, jwk }] }` so several signed-in devices can read a message; older
 * builds published only a bare JWK. Mirrors the client's `normalizePublicKeys`.
 */
export function publicEncryptionKeyIds(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
  const devices = Array.isArray(value.devices) ? value.devices : null;
  const candidates = devices ? devices.map((entry) => entry?.jwk) : [value];
  const ids = [];
  for (const jwk of candidates) {
    const id = publicEncryptionKeyId(jwk);
    if (id) ids.push(id);
  }
  return ids;
}

/**
 * True when the wrapped-key boxes address exactly the members' published devices: every box names a
 * known device of one of `members`, every member owns at least one box (nobody is locked out), and
 * no device is wrapped twice. An account signed in on several devices legitimately owns several
 * boxes, so this can never be a fixed count.
 */
export function boxesCoverMembers(members, boxes) {
  const ownerByKid = new Map();
  for (const member of members) {
    for (const kid of publicEncryptionKeyIds(member.publicKey)) ownerByKid.set(kid, String(member._id));
  }
  const seen = new Set();
  const covered = new Set();
  for (const box of boxes) {
    if (seen.has(box.kid) || !ownerByKid.has(box.kid)) return false;
    seen.add(box.kid);
    covered.add(ownerByKid.get(box.kid));
  }
  return members.length > 0 && members.every((member) => covered.has(String(member._id)));
}

export function previewOf(type, body) {
  switch (type) {
    case 'text': return String(body).slice(0, 80);
    case 'image': return '📷 Photo';
    case 'video': return '🎥 Video';
    case 'voice': return '🎤 Voice note';
    default: return `📎 ${String(body).slice(0, 60) || 'File'}`;
  }
}

export const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/** Only allow media that we stored ourselves. */
export const isOwnFileUrl = (u) => typeof u === 'string' && /^\/api\/files\/[\w-]{20,}$/.test(u);

/**
 * Builds a CORS origin checker from CLIENT_ORIGINS.
 * - empty list  -> allow everything (development)
 * - exact match -> "https://chatimall.vercel.app"
 * - wildcard    -> "https://*.vercel.app" (handy for Vercel preview deployments)
 * Requests without an Origin header (mobile/native, curl) are allowed.
 */
export function makeOriginChecker(list) {
  const rules = list.map((o) => o.replace(/\/$/, ''));
  const wildcard = rules
    .filter((r) => r.includes('*'))
    .map((r) => new RegExp('^' + r.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^.]+(?:\\.[^.]+)*') + '$'));
  return (origin) => {
    if (!origin || rules.length === 0) return true;
    const o = origin.replace(/\/$/, '');
    return rules.includes(o) || wildcard.some((re) => re.test(o));
  };
}

/**
 * Pulls a platform + video id out of a TikTok or YouTube link. Returns null for anything else —
 * callers should treat that as "not a link we can embed", not throw.
 */
export function parseWatchUrl(input) {
  if (typeof input !== 'string') return null;
  let url;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^www\./, '').replace(/^m\./, '');

  if (host === 'tiktok.com' || host.endsWith('.tiktok.com')) {
    // https://www.tiktok.com/@user/video/7312345678901234567
    const m = url.pathname.match(/\/video\/(\d+)/);
    if (m) return { platform: 'tiktok', videoId: m[1] };
    return null;
  }

  if (host === 'youtube.com' || host === 'youtu.be' || host === 'youtube-nocookie.com') {
    if (host === 'youtu.be') {
      const id = url.pathname.slice(1).split('/')[0];
      return id ? { platform: 'youtube', videoId: id } : null;
    }
    if (url.pathname === '/watch') {
      const id = url.searchParams.get('v');
      return id ? { platform: 'youtube', videoId: id } : null;
    }
    const short = url.pathname.match(/^\/(shorts|embed)\/([\w-]+)/);
    if (short) return { platform: 'youtube', videoId: short[2] };
    return null;
  }

  return null;
}
