import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { hashOtp, isOwnFileUrl, makeOriginChecker, normalizeEmail, normalizePhone, parseWatchUrl, phoneEmailAccountConflict, previewOf, publicEncryptionKeyId, safeEqual } from '../src/util.js';
import { messageJson, userJson } from '../src/serialize.js';
import { privateProfileJson } from '../src/routes/_shared.js';

test('normalizePhone strips formatting and accepts any valid international code', () => {
  assert.equal(normalizePhone('+1 (555) 123-4567'), '15551234567');
  assert.equal(normalizePhone('+234 801 234 5678'), '2348012345678');
  assert.equal(normalizePhone('+44 20 7946 0958'), '442079460958');
  assert.equal(normalizePhone('12'), null);
  assert.equal(normalizePhone('1'.repeat(16)), null);
  assert.equal(normalizePhone(undefined), null);
});

test('normalizeEmail lowercases valid addresses and rejects malformed input', () => {
  assert.equal(normalizeEmail('  Example.User@Mail.COM '), 'example.user@mail.com');
  assert.equal(normalizeEmail('not-an-email'), null);
  assert.equal(normalizeEmail('user@localhost'), null);
  assert.equal(normalizeEmail('x'.repeat(250) + '@example.com'), null);
});

test('phone and email sign-in rejects identifiers already linked to different accounts', () => {
  const phoneUser = { _id: 'phone-user', phone: '2348012345678', email: 'old@example.com', emailVerifiedAt: new Date() };
  const emailUser = { _id: 'email-user', phone: '2348098765432', email: 'new@example.com' };

  assert.equal(phoneEmailAccountConflict(phoneUser, null, phoneUser.phone, 'new@example.com'), 'PHONE_ALREADY_USED');
  assert.equal(phoneEmailAccountConflict(null, emailUser, '2348012345678', emailUser.email), 'EMAIL_ALREADY_USED');
  assert.equal(phoneEmailAccountConflict(phoneUser, emailUser, phoneUser.phone, emailUser.email), 'ACCOUNT_DETAILS_MISMATCH');
  assert.equal(
    phoneEmailAccountConflict({ ...phoneUser, email: null }, null, phoneUser.phone, 'new@example.com'),
    'PHONE_EMAIL_NOT_LINKED'
  );
  assert.equal(
    phoneEmailAccountConflict(null, { ...emailUser, phone: null }, '2348012345678', emailUser.email),
    null
  );
  assert.equal(
    phoneEmailAccountConflict({ ...phoneUser, emailVerifiedAt: null }, null, phoneUser.phone, phoneUser.email),
    'PHONE_EMAIL_NOT_LINKED'
  );
});

test('otp hashing is deterministic and phone/code specific', () => {
  const a = hashOtp('s', '1555', '123456');
  assert.equal(a, hashOtp('s', '1555', '123456'));
  assert.notEqual(a, hashOtp('s', '1555', '123457'));
  assert.notEqual(a, hashOtp('s', '1556', '123456'));
  assert.ok(safeEqual(a, a));
  assert.ok(!safeEqual(a, 'short'));
});

test('production config ignores fixed test OTPs', () => {
  const child = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', "import('./src/config.js').then(({ config }) => console.log(JSON.stringify(config.testPhones)))"],
    {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: {
        ...process.env,
        NODE_ENV: 'production',
        MONGODB_URI: 'mongodb://127.0.0.1:27017/test-config',
        JWT_SECRET: 'test-secret',
        TEST_PHONES: '+2348012345678:123456',
      },
    }
  );
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(JSON.parse(child.stdout.trim()), {});
});

test('production CORS defaults allow the Android HTTPS origin', () => {
  const child = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', "import('./src/config.js').then(({ config }) => console.log(JSON.stringify(config.clientOrigins)))"],
    {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: {
        ...process.env,
        NODE_ENV: 'production',
        MONGODB_URI: 'mongodb://127.0.0.1:27017/test-config',
        JWT_SECRET: 'test-secret',
        CLIENT_ORIGINS: '',
      },
    }
  );
  assert.equal(child.status, 0, child.stderr);
  assert.ok(JSON.parse(child.stdout.trim()).includes('https://localhost'));
});

