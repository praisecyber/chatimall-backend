import { config } from '../../config.js';
import { SocialApiError, errorMessage, httpBytes, httpJson, qs } from '../http.js';

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const CHANNELS_URL = 'https://www.googleapis.com/youtube/v3/channels';
const UPLOAD_URL = 'https://www.googleapis.com/upload/youtube/v3/videos';

const scopes = ['https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube.readonly'];

async function tokenRequest(params) {
  const response = await httpJson(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: qs({ client_id: config.socialGoogle.clientId, client_secret: config.socialGoogle.clientSecret, ...params }),
  });
  if (!response.ok || !response.data?.access_token) {
    throw new SocialApiError(errorMessage(response.data, 'Google authorization failed.'), { code: 'OAUTH_FAILED' });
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
  id: 'youtube',
  label: 'YouTube',
  mediaTypes: ['video'],
  scopes,

  configured() {
    return Boolean(config.socialGoogle.clientId && config.socialGoogle.clientSecret);
  },

  authorizeUrl({ state, redirectUri }) {
    const url = `${AUTH_URL}?${qs({
      client_id: config.socialGoogle.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: scopes.join(' '),
      access_type: 'offline',
      prompt: 'consent',
      state,
    })}`;
    return { url };
  },

  exchangeCode({ code, redirectUri }) {
    return tokenRequest({ code, redirect_uri: redirectUri, grant_type: 'authorization_code' });
  },

  refresh({ refreshToken }) {
    return tokenRequest({ refresh_token: refreshToken, grant_type: 'refresh_token' });
  },

  async profile({ accessToken }) {
    const response = await httpJson(`${CHANNELS_URL}?${qs({ part: 'snippet', mine: 'true', access_token: accessToken })}`);
    const item = response.data?.items?.[0];
    if (!response.ok || !item) {
      throw new SocialApiError(errorMessage(response.data, 'No YouTube channel found for this account.'), { code: 'NO_CHANNEL' });
    }
    return {
      externalAccountId: String(item.id),
      displayName: String(item.snippet?.title || 'YouTube').slice(0, 120),
      avatarUrl: item.snippet?.thumbnails?.default?.url || null,
      extra: {},
    };
  },

  // Uploads the video to the user's channel via a resumable session (one PUT, since we hold the bytes).
  async publish({ accessToken, caption, mediaUrl, mediaType }) {
    if (mediaType !== 'video' || !mediaUrl) {
      throw new SocialApiError('YouTube needs a video to upload.', { code: 'MEDIA_REQUIRED' });
    }
    const { bytes, contentType } = await httpBytes(mediaUrl, { timeoutMs: 120_000 });
    const metadata = {
      snippet: { title: (caption || 'Chatimall video').slice(0, 100), description: caption.slice(0, 5000) },
      status: { privacyStatus: 'public', selfDeclaredMadeForKids: false },
    };

    const init = await fetch(`${UPLOAD_URL}?uploadType=resumable&part=snippet,status`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': contentType,
        'X-Upload-Content-Length': String(bytes.length),
      },
      body: JSON.stringify(metadata),
      signal: AbortSignal.timeout(20_000),
    });
    if (!init.ok) {
      const text = await init.text().catch(() => '');
      throw new SocialApiError(text.slice(0, 300) || 'YouTube rejected the upload.', { code: 'PUBLISH_FAILED' });
    }
    const location = init.headers.get('location');
    if (!location) throw new SocialApiError('YouTube did not start the upload.', { code: 'PUBLISH_FAILED' });

    const upload = await fetch(location, {
      method: 'PUT',
      headers: { 'Content-Type': contentType, 'Content-Length': String(bytes.length) },
      body: bytes,
      signal: AbortSignal.timeout(300_000),
    });
    const data = await upload.json().catch(() => null);
    if (!upload.ok || !data?.id) {
      throw new SocialApiError(errorMessage(data, 'YouTube upload failed.'), { code: 'PUBLISH_FAILED' });
    }
    return { remoteId: String(data.id), remoteUrl: `https://youtu.be/${data.id}` };
  },
};
