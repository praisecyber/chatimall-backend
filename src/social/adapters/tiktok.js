import { config } from '../../config.js';
import { SocialApiError, errorMessage, httpJson, qs } from '../http.js';

const AUTH_URL = 'https://www.tiktok.com/v2/auth/authorize/';
const TOKEN_URL = 'https://open.tiktokapis.com/v2/oauth/token/';
const USERINFO_URL = 'https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name,avatar_url';
const PUBLISH_INIT_URL = 'https://open.tiktokapis.com/v2/post/publish/video/init/';

// video.publish is required to post; user.info.basic to show who's connected.
const scopes = ['user.info.basic', 'video.publish'];

async function tokenRequest(params) {
  const response = await httpJson(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Cache-Control': 'no-cache' },
    body: qs({ client_key: config.tiktokClientKey, client_secret: config.tiktokClientSecret, ...params }),
  });
  if (!response.ok || response.data?.error || !response.data?.access_token) {
    throw new SocialApiError(errorMessage(response.data, 'TikTok authorization failed.'), { code: 'OAUTH_FAILED' });
  }
  const data = response.data;
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || undefined,
    expiresAt: data.expires_in ? new Date(Date.now() + Number(data.expires_in) * 1000) : null,
    refreshExpiresAt: data.refresh_expires_in ? new Date(Date.now() + Number(data.refresh_expires_in) * 1000) : null,
    scopes: String(data.scope || '').split(/[\s,]+/).filter(Boolean),
    extra: { openId: data.open_id || '' },
  };
}

export default {
  id: 'tiktok',
  label: 'TikTok',
  mediaTypes: ['video'],
  scopes,

  configured() {
    return Boolean(config.tiktokClientKey && config.tiktokClientSecret);
  },

  authorizeUrl({ state, redirectUri }) {
    const url = `${AUTH_URL}?${qs({
      client_key: config.tiktokClientKey,
      response_type: 'code',
      scope: scopes.join(','),
      redirect_uri: redirectUri,
      state,
    })}`;
    return { url };
  },

  exchangeCode({ code, redirectUri }) {
    return tokenRequest({ code, grant_type: 'authorization_code', redirect_uri: redirectUri });
  },

  refresh({ refreshToken }) {
    return tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken });
  },

  async profile({ accessToken, connection }) {
    const response = await httpJson(USERINFO_URL, { headers: { Authorization: `Bearer ${accessToken}` } });
    const user = response.data?.data?.user;
    return {
      externalAccountId: String(user?.open_id || connection.extra?.openId || ''),
      displayName: String(user?.display_name || 'TikTok').slice(0, 120),
      avatarUrl: user?.avatar_url || null,
      extra: {},
    };
  },

  // TikTok pulls the video from a public URL (PULL_FROM_URL). Until the app passes TikTok's audit,
  // posts are forced to SELF_ONLY (private) — change privacy_level once the app is approved.
  async publish({ accessToken, caption, mediaUrl, mediaType }) {
    if (mediaType !== 'video' || !mediaUrl) {
      throw new SocialApiError('TikTok needs a video to post.', { code: 'MEDIA_REQUIRED' });
    }
    const response = await httpJson(PUBLISH_INIT_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify({
        post_info: { title: caption.slice(0, 150), privacy_level: 'SELF_ONLY' },
        source_info: { source: 'PULL_FROM_URL', video_url: mediaUrl },
      }),
    });
    const publishId = response.data?.data?.publish_id;
    if (!response.ok || !publishId) {
      throw new SocialApiError(errorMessage(response.data, 'TikTok rejected the post.'), { code: 'PUBLISH_FAILED' });
    }
    return { remoteId: String(publishId), remoteUrl: null };
  },
};
