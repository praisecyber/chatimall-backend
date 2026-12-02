import crypto from 'node:crypto';
import mongoose from 'mongoose';
import multer from 'multer';
import { Router } from 'express';
import { requireAuth, requireAdmin, requireSuperAdmin } from '../auth.js';
import { AppConfig } from '../models.js';
import { DEFAULT_BRANDING, detectBrandImageType, sanitizeSvg, validateBrandingPatch } from '../branding.js';
import { wrap } from '../util.js';

const MAX_BRAND_ASSET_BYTES = 5 * 1024 * 1024;
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_BRAND_ASSET_BYTES, files: 1 },
});
const bucket = () => new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: 'brandingAssets' });
const router = Router();

function publicBranding(branding) {
  return {
    appName: branding?.appName || DEFAULT_BRANDING.appName,
    tagline: branding?.tagline ?? DEFAULT_BRANDING.tagline,
    logoUrl: branding?.logoUrl || '',
    splashUrl: branding?.splashUrl || '',
  };
}

/**
 * @openapi
 * /api/branding:
 *   get:
 *     summary: Get the public production branding settings
 *     tags: [System]
 *     security: []
 *     responses:
 *       200: { description: Public app name, tagline, and optional in-app image URLs }
 */
router.get(
  '/branding',
  wrap(async (_req, res) => {
    const cfg = await AppConfig.findOne({ key: 'system_settings' }).select('branding').lean();
    res.set('Cache-Control', 'no-store');
    res.json({ ok: true, branding: publicBranding(cfg?.branding) });
  })
);

/**
 * @openapi
 * /api/branding/assets/{key}:
 *   get:
 *     summary: Fetch a public production branding image
 *     tags: [System]
 *     security: []
 *     parameters:
 *       - in: path
 *         name: key
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200: { description: PNG, JPEG, WebP, or sanitized SVG image }
 *       404: { description: Image not found }
 */
router.get(
  '/branding/assets/:key',
  wrap(async (req, res) => {
    const { key } = req.params;
    if (!/^[0-9a-f-]{36}$/i.test(key)) return res.sendStatus(404);
    const file = await mongoose.connection.db.collection('brandingAssets.files').findOne({ filename: key });
    if (!file || !['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'].includes(file.contentType)) {
      return res.sendStatus(404);
    }

    res.set({
      'Content-Type': file.contentType,
      'Content-Length': String(file.length),
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'Content-Disposition': 'inline',
    });
    const stream = bucket().openDownloadStreamByName(key);
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  })
);

/**
 * @openapi
 * /api/admin/branding:
 *   get:
 *     summary: Get editable production branding settings
 *     tags: [Admin]
 *     responses:
 *       200: { description: Branding values available to a super administrator }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { description: Caller is not staff or an administrator }
 */
router.get(
  '/admin/branding',
  requireAuth,
  requireAdmin,
  wrap(async (_req, res) => {
    const cfg = await AppConfig.findOne({ key: 'system_settings' }).select('branding').lean();
    res.json({ ok: true, branding: publicBranding(cfg?.branding) });
  })
);

/**
 * @openapi
 * /api/admin/branding:
 *   patch:
 *     summary: Update production branding settings
 *     tags: [Admin]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               appName: { type: string, maxLength: 40 }
 *               tagline: { type: string, maxLength: 80 }
 *               logoUrl: { type: string, maxLength: 100 }
 *               splashUrl: { type: string, maxLength: 100 }
 *     responses:
 *       200: { description: Updated branding values }
 *       400: { description: Invalid or empty branding values }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { description: Action requires a super administrator }
 */
router.patch(
  '/admin/branding',
  requireAuth,
  requireAdmin,
  requireSuperAdmin,
  wrap(async (req, res) => {
    const result = validateBrandingPatch(req.body);
    if (result.error) {
      return res.status(400).json({
        error: result.error,
        message: 'Enter valid branding values and select an uploaded image asset.',
      });
    }

    const updates = Object.fromEntries(
      Object.entries(result.patch).map(([field, value]) => [`branding.${field}`, value])
    );
    updates.updatedAt = new Date();
    const cfg = await AppConfig.findOneAndUpdate(
      { key: 'system_settings' },
      { $set: updates, $setOnInsert: { key: 'system_settings' } },
      { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true }
    ).select('branding');
    res.json({ ok: true, branding: publicBranding(cfg.branding) });
  })
);

/**
 * @openapi
 * /api/admin/branding/assets:
 *   post:
 *     summary: Upload a production branding image
 *     description: Accepts PNG, JPEG, WebP, or sanitized SVG images up to 5 MB.
 *     tags: [Admin]
 *     requestBody:
 *       required: true
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             required: [file]
 *             properties:
 *               file: { type: string, format: binary }
 *     responses:
 *       201: { description: Uploaded image URL }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { description: Action requires a super administrator }
 *       413: { description: Image exceeds the maximum size }
 *       415: { description: Unsupported image type }
 */
router.post(
  '/admin/branding/assets',
  requireAuth,
  requireAdmin,
  requireSuperAdmin,
  (req, res, next) =>
    upload.single('file')(req, res, (err) => {
      if (err) {
        const tooBig = err.code === 'LIMIT_FILE_SIZE';
        return res.status(tooBig ? 413 : 400).json({
          error: 'UPLOAD_FAILED',
          message: tooBig ? 'Brand image must be 5 MB or smaller.' : 'Brand image upload failed.',
        });
      }
      next();
    }),
  wrap(async (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'NO_FILE', message: 'Choose an image to upload.' });
    const detectedType = detectBrandImageType(req.file.buffer);
    if (!detectedType || detectedType !== req.file.mimetype) {
      return res.status(415).json({
        error: 'UNSUPPORTED_IMAGE',
        message: 'Use a valid PNG, JPEG, WebP, or safe SVG image.',
      });
    }
    const contentType = detectedType;
    const content = contentType === 'image/svg+xml' ? sanitizeSvg(req.file.buffer) : req.file.buffer;
    if (!content) {
      return res.status(415).json({
        error: 'UNSUPPORTED_IMAGE',
        message: 'SVG must use supported shapes and local references only; scripts and external resources are not allowed.',
      });
    }

    const key = crypto.randomUUID();
    await new Promise((resolve, reject) => {
      const stream = bucket().openUploadStream(key, {
        contentType,
        metadata: { name: req.file.originalname, uploadedBy: req.userId },
      });
      stream.on('error', reject);
      stream.on('finish', resolve);
      stream.end(content);
    });
    res.status(201).json({ ok: true, url: `/api/branding/assets/${key}` });
  })
);

export default router;
