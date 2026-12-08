import { config } from '../../config.js';
import { SocialApiError, errorMessage, httpJson, qs } from '../http.js';

// Shared bits of Meta's OAuth used by both the Facebook Page adapter and the Instagram adapter.
// Both are Facebook Login apps, so the same App ID/secret and the same graph host apply.
export const GRAPH = 'https://graph.facebook.com/v21.0';
const DIALOG = 'https://www.facebook.com/v21.0/dialog/oauth';

export function metaConfigured() {
  return Boolean(config.socialMeta.appId && config.socialMeta.appSecret);
}

export function metaAuthorizeUrl({ state, redirectUri, scopes }) {
  return `${DIALOG}?${qs({
    client_id: config.socialMeta.appId,
    redirect_uri: redirectUri,
    state,
    scope: scopes.join(','),
    response_type: 'code',
  })}`;
}

/** Exchanges the code for a short-lived token, then upgrades it to a ~60-day long-lived token. */
export async function metaExchangeUserToken({ code, redirectUri }) {
  const shortDiagnostic = await httpJson(
    `${GRAPH}/oauth/access_token?${qs({
      client_id: config.socialMeta.appId,
      client_secret: config.socialMeta.appSecret,
      redirect_uri: redirectUri,
      code,
    })}`
  );
  if (!shortDiagnostic.ok || !shortDiagnostic.data?.access_token) {
    throw new SocialApiError(errorMessage(shortDiagnostic.data, 'Meta authorization failed.'), { code: 'OAUTH_FAILED' });
  }
  const longResponse = await httpJson(
    `${GRAPH}/oauth/access_token?${qs({
      grant_type: 'fb_exchange_token',
      client_id: config.socialMeta.appId,
      client_secret: config.socialMeta.appSecret,
      fb_exchange_token: shortDiagnostic.data.access_token,
    })}`
  );
  if (!longResponse.ok || !longResponse.data?.access_token) {
    throw new SocialApiError(errorMessage(longResponse.data, 'Meta token exchange failed.'), { code: 'OAUTH_FAILED' });
  }
  const data = longResponse.data;
  return {
    accessToken: data.access_token,
    expiresAt: data.expires_in ? new Date(Date.now() + Number(data.expires_in) * 1000) : null,
  };
}

/** The Facebook Pages the user manages, each with its own (long-lived) Page access token. */
export async function metaPages(userToken) {
  const response = await httpJson(`${GRAPH}/me/accounts?${qs({ fields: 'id,name,access_token,picture', access_token: userToken })}`);
  if (!response.ok) {
    throw new SocialApiError(errorMessage(response.data, 'Could not list your Facebook Pages.'), { code: 'PROFILE_FAILED' });
  }
  return response.data?.data || [];
}
