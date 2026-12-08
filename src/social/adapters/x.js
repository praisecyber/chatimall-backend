import crypto from 'node:crypto';
import { config } from '../../config.js';
import { SocialApiError, errorMessage, httpJson, qs } from '../http.js';

const AUTH_URL = 'https://x.com/i/oauth2/authorize';
const TOKEN_URL = 'https://api.x.com/2/oauth2/token';
const ME_URL = 'https://api.x.com/2/users/me';
const TWEETS_URL = 'https://api.x.com/2/tweets';

const scopes = ['tweet.read', 'tweet.write', 'users.read', 'offline.access'];

// X is a "public client": the token endpoint authenticates with HTTP Basic (client_id:client_secret).
const basicAuth = () =>
  `Basic ${Buffer.from(`${config.socialX.clientId}:${config.socialX.clientSecret}`).toString('base64')}`;

async function exchange(params) {
  const response = await httpJson(TOKEN_URL, {
    method: 'POST',
    headers: { Authorization: basicAuth(), 'Content-Type': 'application/x-www-form-urlencoded' },
    body: qs({ client_id: config.socialX.clientId, ...params }),
  });
  if (!response.ok || !response.data?.access_token) {
    throw new SocialApiError(errorMessage(response.data, 'X authorization failed.'), { code: 'OAUTH_FAILED' });
  }
  const data = response.data;
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || undefined,
    expiresAt: data.expires_in ? new Date(Date.now() + Number(data.expires_in) * 1000) : null,
    scopes: String(data.scope || '').split(/\s+/).filter(Boolean),
  };
}

export default {
  id: 'x',
  label: 'X',
  mediaTypes: ['text'],
  scopes,
  usesPkce: true,

  configured() {
    return Boolean(config.socialX.clientId && config.socialX.clientSecret);
  },

  authorizeUrl({ state, redirectUri, pkce }) {
    const url = `${AUTH_URL}?${qs({
      response_type: 'code',
      client_id: config.socialX.clientId,
      redirect_uri: redirectUri,
      scope: scopes.join(' '),
      state,
      code_challenge: pkce.challenge,
      code_challenge_method: pkce.method,
    })}`;
    return { url };
  },

  /** X requires PKCE; the verifier is generated here and stashed by the caller against the state. */
  newPkce() {
    const verifier = crypto.randomBytes(32).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    return { verifier, challenge, method: 'S256' };
  },

  exchangeCode({ code, redirectUri, pkce }) {
    return exchange({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: pkce?.verifier });
  },

  refresh({ refreshToken }) {
    return exchange({ grant_type: 'refresh_token', refresh_token: refreshToken });
  },

  async profile({ accessToken }) {
    const response = await httpJson(`${ME_URL}?user.fields=profile_image_url,name,username`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!response.ok || !response.data?.data?.id) {
      throw new SocialApiError(errorMessage(response.data, 'Could not read the X profile.'), { code: 'PROFILE_FAILED' });
    }
    const user = response.data.data;
    return {
      externalAccountId: String(user.id),
      displayName: String(user.name || user.username || '').slice(0, 120),
      avatarUrl: user.profile_image_url || null,
      extra: { username: user.username || '' },
    };
  },

  async publish({ accessToken, caption }) {
    const response = await httpJson(TWEETS_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: caption.slice(0, 280) }),
    });
    const id = response.data?.data?.id;
    if (!response.ok || !id) {
      throw new SocialApiError(errorMessage(response.data, 'X rejected the post.'), { code: 'PUBLISH_FAILED' });
    }
    return { remoteId: String(id), remoteUrl: `https://x.com/i/web/status/${id}` };
  },
};
