import { config } from '../config.js';
import { SocialPost } from '../models.js';
import { PLATFORM_META, isPlatform } from './platforms.js';
import { getAdapter } from './adapters/index.js';
import { findConnection, freshAccessToken } from './connections.js';
import { SocialApiError } from './http.js';

const MAX_BATCH = 20; // how many due posts one tick will publish
const STUCK_AFTER_MS = 10 * 60 * 1000; // a 'publishing' row older than this was interrupted

/**
 * Placeholder credentials, one entry per network.
 *
 * Each network publishes through its own app, so "can we post to X?" is really "are X's app
 * keys present?". Until those keys are filled in (env vars below) the network reports as
 * not-configured and any post targeting it fails cleanly with a human message — the scheduler,
 * the database schema, and the UI all keep working exactly the same once the keys arrive.
 *
 * Driving env vars (see .env.example):
 *   X_CLIENT_ID / X_CLIENT_SECRET                          -> x
 *   META_APP_ID / META_APP_SECRET                          -> facebook, instagram
 *   TIKTOK_CLIENT_KEY / TIKTOK_CLIENT_SECRET               -> tiktok (shared with the existing TikTok route)
 *   LINKEDIN_CLIENT_ID / LINKEDIN_CLIENT_SECRET            -> linkedin
 *   GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET                -> youtube
 *   WHATSAPP_TOKEN / WHATSAPP_PHONE_NUMBER_ID              -> whatsapp
 */
const CREDENTIALS = {
  x: () => Boolean(config.socialX.clientId && config.socialX.clientSecret),
  facebook: () => Boolean(config.socialMeta.appId && config.socialMeta.appSecret),
  instagram: () => Boolean(config.socialMeta.appId && config.socialMeta.appSecret),
  tiktok: () => Boolean(config.tiktokClientKey && config.tiktokClientSecret),
  linkedin: () => Boolean(config.socialLinkedin.clientId && config.socialLinkedin.clientSecret),
  youtube: () => Boolean(config.socialGoogle.clientId && config.socialGoogle.clientSecret),
  whatsapp: () => Boolean(config.socialWhatsapp.token && config.socialWhatsapp.phoneNumberId),
};

/** Whether Chatimall can actually publish to this network right now. */
export function platformConfigured(platformId) {
  if (!isPlatform(platformId)) return false;
  if (config.socialSimulate) return true; // dev-only dry run — see SOCIAL_SIMULATE
  return Boolean(CREDENTIALS[platformId]?.());
}

/**
 * Delivers one target to its network by delegating to that network's adapter (see
 * ./adapters/index.js). Nothing else in the scheduler needs to know how X, Meta, or TikTok differ:
 * every adapter exposes the same `publish({ connection, accessToken, text, caption, mediaUrl,
 * mediaType })` and returns `{ remoteId, remoteUrl }` (or throws a SocialApiError).
 *
 * Returns `{ ok: true, remoteId, remoteUrl }` on success, or `{ ok: false, error, message }`.
 */
async function publishTarget(post, target) {
  const meta = PLATFORM_META[target.platformId];

  if (config.socialSimulate) {
    const remoteId = `sim_${target.platformId}_${post._id}`;
    return { ok: true, remoteId, remoteUrl: `https://example.invalid/${target.platformId}/${remoteId}` };
  }

  const adapter = getAdapter(target.platformId);
  if (!adapter) {
    return { ok: false, error: 'NOT_IMPLEMENTED', message: `${meta.label} publishing is not available yet.` };
  }
  if (!adapter.configured()) {
    return { ok: false, error: 'NOT_CONFIGURED', message: `${meta.label} is not configured on this server yet.` };
  }

  // A post goes out as whoever linked this network — so there must be a live connection for this user.
  const connection = await findConnection(post.user, target.platformId);
  if (!connection) {
    return {
      ok: false,
      error: 'NOT_CONNECTED',
      message: `${meta.label} is not connected. Link your account in Chatimall first.`,
    };
  }

  try {
    const accessToken = await freshAccessToken(connection);
    const result = await adapter.publish({
      connection,
      accessToken,
      text: post.text,
      caption: target.caption || post.text,
      mediaUrl: post.mediaUrl,
      mediaType: post.mediaType,
    });
    return { ok: true, remoteId: result?.remoteId ?? null, remoteUrl: result?.remoteUrl ?? null };
  } catch (error) {
    if (error instanceof SocialApiError) {
      return { ok: false, error: error.code || 'PUBLISH_FAILED', message: error.message };
    }
    if (error.status === 401) {
      return { ok: false, error: 'RECONNECT_REQUIRED', message: error.message };
    }
    return { ok: false, error: 'PUBLISH_FAILED', message: error.message || `${meta.label} publishing failed.` };
  }
}

