// The social networks a Chatimall post can be cross-posted to.
// Kept in one place so the model enum, the API, and the scheduler's publisher all agree.
//
// `charLimit` mirrors each network's own caption limit, so the composer can reject an
// over-long caption before the post is ever scheduled.

export const SOCIAL_PLATFORMS = ['x', 'facebook', 'instagram', 'tiktok', 'linkedin', 'youtube', 'whatsapp'];

export const SOCIAL_VIDEO_FORMATS = ['9:16', '16:9', '1:1', '4:5'];

export const PLATFORM_META = {
  x: { label: 'X', charLimit: 280 },
  facebook: { label: 'Facebook', charLimit: 63206 },
  instagram: { label: 'Instagram', charLimit: 2200 },
  tiktok: { label: 'TikTok', charLimit: 2200 },
  linkedin: { label: 'LinkedIn', charLimit: 3000 },
  youtube: { label: 'YouTube', charLimit: 5000 },
  whatsapp: { label: 'WhatsApp', charLimit: 4096 },
};

/** True when `platformId` is one we know about. */
export const isPlatform = (platformId) => SOCIAL_PLATFORMS.includes(platformId);
