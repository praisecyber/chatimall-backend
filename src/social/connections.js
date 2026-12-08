import { config } from '../config.js';
import { SocialConnection } from '../models.js';
import { decryptToken, encryptToken } from './crypto.js';
import { getAdapter } from './adapters/index.js';

// A token inside this window of expiring is treated as already expired, so a publish never starts
// with a token that dies mid-request.
const REFRESH_MARGIN_MS = 5 * 60 * 1000;

/** The redirect URI a network must be told to call back. One per platform. */
export function redirectUriFor(platformId) {
  return `${config.socialRedirectBase}/api/social/connect/${platformId}/callback`;
}

/** Writes a fresh token bundle onto a connection, encrypting both tokens. */
export async function storeTokens(connection, tokens) {
  if (tokens.accessToken) connection.accessToken = encryptToken(tokens.accessToken);
  if (tokens.refreshToken !== undefined) {
    connection.refreshToken = tokens.refreshToken ? encryptToken(tokens.refreshToken) : '';
  }
  connection.accessTokenExpiresAt = tokens.expiresAt ?? null;
  connection.refreshTokenExpiresAt = tokens.refreshExpiresAt ?? null;
  if (Array.isArray(tokens.scopes) && tokens.scopes.length) connection.scopes = tokens.scopes;
  if (tokens.extra && typeof tokens.extra === 'object') {
    connection.extra = { ...(connection.extra || {}), ...tokens.extra };
  }
  connection.updatedAt = new Date();
  await connection.save();
}

/**
 * Returns a usable access token for this connection, refreshing it first if it is about to expire.
 * Throws a 401-flavoured error when the user must reconnect.
 */
export async function freshAccessToken(connection) {
  const adapter = getAdapter(connection.platformId);
  const notExpired =
    connection.accessTokenExpiresAt && connection.accessTokenExpiresAt.getTime() > Date.now() + REFRESH_MARGIN_MS;
  if (notExpired || !connection.refreshToken) {
    if (!notExpired && connection.accessTokenExpiresAt && connection.accessTokenExpiresAt.getTime() <= Date.now()) {
      const error = new Error('This account needs to be reconnected (authorization expired).');
      error.status = 401;
      throw error;
    }
    return decryptToken(connection.accessToken);
  }
  if (connection.refreshTokenExpiresAt && connection.refreshTokenExpiresAt.getTime() <= Date.now()) {
    const error = new Error('This account needs to be reconnected (refresh token expired).');
    error.status = 401;
    throw error;
  }
  if (!adapter?.refresh) {
    const error = new Error('This account needs to be reconnected.');
    error.status = 401;
    throw error;
  }
  const tokens = await adapter.refresh({ refreshToken: decryptToken(connection.refreshToken) });
  await storeTokens(connection, tokens);
  return decryptToken(connection.accessToken);
}

/** Looks up a user's connection for one platform. */
export function findConnection(userId, platformId) {
  return SocialConnection.findOne({ user: userId, platformId });
}
