import mongoose from 'mongoose';

const { Schema, model } = mongoose;
const ref = (name, extra = {}) => ({ type: Schema.Types.ObjectId, ref: name, ...extra });

const userSettingsSchema = new Schema(
  {
    privacy: {
      readReceipts: { type: Boolean, default: true },
      lastSeen: { type: String, enum: ['Everyone', 'Contacts', 'Nobody'], default: 'Everyone' },
      disappearingTimer: { type: String, enum: ['Off', '24h', '7d', '90d'], default: 'Off' },
    },
    security: {
      twoFactorAuth: { type: Boolean, default: false },
      biometricsLock: { type: Boolean, default: false },
      deviceLockConfigured: { type: Boolean, default: false },
    },
    notifications: {
      sound: { type: String, enum: ['Pulse Chime', 'Aurora', 'Celestial Bell'], default: 'Pulse Chime' },
      vibrate: { type: Boolean, default: true },
      preview: { type: Boolean, default: true },
    },
    appearance: {
      wallpaper: { type: String, enum: ['default', 'light', 'plain'], default: 'default' },
    },
  },
  { _id: false }
);

const userSchema = new Schema(
  {
    phone: { type: String, unique: true, sparse: true }, // digits only; email OTP confirms the account association, not SIM possession
    phoneVerifiedAt: { type: Date, default: null },
    email: { type: String, lowercase: true, trim: true, unique: true, sparse: true },
    emailVerifiedAt: { type: Date, default: null },
    activeSessionId: { type: String, default: null },
    linkedDeviceIds: { type: [{ type: Schema.Types.ObjectId, ref: 'LinkedDevice' }], default: [] },
    name: { type: String, default: '', maxlength: 40 },
    bio: { type: String, default: 'Hey there! I am using Chatimall.', maxlength: 140 },
    avatarUrl: { type: String, default: null },
    publicKey: { type: Object, default: null },
    twoFactorPinHash: { type: String, default: null, select: false },
    lastSeen: { type: Date, default: Date.now },
    isSuspended: { type: Boolean, default: false },
    isBanned: { type: Boolean, default: false },
    banReason: { type: String, default: null },
    role: { type: String, enum: ['super_admin', 'moderator', 'support_agent', 'member'], default: 'member' },
    staffNotes: [
      {
        author: { type: String, default: 'Admin' },
        text: { type: String, required: true },
        createdAt: { type: Date, default: Date.now },
      },
    ],
    addressBook: [{
      _id: false,
      name: { type: String, default: '', maxlength: 40 },
      phone: { type: String, required: true },
      importedAt: { type: Date, default: Date.now },
    }],
    settings: { type: userSettingsSchema, default: () => ({}) },
    assistant: { type: Boolean, default: false }, // the single Chatimall Assistant account
    welcomeMessageSentAt: { type: Date, default: null }, // set once, when the assistant greets a new account
    support: { type: Boolean, default: false }, // the single Chatimall Support (24/7) account
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);
// Partial index: only the assistant is indexed, so at most one account can ever claim the flag.
userSchema.index({ assistant: 1 }, { unique: true, partialFilterExpression: { assistant: true } });
// Same trick for the support account: at most one account can ever claim the flag.
userSchema.index({ support: 1 }, { unique: true, partialFilterExpression: { support: true } });

const emailOtpSchema = new Schema({
  email: { type: String, required: true, lowercase: true, trim: true },
  phone: { type: String },
  user: ref('User'),
  purpose: { type: String, enum: ['login', 'link', 'phone-login', 'phone-change', 'phone-recovery', 'security'], required: true },
  codeHash: { type: String, required: true },
  attempts: { type: Number, default: 0 },
  createdAt: { type: Date, default: Date.now },
  expiresAt: { type: Date, required: true },
});
emailOtpSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
emailOtpSchema.index({ email: 1, purpose: 1, createdAt: -1 });
emailOtpSchema.index({ phone: 1, purpose: 1, createdAt: -1 });

const linkedDeviceSchema = new Schema({
  user: ref('User', { required: true, index: true }),
  name: { type: String, required: true, maxlength: 80 },
  platform: { type: String, enum: ['web', 'android'], required: true },
  createdAt: { type: Date, default: Date.now },
  lastSeenAt: { type: Date, default: Date.now },
});
linkedDeviceSchema.index({ user: 1, createdAt: -1 });

const deviceLinkRequestSchema = new Schema({
  linkId: { type: String, required: true, unique: true },
  secretHash: { type: String, required: true },
  pairingCodeHash: { type: String, default: null },
  platform: { type: String, enum: ['web', 'android'], required: true },
  status: { type: String, enum: ['pending', 'approving', 'approved', 'completed'], default: 'pending' },
  user: ref('User'),
  linkedDevice: ref('LinkedDevice'),
  createdAt: { type: Date, default: Date.now },
  expiresAt: { type: Date, required: true },
});
deviceLinkRequestSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const conversationSchema = new Schema({
  key: { type: String, unique: true, sparse: true }, // direct chats: "idA_idB" (sorted)
  isGroup: { type: Boolean, default: false },
  // --- group-only fields (unused for 1-to-1 chats) ---
  name: { type: String, default: '', maxlength: 60 },
  avatarUrl: { type: String, default: null },
  owner: ref('User'),
  admins: [ref('User')],
  channel: ref('Channel'), // set when this group is a Channel's own Gist Room
  members: [ref('User')],
  archivedBy: [ref('User')],
  lastMessageAt: { type: Date, default: Date.now },
  lastMessagePreview: { type: String, default: '' },
  lastRead: { type: Map, of: Date, default: {} }, // userId -> when they last read this chat
  // --- anonymous mode ---
  anonymous: {
    active: { type: Boolean, default: false },
    expiresAt: { type: Date, default: null },
    vote: {
      startedBy: ref('User'),
      startedAt: Date,
      yes: [ref('User')],
      no: [ref('User')],
    },
  },
  createdAt: { type: Date, default: Date.now },
});
conversationSchema.index({ members: 1, lastMessageAt: -1 });
// Do NOT add an index covering both `members` and `archivedBy`: both are arrays, and MongoDB
// cannot index parallel arrays — every conversation insert fails with "cannot index parallel
// arrays". The chat list filters `archivedBy` as a plain predicate on top of the members index.
conversationSchema.index({ channel: 1 }, { unique: true, sparse: true });

const messageSchema = new Schema({
  conversation: ref('Conversation', { required: true }),
  sender: ref('User', { required: true }),
  type: { type: String, enum: ['text', 'image', 'video', 'voice', 'file'], default: 'text' },
  body: { type: String, default: '', maxlength: 262144 },
  encrypted: { type: Boolean, default: false },
  mediaUrl: { type: String, default: null },
  mediaKey: { type: String, default: null, maxlength: 16000 },
  durationSecs: { type: Number, default: null },
  anonymous: { type: Boolean, default: false }, // true if sent while the group's anonymous mode was active
  reports: [{ _id: false, user: ref('User'), reason: String, at: { type: Date, default: Date.now } }],
  createdAt: { type: Date, default: Date.now },
  // --- voice-note translation (only meaningful for type: 'voice') ---
  translationStatus: { type: String, enum: ['none', 'pending', 'ready', 'failed'], default: 'none' },
  sourceLanguage: { type: String, default: null }, // detected by Whisper, e.g. 'en', 'yo', 'ha'
  transcript: { type: String, default: null, maxlength: 20000 },
  // per-recipient-language cache: lang code -> { audioUrl } — a synthesized translated voice
  // note, audio only. There is no stored text translation shown to anyone.
  translations: { type: Map, of: new Schema({ audioUrl: String }, { _id: false }), default: () => new Map() },
});
messageSchema.index({ conversation: 1, createdAt: 1 });

const statusSchema = new Schema({
  user: ref('User', { required: true }),
  type: { type: String, enum: ['text', 'image'], default: 'text' },
  body: { type: String, default: '', maxlength: 300 },
  mediaUrl: { type: String, default: null },
  bg: { type: String, default: 'emerald' },
  views: [{ _id: false, user: ref('User'), at: { type: Date, default: Date.now } }],
  createdAt: { type: Date, default: Date.now },
  expiresAt: { type: Date, default: () => new Date(Date.now() + 24 * 3600 * 1000) },
});
statusSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 }); // stories vanish after 24h
statusSchema.index({ user: 1, createdAt: 1 });

