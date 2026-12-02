# Chatimall — Backend

Node + Express + MongoDB backend for Chatimall (API, realtime sockets, auth, voice-note translation pipeline).

The frontend + translate-service + shared docs live in the sibling repo: `chatimall` (or whatever you named the root-level repo).

## Local setup

```bash
npm install
cp .env.example .env          # copy .env.example if present; otherwise copy .env and edit
# Edit .env — fill in MONGODB_URI and JWT_SECRET at minimum
npm run dev                   # listens on http://localhost:4000
# API docs: http://localhost:4000/api/docs
```

Run tests:
```bash
npm test
```

## Environment variables

| Variable | Required | Notes |
|---|---|---|
| `PORT` | no (default 4000) | HTTP listen port |
| `MONGODB_URI` | **yes** | MongoDB or Atlas connection string |
| `JWT_SECRET` | **yes** | Signing secret for auth tokens — generate with `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"` |
| `ADMIN_EMAILS` | no | Comma-separated verified email addresses with super-admin access; defaults to `praisecyber2005@gmail.com`. The address must already be linked and verified on its account |
| `CLIENT_ORIGINS` | recommended | Comma-separated CORS origins (e.g. `http://localhost:5173,https://chatimall.vercel.app`) |
| `TRANSLATE_SERVICE_URL` | no (default `http://localhost:8787`) | Python translate-service for voice-note transcription/translation; leave unset to disable |
| `FCM_SERVICE_ACCOUNT` | no | Firebase push notifications (JSON string) |
| `TIKTOK_CLIENT_KEY` | when enabling TikTok linking | TikTok developer app client key |
| `TIKTOK_CLIENT_SECRET` | when enabling TikTok linking | TikTok developer app secret; keep private |
| `TIKTOK_REDIRECT_URI` | when enabling TikTok linking | Exact HTTPS callback registered in Login Kit, e.g. `https://YOUR_BACKEND_HOST/api/tiktok/callback` |
| `TIKTOK_TOKEN_ENCRYPTION_KEY` | when enabling TikTok linking | Base64-encoded 32-byte key used to encrypt stored TikTok tokens; generate with `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` and keep stable |
| `TIKTOK_FRONTEND_URL` | no | Chatimall frontend URL shown after TikTok authorization |
| `EMAIL_PROVIDER` | no (default `webhook`) | `resend` to send sign-in codes using Resend, or `webhook` |
| `RESEND_API_KEY` | when using `resend` | Resend API key with permission to send mail; keep private |
| `EMAIL_FROM_ADDRESS` | when using `resend` | Sender address on a domain verified in Resend |
| `EMAIL_WEBHOOK_URL` | when using `webhook` | Email gateway endpoint |
| `EMAIL_WEBHOOK_TOKEN` | optional | Bearer token for the email gateway |

The Admin Panel's bulk reset is available in production only to super-admins and requires the exact confirmation `RESET NON-ADMIN DATA`. It permanently removes non-admin accounts and their associated app data while preserving staff/admin accounts and system settings. This action is destructive; protect super-admin credentials carefully. Admin email matching never creates an account or bypasses sign-in: the matching account must already have that email verified.

### Production branding

The Release Center can update the public app name, tagline, in-app logo, and in-app startup image.
Brand settings are stored in the `system_settings` AppConfig record in MongoDB; uploaded PNG, JPG,
WebP, and sanitized SVG files (up to 5 MB each) are stored in the separate `brandingAssets` GridFS
bucket. SVG files are restricted to supported vector shapes, with scripts and external resources
rejected. Only super-admins can edit or upload branding. `GET /api/branding` serves the public
settings, and the public asset URLs are immutable and cacheable.

These settings affect the web UI and the in-app screens after they fetch the backend configuration.
They do not change Android launcher icons, the operating-system splash screen, or the Windows
installer icon; those remain packaged assets and require a native build change and a new release.

Email OTP is the only one-time-code delivery method. Users can sign in with a verified email address or use the phone-plus-email flow to access or create a phone account. Two-step verification codes are also sent to the account's verified email.

