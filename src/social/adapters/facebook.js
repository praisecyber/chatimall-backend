import { GRAPH, metaAuthorizeUrl, metaConfigured, metaExchangeUserToken, metaPages } from './meta-oauth.js';
import { SocialApiError, errorMessage, httpJson, qs } from '../http.js';

const scopes = ['public_profile', 'pages_show_list', 'pages_read_engagement', 'pages_manage_posts'];

export default {
  id: 'facebook',
  label: 'Facebook',
  mediaTypes: ['text', 'image'],
  scopes,

  configured: metaConfigured,

  authorizeUrl({ state, redirectUri }) {
    return { url: metaAuthorizeUrl({ state, redirectUri, scopes }) };
  },

  // A post goes out as the Page, not the person — so we exchange the login for the Page's own
  // long-lived token, which is what we then store and publish with.
  async exchangeCode({ code, redirectUri }) {
    const user = await metaExchangeUserToken({ code, redirectUri });
    const pages = await metaPages(user.accessToken);
    const page = pages[0];
    if (!page?.id || !page?.access_token) {
      throw new SocialApiError('No Facebook Page found on this account. Create or manage a Page, then reconnect.', {
        code: 'NO_PAGE',
      });
    }
    return {
      accessToken: page.access_token,
      expiresAt: null,
      scopes,
      extra: { pageId: page.id, pageName: page.name || '', pagePicture: page.picture?.data?.url || null },
    };
  },

  async profile({ connection }) {
    return {
      externalAccountId: String(connection.extra?.pageId || ''),
      displayName: String(connection.extra?.pageName || 'Facebook Page').slice(0, 120),
      avatarUrl: connection.extra?.pagePicture || null,
      extra: {},
    };
  },

  async publish({ connection, accessToken, caption, mediaUrl, mediaType }) {
    const pageId = connection.extra?.pageId;
    if (!pageId) throw new SocialApiError('Facebook Page is no longer linked.', { code: 'NOT_CONNECTED' });

    const path = mediaType === 'image' && mediaUrl ? 'photos' : 'feed';
    const body = mediaType === 'image' && mediaUrl
      ? qs({ url: mediaUrl, caption, access_token: accessToken })
      : qs({ message: caption, access_token: accessToken });

    const response = await httpJson(`${GRAPH}/${pageId}/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    const id = response.data?.id || response.data?.post_id;
    if (!response.ok || !id) {
      throw new SocialApiError(errorMessage(response.data, 'Facebook rejected the post.'), { code: 'PUBLISH_FAILED' });
    }
    return { remoteId: String(id), remoteUrl: `https://www.facebook.com/${id}` };
  },
};