const channelSchema = new Schema({
  owner: ref('User', { required: true }),
  name: { type: String, required: true, minlength: 2, maxlength: 60 },
  description: { type: String, default: '', maxlength: 300 },
  avatarUrl: { type: String, default: null },
  gistRoom: ref('Conversation'), // the channel's own attached group ("Gist Room")
  createdAt: { type: Date, default: Date.now },
});

const followSchema = new Schema({
  channel: ref('Channel', { required: true }),
  user: ref('User', { required: true }),
});
followSchema.index({ channel: 1, user: 1 }, { unique: true });
followSchema.index({ user: 1 });

const channelPostSchema = new Schema({
  channel: ref('Channel', { required: true }),
  author: ref('User', { required: true }),
  type: { type: String, enum: ['text', 'image'], default: 'text' },
  body: { type: String, default: '', maxlength: 4000 },
  mediaUrl: { type: String, default: null },
  createdAt: { type: Date, default: Date.now },
});
channelPostSchema.index({ channel: 1, createdAt: 1 });

const callSchema = new Schema({
  caller: ref('User', { required: true }),
  callee: ref('User', { required: true }),
  type: { type: String, enum: ['voice', 'video'], default: 'voice' },
  status: {
    type: String,
    enum: ['ringing', 'answered', 'declined', 'missed', 'canceled', 'ended'],
    default: 'ringing',
  },
  createdAt: { type: Date, default: Date.now },
  answeredAt: { type: Date, default: null },
  endedAt: { type: Date, default: null },
});
callSchema.index({ caller: 1, createdAt: -1 });
callSchema.index({ callee: 1, createdAt: -1 });