Phone-first sign-in sends its one-time code through `EMAIL_PROVIDER`. For an existing phone account, the code is sent only to that account's already-linked, verified email. If a phone account has no verified email, this flow will not send a code to an arbitrary address; link an email from an authenticated session or use account support. Completing the email OTP marks the submitted phone as confirmed for that account and enables phone-based discovery. Changing or confirming a phone in Settings also sends a code to the account's verified email. This confirms access to the email inbox and the account's association with the phone; it does not prove possession of the phone's SIM. A phone or email already linked to a different account is rejected.

Account recovery is also available from the phone/email sign-in screen. It uses the entered phone only to locate an existing account and sends a recovery code only to that account's already-linked, verified email. It does not attach a new phone or accept an alternate email. The request response does not reveal whether the phone is registered. Users must still enter the code from the linked inbox and their account security PIN when two-factor authentication is enabled.

To send email with Resend, verify a sending domain and create an API key, then set `EMAIL_PROVIDER=resend`, `RESEND_API_KEY`, and `EMAIL_FROM_ADDRESS` in the backend environment.

TikTok account linking requires an approved TikTok developer app with Login Kit and Display API access for `user.info.basic` and `video.list`. Set the four TikTok backend variables above only after TikTok approves the app, and register the exact value of `TIKTOK_REDIRECT_URI` in the TikTok app configuration. OAuth tokens are encrypted in MongoDB using `TIKTOK_TOKEN_ENCRYPTION_KEY`; do not rotate that key while linked accounts exist unless you first disconnect/reconnect them. Research and Commercial Content APIs are researcher-restricted, TikTok Minis requires partner onboarding, and Data Portability is region-limited; these are not enabled by this integration.

## Deploy to Render (standalone backend repo)

Render recommends pinning Node versions with an **environment variable** — that overrides package.json engines and guarantees a stable runtime.

In the Render dashboard → `chatimall-backend` → Environment → add these:

| Variable | Value | Purpose |
|---|---|---|
| `NODE_VERSION` | `20` | **Always set this.** Tells Render to use Node.js 20 LTS (avoids picking bleeding-edge Node 22/26 which may crash on boot). |
| `MONGODB_URI` | `mongodb+srv://...` | MongoDB Atlas connection string (required) |
| `JWT_SECRET` | random 96-char hex | Auth signing secret — generate with `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"` |
| `CLIENT_ORIGINS` | `https://chatimall-frontend-XXXX.vercel.app,https://*.vercel.app,http://localhost:5173` | CORS allowlist — set this to your live Vercel URL(s) or browser API calls fail |
| `EMAIL_PROVIDER` | `resend` | Use Resend for sign-in code emails |
| `RESEND_API_KEY` | secret | Resend API key with mail-sending permission |
| `EMAIL_FROM_ADDRESS` | verified sender | Sender address on a domain verified in Resend |
| `DEV_OTP_ECHO` | `false` in production | Set `true` only for quick local smoke tests (returns the OTP in the HTTP response) |
| `TEST_PHONES` | leave unset in production | Fixed-code test phones are ignored in production |
| `TRANSLATE_SERVICE_URL` | optional | URL of the Python translate-service; voice notes work fine without it, just no translation |

Render service settings (already defaults for Node, but double-check):

| Setting | Value |
|---|---|
| Runtime | Node |
| Build Command | `npm install` |
| Start Command | `npm start` |
| Health Check Path | `/api/health` |

Save env vars → Render auto-triggers a fresh deploy. Wait for the deploy log to show these three lines:
```
MongoDB connected
Chatimall server listening on :10000   (Render sets PORT internally — the exact number varies)
Node.js version: v20.x.x
```

## Deploy (Render Blueprint via the meta repo)

The root `chatimall` repo (https://github.com/praisecyber/chatimall) contains `render.yaml` which already sets NODE_VERSION=20, the correct build/start commands, and the health check path. Use Blueprint if you want Render to prompt for all env vars on first setup.
