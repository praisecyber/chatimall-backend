import mongoose from 'mongoose';
import { Router } from 'express';
import { requireAuth } from '../auth.js';
import { SocialPost } from '../models.js';
import { isOwnFileUrl, wrap } from '../util.js';
import { PLATFORM_META, SOCIAL_PLATFORMS, SOCIAL_VIDEO_FORMATS, isPlatform } from '../social/platforms.js';
import { platformConfigured, publishPostNow } from '../social/scheduler.js';

const router = Router();
router.use(requireAuth);

const EDITABLE = ['draft', 'scheduled'];

const validId = (req, res) => {
  if (mongoose.isValidObjectId(req.params.id)) return true;
  res.status(404).json({ error: 'NOT_FOUND' });
  return false;
};

function postJson(p) {
  return {
    id: String(p._id),
    text: p.text,
    media_type: p.mediaType,
    media_name: p.mediaName ?? null,
    media_url: p.mediaUrl ?? null,
    video_format: p.videoFormat,
    targets: (p.targets || []).map((t) => ({
      platform_id: t.platformId,
      enabled: Boolean(t.enabled),
      caption: t.caption || '',
      status: t.status,
      error: t.error ?? null,
      remote_url: t.remoteUrl ?? null,
      published_at: t.publishedAt ? new Date(t.publishedAt).toISOString() : null,
    })),
    scheduled_at: p.scheduledAt ? new Date(p.scheduledAt).toISOString() : null,
    status: p.status,
    auto_retry: Boolean(p.autoRetry),
    attempts: p.attempts || 0,
    last_error: p.lastError ?? null,
    created_at: new Date(p.createdAt).toISOString(),
    published_at: p.publishedAt ? new Date(p.publishedAt).toISOString() : null,
  };
}

/** Turns the per-network rows from the request into validated target subdocuments, or an error. */
function normalizeTargets(input) {
  if (!Array.isArray(input) || input.length === 0) {
    return { error: { error: 'NO_PLATFORMS', message: 'Turn on at least one platform.' } };
  }
  const seen = new Set();
  const targets = [];
  for (const raw of input) {
    const platformId = String(raw?.platform_id ?? '');
    if (!isPlatform(platformId)) {
      return { error: { error: 'INVALID_PLATFORM', message: `Unknown platform: ${platformId || '(none)'}.` } };
    }
    if (seen.has(platformId)) {
      return { error: { error: 'DUPLICATE_PLATFORM', message: `Duplicate platform: ${platformId}.` } };
    }
    seen.add(platformId);
    targets.push({ platformId, enabled: raw?.enabled !== false, caption: String(raw?.caption ?? '').trim() });
  }
  if (!targets.some((t) => t.enabled)) {
    return { error: { error: 'NO_PLATFORMS', message: 'Turn on at least one platform.' } };
  }
  return { targets };
}

/** Validates the shared content. A blank per-network caption counts against that network's own limit. */
function validateContent(body) {
  const mediaType = ['text', 'image', 'video'].includes(body?.media_type) ? body.media_type : 'text';
  const text = String(body?.text ?? '').trim().slice(0, 5000);
  const mediaUrl = typeof body?.media_url === 'string' && body.media_url ? body.media_url : null;
  if (!text && !mediaUrl) {
    return { error: { error: 'EMPTY', message: 'Write something or attach media first.' } };
  }
  if (mediaUrl && !isOwnFileUrl(mediaUrl)) return { error: { error: 'BAD_MEDIA' } };

  const parsed = normalizeTargets(body?.targets);
  if (parsed.error) return { error: parsed.error };

  for (const target of parsed.targets) {
    if (!target.enabled) continue;
    const meta = PLATFORM_META[target.platformId];
    const effective = target.caption || text;
    if (effective.length > meta.charLimit) {
      return {
        error: {
          error: 'CAPTION_TOO_LONG',
          platform_id: target.platformId,
          message: `${meta.label} captions are limited to ${meta.charLimit} characters.`,
        },
      };
    }
  }

  return {
    mediaType,
    text,
    mediaUrl,
    mediaName: mediaUrl && body?.media_name ? String(body.media_name).slice(0, 200) : null,
    videoFormat: SOCIAL_VIDEO_FORMATS.includes(body?.video_format) ? body.video_format : '9:16',
    targets: parsed.targets,
  };
}

/**
 * @openapi
 * /api/social/platforms:
 *   get:
 *     summary: List the social networks Chatimall can cross-post to
 *     tags: [Social]
 *     responses:
 *       200: { description: Platforms with their caption limits and whether they are connected }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 */
router.get(
  '/platforms',
  wrap(async (_req, res) => {
    res.json(
      SOCIAL_PLATFORMS.map((id) => ({
        id,
        label: PLATFORM_META[id].label,
        char_limit: PLATFORM_META[id].charLimit,
        configured: platformConfigured(id),
      }))
    );
  })
);