const deviceTokenSchema = new Schema({
  user: ref('User', { required: true }),
  token: { type: String, required: true, unique: true },
  platform: { type: String, default: 'android' },
  updatedAt: { type: Date, default: Date.now },
});
deviceTokenSchema.index({ user: 1 });

const starredMessageSchema = new Schema({
  user: ref('User', { required: true }),
  message: ref('Message', { required: true }),
  createdAt: { type: Date, default: Date.now },
});
starredMessageSchema.index({ user: 1, message: 1 }, { unique: true });
starredMessageSchema.index({ user: 1, createdAt: -1 });

const supportTicketSchema = new Schema({
  user: ref('User', { required: true }),
  subject: { type: String, required: true, maxlength: 100 },
  message: { type: String, required: true, maxlength: 2000 },
  status: { type: String, enum: ['open', 'closed'], default: 'open' },
  createdAt: { type: Date, default: Date.now },
});
supportTicketSchema.index({ user: 1, createdAt: -1 });

/* ===================== WATCH TOGETHER ===================== */
// One live "what's playing" state per Group / Gist Room. Play/pause/seek themselves travel as
// ephemeral Socket.IO events (see socket.js); this row only exists so someone who opens the room
// after playback started can catch up near the right spot, and so the room remembers the video.
const watchSessionSchema = new Schema({
  conversation: ref('Conversation', { required: true, unique: true }),
  platform: { type: String, enum: ['tiktok', 'youtube'], required: true },
  videoId: { type: String, required: true },
  url: { type: String, required: true },
  queuedBy: ref('User', { required: true }),
  playing: { type: Boolean, default: false },
  positionSecs: { type: Number, default: 0 }, // snapshot of the playhead as of updatedAt
  updatedAt: { type: Date, default: Date.now },
});

/* ===================== BUY / SELL CONNECTOR ===================== */
// Chatimall never touches money — a Listing just gets a buyer and seller talking directly.
const tiktokOAuthStateSchema = new Schema({
  stateHash: { type: String, required: true, unique: true },
  user: ref('User', { required: true }),
  createdAt: { type: Date, default: Date.now },
  expiresAt: { type: Date, required: true },
});
tiktokOAuthStateSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const tiktokConnectionSchema = new Schema({
  user: ref('User', { required: true, unique: true }),
  openId: { type: String, required: true, unique: true },
  displayName: { type: String, default: '' },
  avatarUrl: { type: String, default: '' },
  scopes: { type: [String], default: [] },
  accessToken: { type: String, required: true },
  refreshToken: { type: String, required: true },
  accessTokenExpiresAt: { type: Date, required: true },
  refreshTokenExpiresAt: { type: Date, required: true },
  connectedAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});

const listingSchema = new Schema({
  conversation: ref('Conversation', { required: true }), // the Group / Gist Room it's posted in
  seller: ref('User', { required: true }),
  title: { type: String, required: true, maxlength: 80 },
  description: { type: String, default: '', maxlength: 500 },
  price: { type: String, default: '', maxlength: 40 }, // free text — "₦15,000", "$40", "swap for..."
  // Optional machine-readable price for checkout. Kept alongside the free-text `price` above:
  // the text is what humans see, `priceCents` is the only thing an order is ever built from.
  priceCents: { type: Number, default: null }, // smallest currency unit (e.g. kobo / cents)
  currency: { type: String, default: 'USD' }, // uppercase 3-letter ISO code
  photoUrl: { type: String, default: null },
  createdAt: { type: Date, default: Date.now },
});
listingSchema.index({ conversation: 1, createdAt: -1 });
listingSchema.index({ seller: 1, createdAt: -1 });

