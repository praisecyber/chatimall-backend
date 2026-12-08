import linkedin from './linkedin.js';
import x from './x.js';
import facebook from './facebook.js';
import instagram from './instagram.js';
import youtube from './youtube.js';
import tiktok from './tiktok.js';
import whatsapp from './whatsapp.js';

// Every network is a module with the same shape — see linkedin.js for the reference contract:
//   { id, label, mediaTypes, scopes, configured(),
//     authorizeUrl({ state, redirectUri, pkce }), exchangeCode({ code, redirectUri, pkce }),
//     refresh?({ refreshToken }), profile({ accessToken, connection }),
//     publish({ connection, accessToken, text, caption, mediaUrl, mediaType }) }
export const ADAPTERS = { linkedin, x, facebook, instagram, youtube, tiktok, whatsapp };

export const getAdapter = (platformId) => ADAPTERS[platformId] || null;
