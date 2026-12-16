import 'dotenv/config';

const need = (keys) => {
  if (!Array.isArray(keys)) keys = [keys];
  const missing = keys.filter((k) => !process.env[k]);
  if (missing.length > 0) {
    console.error(
      `Missing required environment variable(s): ${missing.join(', ')}.\n` +
        `Copy .env.example to .env and fill them in, or add them in the Render Environment tab.`
    );
    process.exit(1);
  }
  const [first] = keys;
  return keys.length === 1 ? process.env[first] : Object.fromEntries(keys.map((k) => [k, process.env[k]]));
};

const nodeEnv = (process.env.NODE_ENV || 'development').toLowerCase();
const emailProvider = process.env.EMAIL_PROVIDER || 'webhook';
if (!['webhook', 'resend'].includes(emailProvider)) {
  throw new Error('EMAIL_PROVIDER must be either "webhook" or "resend".');
}

const DEFAULT_CLIENT_ORIGINS_PRODUCTION = [
  'https://chatimall-frontend.vercel.app',
  'https://*.vercel.app',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'https://localhost',
  'capacitor://localhost',
  'http://localhost',
  'http://127.0.0.1',
];

const envClientOrigins = (process.env.CLIENT_ORIGINS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

// In development, an empty CLIENT_ORIGINS means "allow everything" (old behavior).
// In production, an empty CLIENT_ORIGINS falls back to the safe list above so a
// forgotten env var never accidentally opens CORS to the whole internet AND never
// blocks the default Vercel frontend + local dev + Capacitor Android wrapper.
const computedClientOrigins =
  nodeEnv === 'development'
    ? envClientOrigins
    : [...new Set([...(envClientOrigins.length > 0 ? envClientOrigins : DEFAULT_CLIENT_ORIGINS_PRODUCTION), 'https://localhost'])];

const configuredTestPhones = {};
for (const pair of (process.env.TEST_PHONES || '').split(',')) {
  const [phone, code] = pair.split(':').map((s) => s?.trim());
  if (phone && code) configuredTestPhones[phone.replace(/\D/g, '')] = code;
}
const testPhones = nodeEnv === 'production' ? {} : configuredTestPhones;
if (nodeEnv === 'production' && Object.keys(configuredTestPhones).length > 0) {
  console.error('[config] TEST_PHONES is ignored in production; remove it from the environment.');
}

const configuredAdminPhones = (process.env.ADMIN_PHONES || '')
  .split(',')
  .map((p) => p.replace(/\D/g, ''))
  .filter(Boolean);

const configuredAdminEmails = (process.env.ADMIN_EMAILS || 'praisecyber2005@gmail.com')
  .split(',')
  .map((email) => email.trim().toLowerCase())
  .filter(Boolean);

const { MONGODB_URI: mongoUri, JWT_SECRET: jwtSecret } = need(['MONGODB_URI', 'JWT_SECRET']);

export const config = {
  adminPhones: configuredAdminPhones,
  adminEmails: configuredAdminEmails,
  nodeEnv,
  port: Number(process.env.PORT || 4000),
  mongoUri,
  jwtSecret,
  clientOrigins: computedClientOrigins,
  emailWebhookUrl: process.env.EMAIL_WEBHOOK_URL || '',
  emailWebhookToken: process.env.EMAIL_WEBHOOK_TOKEN || '',
  emailProvider,
  resendApiKey: process.env.RESEND_API_KEY || '',
  emailFromAddress: process.env.EMAIL_FROM_ADDRESS || '',
  devOtpEcho: process.env.DEV_OTP_ECHO === 'true' && nodeEnv !== 'production',
  testPhones,
  // Base URL of the voice-translation microservice (translate-service/). Optional: if it's
  // not reachable, voice notes just behave like before — no translation, no crash.
  translateServiceUrl: process.env.TRANSLATE_SERVICE_URL || 'http://localhost:8787',
  tiktokClientKey: process.env.TIKTOK_CLIENT_KEY || '',
  tiktokClientSecret: process.env.TIKTOK_CLIENT_SECRET || '',
  tiktokRedirectUri: process.env.TIKTOK_REDIRECT_URI || '',
  tiktokFrontendUrl: process.env.TIKTOK_FRONTEND_URL || 'https://chatimall-frontend.vercel.app',
  tiktokTokenEncryptionKey: process.env.TIKTOK_TOKEN_ENCRYPTION_KEY || '',
  // ---- OPay Cashier (order payments; all optional) ----
  // Empty credentials just means payments are unavailable — the server still boots.
  opayMerchantId: process.env.OPAY_MERCHANT_ID || '',
  opayPublicKey: process.env.OPAY_PUBLIC_KEY || '',
  opayPrivateKey: process.env.OPAY_PRIVATE_KEY || '',
  opayBaseUrl: (process.env.OPAY_BASE_URL || 'https://api.opaycheckout.com/api/v1/international').replace(/\/+$/, ''),
  opayCountry: process.env.OPAY_COUNTRY || 'NG',
  opayCurrency: process.env.OPAY_CURRENCY || 'USD',
  opayCallbackUrl: process.env.OPAY_CALLBACK_URL || '',
  opayReturnUrl: process.env.OPAY_RETURN_URL || '',
  opayCancelUrl: process.env.OPAY_CANCEL_URL || '',
  // Shown to whoever settles the seller payout by hand after an escrow release.
  opayPayoutNote: process.env.OPAY_PAYOUT_NOTE || '',
  // ---- Social cross-posting (all optional) ----
  // Empty credentials just mean Chatimall can't publish to that network yet — the server still
  // boots and the scheduler keeps running. Fill these in as each platform's app is approved.
  socialSchedulerEnabled: process.env.SOCIAL_SCHEDULER_ENABLED !== 'false',
  socialSchedulerIntervalMs: Number(process.env.SOCIAL_SCHEDULER_INTERVAL_MS || 30_000),
  // Dry-run: pretend every network is connected and mark posts published without calling any API.
  // Dev/testing only — never enable in production.
  socialSimulate: process.env.SOCIAL_SIMULATE === 'true' && nodeEnv !== 'production',
  socialMaxAttempts: Number(process.env.SOCIAL_MAX_ATTEMPTS || 3),
  socialRetryDelayMs: Number(process.env.SOCIAL_RETRY_DELAY_MS || 5 * 60_000),
  socialX: { clientId: process.env.X_CLIENT_ID || '', clientSecret: process.env.X_CLIENT_SECRET || '' },
  socialMeta: { appId: process.env.META_APP_ID || '', appSecret: process.env.META_APP_SECRET || '' },
  socialLinkedin: { clientId: process.env.LINKEDIN_CLIENT_ID || '', clientSecret: process.env.LINKEDIN_CLIENT_SECRET || '' },
  socialGoogle: { clientId: process.env.GOOGLE_CLIENT_ID || '', clientSecret: process.env.GOOGLE_CLIENT_SECRET || '' },
  socialWhatsapp: { token: process.env.WHATSAPP_TOKEN || '', phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID || '' },
  // ---- Social account connections (per-user OAuth) ----
  // Base64 32-byte key used to encrypt the social tokens we store. Generate with:
  //   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
  // Without it, users simply can't connect accounts (publishing reports NOT_CONFIGURED).
  socialTokenEncryptionKey: process.env.SOCIAL_TOKEN_ENCRYPTION_KEY || '',
  // Where networks send the user back after they authorize. Must match the redirect URI registered
  // in each developer app. Defaults to this server's own /api/social/connect/<platform>/callback.
  socialRedirectBase: (
    process.env.SOCIAL_REDIRECT_BASE ||
    process.env.PUBLIC_URL ||
    process.env.RENDER_EXTERNAL_URL ||
    `http://localhost:${process.env.PORT || 4000}`
  ).replace(/\/$/, ''),
  // Where the "connected" callback page sends the user back to in the app.
  socialFrontendUrl: process.env.SOCIAL_FRONTEND_URL || 'https://chatimall-frontend.vercel.app',
  // ---- 24/7 Support assistant (optional) ----
  // Groq API key. Empty is fine: the support chat still greets the member, escalates to a human
  // ticket, and tells them the team will follow up — it just can't answer questions automatically.
  // Set GROQ_API_KEY in the Render Environment tab to enable replies. Get a free key at
  // https://console.groq.com/keys.
  groqApiKey: process.env.GROQ_API_KEY || '',
  groqModel: process.env.GROQ_MODEL || 'openai/gpt-oss-120b',
};

/** True only when the OPay merchant id and both keys are present — i.e. we can actually take an order. */
export function opayConfigured() {
  return Boolean(config.opayMerchantId && config.opayPublicKey && config.opayPrivateKey);
}

if (config.tiktokTokenEncryptionKey) {
  const encryptionKey = Buffer.from(config.tiktokTokenEncryptionKey, 'base64');
  if (encryptionKey.length !== 32) {
    throw new Error('TIKTOK_TOKEN_ENCRYPTION_KEY must be a base64-encoded 32-byte key.');
  }
}

if (config.socialTokenEncryptionKey) {
  const socialKey = Buffer.from(config.socialTokenEncryptionKey, 'base64');
  if (socialKey.length !== 32) {
    throw new Error('SOCIAL_TOKEN_ENCRYPTION_KEY must be a base64-encoded 32-byte key.');
  }
}