/** Publishes every still-pending target of one post and rolls the per-network results into one status. */
async function publishPost(post) {
  const targets = post.targets.map((t) => ({
    platformId: t.platformId,
    enabled: t.enabled,
    caption: t.caption,
    status: t.status,
    error: t.error ?? null,
    remoteId: t.remoteId ?? null,
    remoteUrl: t.remoteUrl ?? null,
    publishedAt: t.publishedAt ?? null,
  }));

  for (const target of targets) {
    if (!target.enabled) {
      target.status = 'skipped';
      continue;
    }
    if (target.status === 'published') continue; // already live — never post twice on a retry

    const outcome = await publishTarget(post, target);
    if (outcome.ok) {
      target.status = 'published';
      target.error = null;
      target.remoteId = outcome.remoteId ?? null;
      target.remoteUrl = outcome.remoteUrl ?? null;
      target.publishedAt = new Date();
    } else {
      target.status = 'failed';
      target.error = outcome.message || outcome.error || 'Publishing failed.';
    }
  }

  const enabled = targets.filter((t) => t.enabled);
  const live = enabled.filter((t) => t.status === 'published');
  let status = 'failed';
  if (enabled.length > 0 && live.length === enabled.length) status = 'published';
  else if (live.length > 0) status = 'partial';

  post.targets = targets;
  post.markModified('targets');
  post.attempts = (post.attempts || 0) + 1;
  post.lastError = enabled.find((t) => t.status === 'failed')?.error || null;

  // Auto-retry re-queues the post (still-failed networks only, since live ones are skipped above).
  if (status !== 'published' && post.autoRetry && post.attempts < config.socialMaxAttempts) {
    post.status = 'scheduled';
    post.scheduledAt = new Date(Date.now() + config.socialRetryDelayMs);
  } else {
    post.status = status;
    post.publishedAt = live.length > 0 ? new Date() : null;
  }
  post.updatedAt = new Date();
  await post.save();
  return post.status;
}

/** Atomically flips a post from scheduled -> publishing so two workers can never publish it twice. */
async function claim(postId) {
  return SocialPost.findOneAndUpdate(
    { _id: postId, status: 'scheduled' },
    { $set: { status: 'publishing', updatedAt: new Date() } },
    { new: true }
  );
}

/** Publishes one post now. Used by the scheduler tick and by the "Publish now" action. */
export async function publishPostNow(postId) {
  const claimed = await claim(postId);
  if (!claimed) return SocialPost.findById(postId); // someone else already picked it up
  try {
    await publishPost(claimed);
  } catch (error) {
    claimed.status = 'failed';
    claimed.lastError = error.message;
    claimed.updatedAt = new Date();
    await claimed.save().catch(() => {});
  }
  return SocialPost.findById(postId);
}

/** Publishes every post whose scheduled time has passed. Returns how many were handled. */
export async function runDuePosts(now = new Date()) {
  const due = await SocialPost.find({ status: 'scheduled', scheduledAt: { $ne: null, $lte: now } })
    .sort({ scheduledAt: 1 })
    .limit(MAX_BATCH)
    .select('_id')
    .lean();

  let processed = 0;
  for (const { _id } of due) {
    const claimed = await claim(_id);
    if (!claimed) continue; // claimed by a parallel tick / another instance
    try {
      await publishPost(claimed);
    } catch (error) {
      claimed.status = 'failed';
      claimed.lastError = error.message;
      claimed.updatedAt = new Date();
      await claimed.save().catch(() => {});
    }
    processed += 1;
  }
  return processed;
}

/** A row left in 'publishing' means the process died mid-publish — put it back in the queue. */
async function recoverStuck(now = new Date()) {
  const cutoff = new Date(now.getTime() - STUCK_AFTER_MS);
  const { modifiedCount } = await SocialPost.updateMany(
    { status: 'publishing', updatedAt: { $lt: cutoff } },
    { $set: { status: 'scheduled', scheduledAt: now, updatedAt: now } }
  );
  if (modifiedCount) console.warn(`[social] re-queued ${modifiedCount} interrupted post(s)`);
}

/**
 * Starts the background worker that publishes scheduled posts. Safe to call more than once —
 * a plain setInterval, unref'd so it never keeps the process alive on its own.
 * Set SOCIAL_SCHEDULER_ENABLED=false to turn it off.
 */
export function startSocialScheduler() {
  if (!config.socialSchedulerEnabled) {
    console.log('[social] scheduler disabled (SOCIAL_SCHEDULER_ENABLED=false)');
    return () => {};
  }

  let running = false;
  const tick = async () => {
    if (running) return; // a slow batch must not overlap the next tick
    running = true;
    try {
      await runDuePosts();
    } catch (error) {
      console.warn('[social] scheduler tick failed:', error.message);
    } finally {
      running = false;
    }
  };

  recoverStuck().catch((error) => console.warn('[social] stuck-post recovery failed:', error.message));

  const timer = setInterval(tick, config.socialSchedulerIntervalMs);
  timer.unref?.();
  console.log(
    `[social] scheduler started (every ${config.socialSchedulerIntervalMs}ms${
      config.socialSimulate ? ', SIMULATE mode' : ''
    })`
  );
  return () => clearInterval(timer);
}