// An escrow order: the platform holds the buyer's payment (via OPay Cashier) until the buyer
// confirms they got the item, then we record that a seller payout is owed. We never claim a
// payout happened — see payout.status ('manual') — because we have no payout-transfer API.
const orderSchema = new Schema({
  listing: ref('Listing', { required: true }),
  buyer: ref('User', { required: true }),
  seller: ref('User', { required: true }),
  amountCents: { type: Number, required: true },
  currency: { type: String, required: true },
  // Our unique OPay merchant order number — the only key that ties a gateway callback back to us.
  // `unique: true` here already creates the unique index on reference.
  reference: { type: String, required: true, unique: true },
  status: { type: String, enum: ['pending', 'paid', 'released', 'canceled', 'failed'], default: 'pending' },
  checkoutUrl: { type: String, default: null },
  gatewayOrderNo: { type: String, default: null },
  gatewayPayload: { type: Object, default: null }, // last verified callback/status payload
  note: { type: String, default: '', maxlength: 300 },
  paidAt: { type: Date, default: null },
  releasedAt: { type: Date, default: null },
  canceledAt: { type: Date, default: null },
  // Escrow-release bookkeeping for the seller payout.
  payout: {
    status: { type: String, enum: ['none', 'pending', 'manual', 'paid', 'failed'], default: 'none' },
    note: { type: String, default: null },
    at: { type: Date, default: null },
  },
  createdAt: { type: Date, default: Date.now },
});
orderSchema.index({ buyer: 1, createdAt: -1 });
orderSchema.index({ seller: 1, createdAt: -1 });

/* ===================== SOCIAL NETWORK (cross-posting) ===================== */
// One post the user writes once and sends to several networks at a planned time.
// Per-network rows (`targets`) carry an independent on/off switch and caption override, so
// turning a network off — or one network failing — never affects the others.
const socialTargetSchema = new Schema(
  {
    platformId: {
      type: String,
      enum: ['x', 'facebook', 'instagram', 'tiktok', 'linkedin', 'youtube', 'whatsapp'],
      required: true,
    },
    enabled: { type: Boolean, default: true },
    caption: { type: String, default: '' }, // per-network override; blank falls back to `text`
    status: { type: String, enum: ['pending', 'published', 'failed', 'skipped'], default: 'pending' },
    error: { type: String, default: null },
    remoteId: { type: String, default: null },
    remoteUrl: { type: String, default: null },
    publishedAt: { type: Date, default: null },
  },
  { _id: false }
);

const socialPostSchema = new Schema({
  user: ref('User', { required: true }),
  text: { type: String, default: '', maxlength: 5000 },
  mediaType: { type: String, enum: ['text', 'image', 'video'], default: 'text' },
  mediaName: { type: String, default: null },
  mediaUrl: { type: String, default: null },
  videoFormat: { type: String, enum: ['9:16', '16:9', '1:1', '4:5'], default: '9:16' },
  targets: { type: [socialTargetSchema], default: [] },
  scheduledAt: { type: Date, default: null }, // null on a draft; the time the worker publishes at
  status: { type: String, enum: ['draft', 'scheduled', 'publishing', 'published', 'partial', 'failed'], default: 'draft' },
  autoRetry: { type: Boolean, default: false },
  attempts: { type: Number, default: 0 },
  lastError: { type: String, default: null },
  publishedAt: { type: Date, default: null },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});
socialPostSchema.index({ user: 1, createdAt: -1 });
// The scheduler's work queue: everything scheduled and due, oldest first.
socialPostSchema.index({ status: 1, scheduledAt: 1 });

export const User = model('User', userSchema);
export const EmailOtp = model('EmailOtp', emailOtpSchema);
export const LinkedDevice = model('LinkedDevice', linkedDeviceSchema);
export const DeviceLinkRequest = model('DeviceLinkRequest', deviceLinkRequestSchema);
export const Conversation = model('Conversation', conversationSchema);
export const Message = model('Message', messageSchema);
export const Status = model('Status', statusSchema);
export const Channel = model('Channel', channelSchema);
export const Follow = model('Follow', followSchema);
export const ChannelPost = model('ChannelPost', channelPostSchema);
export const Call = model('Call', callSchema);
export const DeviceToken = model('DeviceToken', deviceTokenSchema);
export const StarredMessage = model('StarredMessage', starredMessageSchema);
export const SupportTicket = model('SupportTicket', supportTicketSchema);
export const WatchSession = model('WatchSession', watchSessionSchema);
export const TikTokOAuthState = model('TikTokOAuthState', tiktokOAuthStateSchema);
export const TikTokConnection = model('TikTokConnection', tiktokConnectionSchema);
export const Listing = model('Listing', listingSchema);
export const Order = model('Order', orderSchema);
export const SocialPost = model('SocialPost', socialPostSchema);