test('production CORS preserves configured origins and adds the Android HTTPS origin', () => {
  const child = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', "import('./src/config.js').then(({ config }) => console.log(JSON.stringify(config.clientOrigins)))"],
    {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: {
        ...process.env,
        NODE_ENV: 'production',
        MONGODB_URI: 'mongodb://127.0.0.1:27017/test-config',
        JWT_SECRET: 'test-secret',
        CLIENT_ORIGINS: 'https://frontend.example',
      },
    }
  );
  assert.equal(child.status, 0, child.stderr);
  const origins = JSON.parse(child.stdout.trim());
  assert.ok(origins.includes('https://frontend.example'));
  assert.ok(origins.includes('https://localhost'));
});

test('configured admin email grants admin access only after email verification', () => {
  const child = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { isUserAdmin } from './src/auth.js';
       const email = 'praisecyber2005@gmail.com';
       console.log(JSON.stringify({
         verified: isUserAdmin({ email, emailVerifiedAt: new Date() }),
         caseInsensitive: isUserAdmin({ email: email.toUpperCase(), emailVerifiedAt: new Date() }),
         unverified: isUserAdmin({ email, emailVerifiedAt: null }),
         otherEmail: isUserAdmin({ email: 'other@example.com', emailVerifiedAt: new Date() }),
       }));`,
    ],
    {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: {
        ...process.env,
        MONGODB_URI: 'mongodb://127.0.0.1:27017/test-admin-email',
        JWT_SECRET: 'test-secret',
        ADMIN_EMAILS: 'praisecyber2005@gmail.com',
      },
    }
  );
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(JSON.parse(child.stdout.trim()), {
    verified: true,
    caseInsensitive: true,
    unverified: false,
    otherEmail: false,
  });
});

test('Resend email uses the configured sender and message payload', () => {
  const script = `
    globalThis.fetch = async (url, options) => {
      console.log(JSON.stringify({ url: String(url), authorization: options.headers.Authorization === 'Bearer test-resend-key', body: options.body }));
      return { ok: true };
    };
    const { sendEmailOtp } = await import('./src/email.js');
    await sendEmailOtp('person@example.com', '123456');
  `;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: process.cwd(),
    encoding: 'utf8',
    env: {
      ...process.env,
      NODE_ENV: 'production',
      MONGODB_URI: 'mongodb://127.0.0.1:27017/test-email',
      JWT_SECRET: 'test-secret',
      EMAIL_PROVIDER: 'resend',
      RESEND_API_KEY: 'test-resend-key',
      EMAIL_FROM_ADDRESS: 'noreply@chatimall.example',
      EMAIL_WEBHOOK_URL: '',
    },
  });
  assert.equal(child.status, 0, child.stderr);
  const request = JSON.parse(child.stdout.trim());
  assert.equal(request.url, 'https://api.resend.com/emails');
  assert.equal(request.authorization, true);
  const body = JSON.parse(request.body);
  assert.deepEqual(body.to, ['person@example.com']);
  assert.equal(body.from, 'Chatimall <noreply@chatimall.example>');
  assert.match(body.text, /123456/);
});

test('only our own file urls are accepted as media', () => {
  assert.ok(isOwnFileUrl('/api/files/3f2b8c1e-4d5a-4b6c-9d7e-1a2b3c4d5e6f'));
  assert.ok(!isOwnFileUrl('https://evil.example/x.png'));
  assert.ok(!isOwnFileUrl('/api/files/../../etc/passwd'));
  assert.ok(!isOwnFileUrl(null));
});

test('encryption key ids accept only public P-256 JWKs', () => {
  const key = { kty: 'EC', crv: 'P-256', x: 'A'.repeat(43), y: 'B'.repeat(43) };
  assert.equal(publicEncryptionKeyId(key), publicEncryptionKeyId(key));
  assert.equal(publicEncryptionKeyId({ ...key, d: 'private' }), null);
  assert.equal(publicEncryptionKeyId({ ...key, crv: 'P-384' }), null);
});

test('previews and serializers', () => {
  assert.equal(previewOf('voice', ''), '🎤 Voice note');
  assert.equal(previewOf('text', 'hi'), 'hi');
  const now = new Date();
  const m = messageJson({ _id: 'a', conversation: 'c', sender: 's', type: 'text', body: 'x', createdAt: now });
  assert.equal(m.conversation_id, 'c');
  assert.equal(m.created_at, now.toISOString());
  const profile = userJson({
    _id: 'u',
    phone: '1',
    email: 'private@example.com',
    emailVerifiedAt: now,
    name: 'N',
    bio: 'b',
    lastSeen: now,
  });
  assert.equal(profile.avatar_url, null);
  assert.equal(Object.hasOwn(profile, 'email'), false);
  const privateProfile = privateProfileJson({
    _id: 'u',
    phone: '1',
    phoneVerifiedAt: now,
    email: 'private@example.com',
    emailVerifiedAt: now,
    name: 'N',
    bio: 'b',
    lastSeen: now,
  });
  assert.equal(privateProfile.email, 'private@example.com');
  assert.equal(privateProfile.email_verified, true);
  assert.equal(privateProfile.phone_verified, true);
});

test('CORS origin checker: exact, wildcard, empty list, no origin', () => {
  const open = makeOriginChecker([]);
  assert.ok(open('https://anything.example'));

  const check = makeOriginChecker(['https://chatimall.vercel.app/', 'https://*.vercel.app', 'https://localhost']);
  assert.ok(check('https://chatimall.vercel.app'));
  assert.ok(check('https://chatimall-git-main-team.vercel.app'));
  assert.ok(check('https://localhost'));
  assert.ok(check(undefined)); // native app / curl
  assert.ok(!check('https://evil.example'));
  assert.ok(!check('https://vercel.app.evil.example'));
  assert.ok(!check('http://chatimall.vercel.app')); // wrong scheme
});

test('parseWatchUrl: TikTok links', () => {
  assert.deepEqual(parseWatchUrl('https://www.tiktok.com/@user/video/7312345678901234567'), {
    platform: 'tiktok',
    videoId: '7312345678901234567',
  });
  assert.deepEqual(parseWatchUrl('https://tiktok.com/@user/video/123'), { platform: 'tiktok', videoId: '123' });
  assert.equal(parseWatchUrl('https://www.tiktok.com/@user'), null); // profile, not a video
  assert.equal(parseWatchUrl('https://vm.tiktok.com/ZMabc123/'), null); // short link — not resolvable without a fetch
});

test('parseWatchUrl: YouTube links', () => {
  assert.deepEqual(parseWatchUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), {
    platform: 'youtube',
    videoId: 'dQw4w9WgXcQ',
  });
  assert.deepEqual(parseWatchUrl('https://youtu.be/dQw4w9WgXcQ'), { platform: 'youtube', videoId: 'dQw4w9WgXcQ' });
  assert.deepEqual(parseWatchUrl('https://www.youtube.com/shorts/abc123XYZ_-'), {
    platform: 'youtube',
    videoId: 'abc123XYZ_-',
  });
  assert.equal(parseWatchUrl('https://www.youtube.com/'), null);
});

test('parseWatchUrl: rejects everything else', () => {
  assert.equal(parseWatchUrl('https://example.com/video/123'), null);
  assert.equal(parseWatchUrl('not a url'), null);
  assert.equal(parseWatchUrl(''), null);
  assert.equal(parseWatchUrl(null), null);
  assert.equal(parseWatchUrl(undefined), null);
});
