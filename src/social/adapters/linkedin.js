import { config } from '../../config.js';
import { SocialApiError, errorMessage, httpBytes, httpJson, qs } from '../http.js';

const API_VERSION = '202411'; // LinkedIn-Version header; bump when LinkedIn deprecates a version
const AUTH_URL = 'https://www.linkedin.com/oauth/v2/authorization';
const TOKEN_URL = 'https://www.linkedin.com/oauth/v2/accessToken';
const USERINFO_URL = 'https://api.linkedin.com/v2/userinfo';
const POSTS_URL = 'https://api.linkedin.com/rest/posts';
const IMAGES_URL = 'https://api.linkedin.com/rest/images';

const scopes = ['openid', 'profile', 'w_member_social'];

const restHeaders = (accessToken) => ({
  Authorization: `Bearer ${accessToken}`,
  'LinkedIn-Version': API_VERSION,
  'X-Restli-Protocol-Version': '2.0.0',
  'Content-Type': 'application/json',
});

async function exchange(params, redirectUri) {
  const response = await httpJson(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: qs({
      client_id: config.socialLinkedin.clientId,
      client_secret: config.socialLinkedin.clientSecret,
      redirect_uri: redirectUri,
      ...params,
    }),
  });
  if (!response.ok || !response.data?.access_token) {
    throw new SocialApiError(errorMessage(response.data, 'LinkedIn authorization failed.'), { code: 'OAUTH_FAILED' });
  }
  const data = response.data;
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || undefined,
    expiresAt: data.expires_in ? new Date(Date.now() + Number(data.expires_in) * 1000) : null,
    refreshExpiresAt: data.refresh_token_expires_in
      ? new Date(Date.now() + Number(data.refresh_token_expires_in) * 1000)
      : null,
    scopes: String(data.scope || '').split(/[\s,]+/).filter(Boolean),
  };
}

export default {
  id: 'linkedin',
  label: 'LinkedIn',
  mediaTypes: ['text', 'image'],
  scopes,

  configured() {
    return Boolean(config.socialLinkedin.clientId && config.socialLinkedin.clientSecret);
  },

  authorizeUrl({ state, redirectUri }) {
    const url = `${AUTH_URL}?${qs({
      response_type: 'code',
      client_id: config.socialLinkedin.clientId,
      redirect_uri: redirectUri,
      state,
      scope: scopes.join(' '),
    })}`;
    return { url };
  },

  exchangeCode({ code, redirectUri }) {
    return exchange({ grant_type: 'authorization_code', code }, redirectUri);
  },

  refresh({ refreshToken }) {
    return exchange({ grant_type: 'refresh_token', refresh_token: refreshToken }, undefined);
  },

  async profile({ accessToken }) {
    const response = await httpJson(USERINFO_URL, { headers: { Authorization: `Bearer ${accessToken}` } });
    if (!response.ok || !response.data?.sub) {
      throw new SocialApiError(errorMessage(response.data, 'Could not read the LinkedIn profile.'), { code: 'PROFILE_FAILED' });
    }
    return {
      externalAccountId: String(response.data.sub),
      displayName: String(response.data.name || '').slice(0, 120),
      avatarUrl: response.data.picture || null,
      extra: {},
    };
  },

  async publish({ connection, accessToken, caption, mediaUrl, mediaType }) {
    const author = `urn:li:person:${connection.externalAccountId}`;
    const body = {
      author,
      commentary: caption,
      visibility: 'PUBLIC',
      distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] },
      lifecycleState: 'PUBLISHED',
      isReshareDisabledByAuthor: false,
    };

    // Image posts first register an upload, push the bytes, then reference the asset in the post.
    if (mediaType === 'image' && mediaUrl) {
      const init = await httpJson(`${IMAGES_URL}?action=initializeUpload`, {
        method: 'POST',
        headers: restHeaders(accessToken),
        body: JSON.stringify({ initializeUploadRequest: { owner: author } }),
      });
      const uploadUrl = init.data?.value?.uploadUrl;
      const imageUrn = init.data?.value?.image;
      if (!init.ok || !uploadUrl || !imageUrn) {
        throw new SocialApiError(errorMessage(init.data, 'LinkedIn rejected the image upload.'), { code: 'MEDIA_UPLOAD_FAILED' });
      }
      const { bytes, contentType } = await httpBytes(mediaUrl);
      const put = await fetch(uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': contentType },
        body: bytes,
        signal: AbortSignal.timeout(60_000),
      });
      if (!put.ok) {
        throw new SocialApiError('LinkedIn rejected the image upload.', { code: 'MEDIA_UPLOAD_FAILED' });
      }
      body.content = { media: { id: imageUrn, title: (caption || 'Chatimall').slice(0, 200) } };
    }

    const response = await httpJson(POSTS_URL, { method: 'POST', headers: restHeaders(accessToken), body: JSON.stringify(body) });
    const urn = response.headers.get('x-restli-id') || response.headers.get('x-linkedin-id');
    if (!response.ok && !urn) {
      throw new SocialApiError(errorMessage(response.data, 'LinkedIn rejected the post.'), { code: 'PUBLISH_FAILED' });
    }
    return {
      remoteId: urn || null,
      remoteUrl: urn ? `https://www.linkedin.com/feed/update/${urn}` : null,
    };
  },
};