/**
 * @openapi
 * /api/social/posts:
 *   get:
 *     summary: List the signed-in user's social posts, newest first
 *     tags: [Social]
 *     parameters:
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [draft, scheduled, publishing, published, partial, failed] }
 *     responses:
 *       200: { description: Social posts }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *   post:
 *     summary: Create a social post (save as draft, schedule it, or publish now)
 *     tags: [Social]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [targets]
 *             properties:
 *               text: { type: string }
 *               media_type: { type: string, enum: [text, image, video] }
 *               media_name: { type: string }
 *               media_url: { type: string, description: A file URL previously returned by /api/upload }
 *               video_format: { type: string, enum: ['9:16', '16:9', '1:1', '4:5'] }
 *               mode: { type: string, enum: [draft, schedule, now], description: 'draft (default), schedule, or now' }
 *               scheduled_at: { type: string, format: date-time, description: Required when mode=schedule }
 *               auto_retry: { type: boolean }
 *               targets:
 *                 type: array
 *                 items:
 *                   type: object
 *                   required: [platform_id]
 *                   properties:
 *                     platform_id: { type: string, enum: [x, facebook, instagram, tiktok, linkedin, youtube, whatsapp] }
 *                     enabled: { type: boolean, default: true }
 *                     caption: { type: string, description: Per-network override; blank uses the shared text }
 *     responses:
 *       201: { description: The created post (published already when mode=now) }
 *       400: { description: Invalid content, platforms, schedule, or caption length }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 */
router.get(
  '/posts',
  wrap(async (req, res) => {
    const filter = { user: req.userId };
    const status = typeof req.query.status === 'string' ? req.query.status : '';
    if (['draft', 'scheduled', 'publishing', 'published', 'partial', 'failed'].includes(status)) filter.status = status;
    const posts = await SocialPost.find(filter).sort({ createdAt: -1 }).limit(100);
    res.json(posts.map(postJson));
  })
);

router.post(
  '/posts',
  wrap(async (req, res) => {
    const content = validateContent(req.body ?? {});
    if (content.error) return res.status(400).json(content.error);

    const mode = ['now', 'schedule', 'draft'].includes(req.body?.mode) ? req.body.mode : 'draft';
    let status = 'draft';
    let scheduledAt = null;
    if (mode === 'now') {
      status = 'scheduled';
      scheduledAt = new Date();
    } else if (mode === 'schedule') {
      const when = new Date(String(req.body?.scheduled_at ?? ''));
      if (Number.isNaN(when.getTime())) return res.status(400).json({ error: 'INVALID_SCHEDULE', message: 'Pick a valid date and time.' });
      if (when.getTime() <= Date.now()) return res.status(400).json({ error: 'SCHEDULE_IN_PAST', message: 'Pick a time in the future.' });
      status = 'scheduled';
      scheduledAt = when;
    }

    const post = await SocialPost.create({
      user: req.userId,
      text: content.text,
      mediaType: content.mediaType,
      mediaName: content.mediaName,
      mediaUrl: content.mediaUrl,
      videoFormat: content.videoFormat,
      targets: content.targets,
      scheduledAt,
      status,
      autoRetry: Boolean(req.body?.auto_retry),
    });

    if (mode === 'now') {
      const published = await publishPostNow(post._id);
      return res.status(201).json(postJson(published));
    }
    res.status(201).json(postJson(post));
  })
);

/**
 * @openapi
 * /api/social/posts/{id}:
 *   get:
 *     summary: Get one social post
 *     tags: [Social]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: The post }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       404: { description: No such post }
 *   patch:
 *     summary: Edit a draft or scheduled post
 *     tags: [Social]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [targets]
 *             properties:
 *               text: { type: string }
 *               media_type: { type: string, enum: [text, image, video] }
 *               media_name: { type: string }
 *               media_url: { type: string }
 *               video_format: { type: string, enum: ['9:16', '16:9', '1:1', '4:5'] }
 *               mode: { type: string, enum: [draft, schedule, now] }
 *               scheduled_at: { type: string, format: date-time }
 *               auto_retry: { type: boolean }
 *               targets:
 *                 type: array
 *                 items:
 *                   type: object
 *                   required: [platform_id]
 *                   properties:
 *                     platform_id: { type: string }
 *                     enabled: { type: boolean }
 *                     caption: { type: string }
 *     responses:
 *       200: { description: The updated post }
 *       400: { description: Invalid content, platforms, schedule, or caption length }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       404: { description: No such post }
 *       409: { description: The post can no longer be edited }
 *   delete:
 *     summary: Delete a social post
 *     tags: [Social]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Post deleted }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 */
