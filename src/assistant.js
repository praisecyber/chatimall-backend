import crypto from 'node:crypto';
import { AppConfig, Conversation, DEFAULT_WELCOME_MESSAGE, Message, User } from './models.js';
import { emitToUsers } from './realtime.js';
import { messageJson } from './serialize.js';

const ASSISTANT_NAME = 'Chatimall Assistant';

/**
 * Welcome texts that shipped before this feature existed. An admin who never touched the setting is
 * still holding one of these, so it counts as "not customised" and is upgraded to the structured
 * welcome rather than greeting every new member with the old one-liner.
 */
const LEGACY_WELCOME_MESSAGES = new Set([
  'Welcome to Chatimall! Connect, chat, and trade seamlessly.',
  'Welcome to Chatimall! Connect, chat, and trade securely.',
]);

async function generatePublicKey() {
  const pair = await crypto.webcrypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveKey']
  );
  const jwk = await crypto.webcrypto.subtle.exportKey('jwk', pair.publicKey);
  return { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y };
}

async function createAssistant() {
  const existing = await User.findOne({ assistant: true });
  if (existing) return existing;
  try {
    return await User.create({
      assistant: true,
      name: ASSISTANT_NAME,
      bio: 'Here to help you get started on Chatimall.',
      // The assistant never reads replies, but publishing a key is what lets people *send* to it:
      // the app refuses to encrypt for a contact with no key, so without one a reply would fail.
      publicKey: await generatePublicKey(),
    });
  } catch (err) {
    if (err?.code === 11000) return User.findOne({ assistant: true }); // created by a parallel call
    throw err;
  }
}

let assistantPromise = null;

/** The single assistant account, created on first use and cached for the life of the process. */
export function ensureAssistant() {
  if (!assistantPromise) {
    assistantPromise = createAssistant();
    assistantPromise.catch(() => {
      assistantPromise = null;
    });
  }
  return assistantPromise;
}

/** The admin's saved welcome text with `{name}` filled in. */
async function welcomeBody(user) {
  const cfg = await AppConfig.findOne({ key: 'system_settings' }).lean();
  const stored = String(cfg?.systemWelcomeMessage ?? '').trim();
  const template = !stored || LEGACY_WELCOME_MESSAGES.has(stored) ? DEFAULT_WELCOME_MESSAGE : stored;
  return template.replaceAll('{name}', String(user?.name ?? '').trim() || 'there');
}

/**
 * Greets a brand-new account once: opens the one-to-one chat with the assistant and posts the
 * welcome there. Safe to call on every sign-in — it returns straight away for anyone already
 * greeted, and claims the send atomically so two devices signing in at once cannot double-post.
 */
export async function sendWelcomeMessage(userId) {
  try {
    const claimed = await User.findOneAndUpdate(
      { _id: userId, welcomeMessageSentAt: null },
      { $set: { welcomeMessageSentAt: new Date() } },
      { new: true }
    ).lean();
    if (!claimed) return;

    const assistant = await ensureAssistant();
    if (!assistant) return;

    const body = await welcomeBody(claimed);
    const now = new Date();
    const key = [String(claimed._id), String(assistant._id)].sort().join('_');
    let conversation = await Conversation.findOne({ key });
    if (!conversation) {
      try {
        conversation = await Conversation.create({ key, members: [claimed._id, assistant._id] });
      } catch (err) {
        if (err?.code !== 11000) throw err;
        conversation = await Conversation.findOne({ key }); // created by a parallel request
      }
    }
    if (!conversation) return;

    const message = await Message.create({
      conversation: conversation._id,
      sender: assistant._id,
      type: 'text',
      body,
      createdAt: now,
    });
    await Conversation.updateOne(
      { _id: conversation._id },
      { $set: { lastMessageAt: now, lastMessagePreview: body.replace(/\s+/g, ' ').trim().slice(0, 80) } }
    );
    emitToUsers([String(claimed._id)], 'message:new', messageJson(message));
  } catch (err) {
    console.warn('Welcome message could not be sent:', err?.message);
  }
}
