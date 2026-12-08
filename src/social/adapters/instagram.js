import { GRAPH, metaAuthorizeUrl, metaConfigured, metaExchangeUserToken, metaPages } from './meta-oauth.js';
import { SocialApiError, errorMessage, httpJson, qs } from '../http.js';

const scopes = ['public_profile', 'pages_show_list', 'pages_read_engagement', 'instagram_basic', 'instagram_content_publish'];

// Instagram's Graph API has no text-only post: every publish needs media at a public URL.
const POLL_ATTEMPTS = 10;
const POLL_DELAY_MS = 3000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Finds the Instagram business account behind the user's Pages (Instagram must be linked to a Page). */
async function findInstagramAccount(userToken) {
  const pages = await metaPages(userToken);
  for (const page of pages) {
    const info = await httpJson(`${GRAPH}/${page.id}?${qs({ fields: 'instagram_business_account', access_token: page.access_token })}`);
    const igId = info.data?.instagram_business_account?.id;
    if (igId) return { page, igId };
  }
  return null;
}

export default {
  id: 'instagram',
  label: 'Instagram',
  mediaTypes: ['image', 'video'],
  scopes,

  configured: metaConfigured,

  authorizeUrl({ state, redirectUri }) {
    return { url: metaAuthorizeUrl({ state, redirectUri, scopes }) };
  },

  async exchangeCode({ code, redirectUri }) {
    const user = await metaExchangeUserToken({ code, redirectUri });
    const found = await findInstagramAccount(user.accessToken);
    if (!found) {
      throw new SocialApiError(
        'No Instagram business account found. Link an Instagram professional account to a Facebook Page, then reconnect.',
        { code: 'NO_IG_ACCOUNT' }
      );
    }
    const { page, igId } = found;
    const ig = await httpJson(`${GRAPH}/${igId}?${qs({ fields: 'username,name,profile_picture_url', access_token: page.access_token })}`);
    return {
      accessToken: page.access_token,
      expiresAt: null,
      scopes,
      extra: {
        pageId: page.id,
        igUserId: igId,
        igUsername: ig.data?.username || '',
        igPicture: ig.data?.profile_picture_url || null,
      },
    };
  },

  async profile({ connection }) {
    return {
      externalAccountId: String(connection.extra?.igUserId || ''),
      displayName: String(connection.extra?.igUsername || 'Instagram').slice(0, 120),
      avatarUrl: connection.extra?.igPicture || null,
      extra: {},
    };
  },

  async publish({ connection, accessToken, caption, mediaUrl, mediaType }) {
    const igId = connection.extra?.igUserId;
    if (!igId) throw new SocialApiError('Instagram account is no longer linked.', { code: 'NOT_CONNECTED' });
    if (!mediaUrl) {
      throw new SocialApiError('Instagram needs an image or video to post.', { code: 'MEDIA_REQUIRED' });
    }

    const isVideo = mediaType === 'video';
    const create = await httpJson(`${GRAPH}/${igId}/media`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: qs({
        [isVideo ? 'video_url' : 'image_url']: mediaUrl,
        caption,
        ...(isVideo ? { media_type: 'REELS' } : {}),
        access_token: accessToken,
      }),
    });
    const creationId = create.data?.id;
    if (!create.ok || !creationId) {
      throw new SocialApiError(errorMessage(create.data, 'Instagram rejected the media.'), { code: 'PUBLISH_FAILED' });
    }

    // Video needs processing time before it can be published.
    if (isVideo) {
      for (let attempt = 0; attempt < POLL_ATTEMPTS; attempt += 1) {
        const status = await httpJson(`${GRAPH}/${creationId}?${qs({ fields: 'status_code', access_token: accessToken })}`);
        const code = status.data?.status_code;
        if (code === 'FINISHED' || code === 'PUBLISHED') break;
        if (code === 'ERROR') throw new SocialApiError('Instagram could not process the video.', { code: 'MEDIA_PROCESSING_FAILED' });
        await sleep(POLL_DELAY_MS);
      }
    }

    const publish = await httpJson(`${GRAPH}/${igId}/media_publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: qs({ creation_id: creationId, access_token: accessToken }),
    });
    const mediaId = publish.data?.id;
    if (!publish.ok || !mediaId) {
      throw new SocialApiError(errorMessage(publish.data, 'Instagram rejected the post.'), { code: 'PUBLISH_FAILED' });
    }

    let permalink = null;
    const meta = await httpJson(`${GRAPH}/${mediaId}?${qs({ fields: 'permalink', access_token: accessToken })}`);
    permalink = meta.data?.permalink || null;
    return { remoteId: String(mediaId), remoteUrl: permalink };
  },
};