router.get(
  '/posts/:id',
  wrap(async (req, res) => {
    if (!validId(req, res)) return;
    const post = await SocialPost.findOne({ _id: req.params.id, user: req.userId });
    if (!post) return res.status(404).json({ error: 'NOT_FOUND' });
    res.json(postJson(post));
  })
);

router.patch(
  '/posts/:id',
  wrap(async (req, res) => {
    if (!validId(req, res)) return;
    const post = await SocialPost.findOne({ _id: req.params.id, user: req.userId });
    if (!post) return res.status(404).json({ error: 'NOT_FOUND' });
    if (!EDITABLE.includes(post.status)) {
      return res.status(409).json({ error: 'NOT_EDITABLE', message: 'This post has already been published or is being published.' });
    }

    const content = validateContent(req.body ?? {});
    if (content.error) return res.status(400).json(content.error);

    post.text = content.text;
    post.mediaType = content.mediaType;
    post.mediaName = content.mediaName;
    post.mediaUrl = content.mediaUrl;
    post.videoFormat = content.videoFormat;
    post.targets = content.targets;
    post.autoRetry = Boolean(req.body?.auto_retry);
    post.attempts = 0;
    post.lastError = null;

    const mode = ['now', 'schedule', 'draft'].includes(req.body?.mode) ? req.body.mode : null;
    if (mode === 'draft') {
      post.status = 'draft';
      post.scheduledAt = null;
    } else if (mode === 'now') {
      post.status = 'scheduled';
      post.scheduledAt = new Date();
    } else if (mode === 'schedule' || post.status === 'scheduled') {
      const raw = req.body?.scheduled_at ?? (mode === 'schedule' ? '' : post.scheduledAt);
      const when = new Date(String(raw ?? ''));
      if (Number.isNaN(when.getTime())) return res.status(400).json({ error: 'INVALID_SCHEDULE', message: 'Pick a valid date and time.' });
      if (when.getTime() <= Date.now()) return res.status(400).json({ error: 'SCHEDULE_IN_PAST', message: 'Pick a time in the future.' });
      post.status = 'scheduled';
      post.scheduledAt = when;
    }

    post.updatedAt = new Date();
    await post.save();

    if (mode === 'now') {
      const published = await publishPostNow(post._id);
      return res.json(postJson(published));
    }
    res.json(postJson(post));
  })
);

router.delete(
  '/posts/:id',
  wrap(async (req, res) => {
    if (!validId(req, res)) return;
    await SocialPost.deleteOne({ _id: req.params.id, user: req.userId });
    res.json({ ok: true });
  })
);

/**
 * @openapi
 * /api/social/posts/{id}/publish:
 *   post:
 *     summary: Publish a post immediately, ignoring its scheduled time
 *     tags: [Social]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: The post after this publish attempt }
 *       400: { description: The post has no enabled platforms }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       404: { description: No such post }
 *       409: { description: The post is already being published }
 */
router.post(
  '/posts/:id/publish',
  wrap(async (req, res) => {
    if (!validId(req, res)) return;
    const post = await SocialPost.findOne({ _id: req.params.id, user: req.userId });
    if (!post) return res.status(404).json({ error: 'NOT_FOUND' });
    if (post.status === 'publishing') return res.status(409).json({ error: 'ALREADY_PUBLISHING' });
    if (!post.targets.some((t) => t.enabled)) {
      return res.status(400).json({ error: 'NO_PLATFORMS', message: 'Turn on at least one platform.' });
    }
    post.status = 'scheduled';
    post.scheduledAt = new Date();
    post.updatedAt = new Date();
    await post.save();
    const published = await publishPostNow(post._id);
    res.json(postJson(published));
  })
);

/**
 * @openapi
 * /api/social/posts/{id}/retry:
 *   post:
 *     summary: Retry the networks that failed on a failed or partially published post
 *     tags: [Social]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: The post after this retry attempt }
 *       400: { description: The post has no enabled platforms }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       404: { description: No such post }
 *       409: { description: Only failed or partially published posts can be retried }
 */
router.post(
  '/posts/:id/retry',
  wrap(async (req, res) => {
    if (!validId(req, res)) return;
    const post = await SocialPost.findOne({ _id: req.params.id, user: req.userId });
    if (!post) return res.status(404).json({ error: 'NOT_FOUND' });
    if (!['failed', 'partial'].includes(post.status)) {
      return res.status(409).json({ error: 'NOT_RETRYABLE', message: 'Only failed or partially published posts can be retried.' });
    }
    post.status = 'scheduled';
    post.scheduledAt = new Date();
    post.attempts = 0;
    post.updatedAt = new Date();
    await post.save();
    const published = await publishPostNow(post._id);
    res.json(postJson(published));
  })
);

export default router;