/* =============== SOCIAL ACCOUNT CONNECTIONS (per-user OAuth) =============== */
// One row per network a user has linked. Tokens are stored encrypted (see src/social/crypto.js).
// `extra` holds whatever that network needs beyond a token — e.g. a Facebook Page id, an
// Instagram business-account id, a YouTube channel id — so publishing needs no extra lookups.
const socialConnectionSchema = new Schema({
  user: ref('User', { required: true }),
  platformId: {
    type: String,
    enum: ['x', 'facebook', 'instagram', 'tiktok', 'linkedin', 'youtube', 'whatsapp'],
    required: true,
  },
  externalAccountId: { type: String, default: '' }, // the id on the network (person/page/channel)
  displayName: { type: String, default: '' },
  avatarUrl: { type: String, default: null },
  scopes: { type: [String], default: [] },
  accessToken: { type: String, default: '' }, // encrypted
  refreshToken: { type: String, default: '' }, // encrypted
  accessTokenExpiresAt: { type: Date, default: null },
  refreshTokenExpiresAt: { type: Date, default: null },
  extra: { type: Schema.Types.Mixed, default: {} },
  connectedAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});
socialConnectionSchema.index({ user: 1, platformId: 1 }, { unique: true });

// Short-lived rows that tie an OAuth "start" to its callback, so a stranger can't complete a
// connection for someone else. Auto-deleted by Mongo once expired.
const socialOAuthStateSchema = new Schema({
  stateHash: { type: String, required: true, unique: true },
  user: ref('User', { required: true }),
  platformId: { type: String, required: true },
  codeVerifier: { type: String, default: null }, // PKCE (X, etc.)
  expiresAt: { type: Date, required: true },
});
socialOAuthStateSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const SocialConnection = model('SocialConnection', socialConnectionSchema);
export const SocialOAuthState = model('SocialOAuthState', socialOAuthStateSchema);

/** The welcome the Chatimall Assistant sends a new account. Replaceable in Admin -> System settings. */
export const DEFAULT_WELCOME_MESSAGE = `Welcome to Chatimall, {name}!

I'm your Chatimall Assistant. Here is how to get started:
- Chat one-to-one, end-to-end encrypted
- Create a group or join a friend's
- Follow channels to keep up with updates
- Buy and sell in the Marketplace
- Watch videos together in the Watch tab

Reply here any time and I'll point you in the right direction.`;

/** The opening message the 24/7 Chatimall Support account posts when a member's support chat is opened. */
export const DEFAULT_SUPPORT_GREETING = `Hi {name}, welcome to Chatimall Support 👋

I'm here 24/7 to answer questions about your account, encryption, groups, channels, the Marketplace and the Watch tab. Just type your question below.

If I can't help, say "I need a human" and I'll open a ticket for our team — they'll follow up here.`;

const appConfigSchema = new Schema({
  key: { type: String, required: true, unique: true },
  fileSharingLimitMb: { type: Number, default: 50 },
  voiceInputEnabled: { type: Boolean, default: true },
  callsEnabled: { type: Boolean, default: true },
  systemWelcomeMessage: { type: String, default: DEFAULT_WELCOME_MESSAGE },
  maintenanceMode: { type: Boolean, default: false },
  maintenanceNotice: { type: String, default: 'Chatimall is currently undergoing scheduled maintenance.' },
  bannedWords: { type: [String], default: ['scam', 'phishing', 'fraud', 'bvn hack', 'bank pin'] },
  notificationRules: {
    quietHoursStart: { type: String, default: '22:00' },
    quietHoursEnd: { type: String, default: '07:00' },
    allowCriticalAlerts: { type: Boolean, default: true },
  },
  branding: {
    appName: { type: String, default: 'Chatimall' },
    tagline: { type: String, default: 'Say it. Grow it.' },
    logoUrl: { type: String, default: '' },
    splashUrl: { type: String, default: '' },
  },
  updatedAt: { type: Date, default: Date.now },
});
export const AppConfig = model('AppConfig', appConfigSchema);
