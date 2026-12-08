import { config } from '../../config.js';
import { SocialApiError } from '../http.js';

// WhatsApp is deliberately different from the other networks.
//
// The Cloud API sends a *message to a specific number*, not a post to a public feed, so it has no
// per-user OAuth (the app posts from its own business number) and needs a recipient on every send.
// Chatimall's social posts have no recipient list, so real WhatsApp publishing needs a different
// model (recipients/audiences). Until that exists, publishing to WhatsApp reports UNSUPPORTED
// rather than pretending to succeed. `configured()` still reflects whether the server has a number.
export default {
  id: 'whatsapp',
  label: 'WhatsApp',
  mediaTypes: ['text'],
  scopes: [],
  noOAuth: true,

  configured() {
    return Boolean(config.socialWhatsapp.token && config.socialWhatsapp.phoneNumberId);
  },

  async publish() {
    throw new SocialApiError(
      'WhatsApp sends messages to recipients, not feed posts. Cross-posting to WhatsApp needs a recipient list and is not available yet.',
      { code: 'UNSUPPORTED' }
    );
  },
};
