import crypto from 'node:crypto';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { config } from '../config.js';
import { EmailOtp, User } from '../models.js';
import { signToken } from '../auth.js';
import { openDeviceSession } from '../sessions.js';
import { sendWelcomeMessage } from '../assistant.js';
import { ensureSupportChat } from '../support.js';
import { sendEmailOtp } from '../email.js';
import { privateProfileJson, serialize } from './_shared.js';
import { hashOtp, normalizeEmail, normalizePhone, phoneEmailAccountConflict, safeEqual, wrap } from '../util.js';

const router = Router();
const accountConflictMessages = {
  PHONE_ALREADY_USED: 'This phone number is already linked to a different email. Sign in using the email already linked to this number.',
  EMAIL_ALREADY_USED: 'This email is already linked to a different phone number. Use the email linked to this number or sign in using the phone linked to this email.',
  PHONE_EMAIL_NOT_LINKED: 'This phone account has no verified email linked to it. Contact support to link a verified email before signing in.',
  ACCOUNT_DETAILS_MISMATCH: 'This phone number and email are already associated with different accounts.',
};

function respondWithAccountConflict(res, conflict) {
  return res.status(409).json({
    error: conflict,
    message: accountConflictMessages[conflict],
  });
}

const limiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 40,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'RATE_LIMITED', message: 'Too many attempts. Please try again later.' },
});

const verifyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'RATE_LIMITED', message: 'Too many verification attempts. Try again later.' },
});

const phoneRecoveryLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'RATE_LIMITED', message: 'Too many recovery attempts. Try again later.' },
});

/**
 * @openapi
 * /api/auth/phone/recovery/request:
 *   post:
 *     summary: Send an account recovery code to the email linked to a phone account
 *     description: The response does not reveal whether the phone is registered. Codes are sent only to that account's verified email; this does not change account identifiers.
 *     tags: [Auth]
 *     security: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [phone]
 *             properties:
 *               phone: { type: string, example: "+15551234567" }
 *     responses:
 *       200: { description: If eligible, a recovery code was sent to the linked verified email }
 *       400: { description: Invalid phone number }
 *       429: { description: Too many recovery attempts }
 *       502: { description: Email provider could not send the code }
 *       503: { description: Email delivery is not configured }
 */
router.post(
  '/phone/recovery/request',
  phoneRecoveryLimiter,
  wrap(async (req, res) => {
    const phone = normalizePhone(req.body?.phone);
    if (!phone) return res.status(400).json({ error: 'INVALID_PHONE', message: 'Enter a valid phone number.' });

    const genericResponse = {
      ok: true,
      message: 'If this number is eligible for recovery, follow the instructions sent to its linked verified email.',
    };
    const user = await User.findOne({ phone, email: { $exists: true, $ne: null }, emailVerifiedAt: { $ne: null } })
      .select('_id phone email emailVerifiedAt')
      .lean();
    if (!user) return res.json(genericResponse);

    const recent = await EmailOtp.countDocuments({
      phone,
      purpose: 'phone-recovery',
      createdAt: { $gt: new Date(Date.now() - 3600 * 1000) },
    });
    if (recent >= 5) return res.json(genericResponse);

    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    const otp = await EmailOtp.create({
      phone,
      email: user.email,
      user: user._id,
      purpose: 'phone-recovery',
      codeHash: hashOtp(config.jwtSecret, `${phone}:${user.email}:recovery`, code),
      expiresAt: new Date(Date.now() + 5 * 60 * 1000),
    });
    try {
      await sendEmailOtp(user.email, code);
    } catch (err) {
      await EmailOtp.deleteOne({ _id: otp._id }).catch((cleanupError) => {
        console.error('Could not remove a phone recovery OTP after email delivery failed:', cleanupError);
      });
      if (err.message === 'EMAIL_NOT_CONFIGURED') {
        console.error('[auth] Email delivery is not configured.');
        return res.status(503).json({
          error: 'EMAIL_NOT_CONFIGURED',
          message: 'Account recovery by email is temporarily unavailable. Please try again later.',
        });
      }
      console.error('Phone recovery email OTP delivery failed:', err.message);
      return res.status(502).json({ error: 'EMAIL_FAILED', message: 'Could not send the recovery email. Try again.' });
    }

    return res.json({ ...genericResponse, ...(config.devOtpEcho ? { dev_code: code } : {}) });
  })
);

/**
 * @openapi
 * /api/auth/phone/recovery/verify:
 *   post:
 *     summary: Complete phone-based account recovery with the linked-email code
 *     description: The phone only locates the account. The code must be read from its already-linked verified email.
 *     tags: [Auth]
 *     security: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [phone, code]
 *             properties:
 *               phone: { type: string, example: "+15551234567" }
 *               code: { type: string, pattern: '^\\d{6}$' }
 *               pin: { type: string, description: Required when account security PIN is enabled }
 *     responses:
 *       200: { description: Account recovery successful }
 *       400: { description: Invalid input }
 *       401: { description: Invalid or expired code, or invalid security PIN }
 *       428: { description: Account security PIN required }
 *       429: { description: Too many verification attempts }
 */
router.post(
  '/phone/recovery/verify',
  verifyLimiter,
  wrap(async (req, res) => {
    const phone = normalizePhone(req.body?.phone);
    const code = String(req.body?.code ?? '').trim();
    if (!phone || !/^\d{6}$/.test(code)) {
      return res.status(400).json({ error: 'INVALID', message: 'Enter your phone number and the 6-digit recovery code.' });
    }

    const otp = await EmailOtp.findOne({
      phone,
      purpose: 'phone-recovery',
      expiresAt: { $gt: new Date() },
    }).sort({ createdAt: -1 });
    if (!otp) return res.status(401).json({ error: 'BAD_CODE', message: 'That code is incorrect or has expired.' });

    const updatedOtp = await EmailOtp.findOneAndUpdate(
      { _id: otp._id, attempts: { $lt: 5 } },
      { $inc: { attempts: 1 } },
      { new: true }
    );
    if (!updatedOtp) {
      return res.status(429).json({ error: 'TOO_MANY_ATTEMPTS', message: 'Too many wrong codes. Request a new one.' });
    }
    if (!safeEqual(updatedOtp.codeHash, hashOtp(config.jwtSecret, phone + ':' + otp.email + ':recovery', code))) {
      return res.status(401).json({ error: 'BAD_CODE', message: 'That code is incorrect or has expired.' });
    }

    const user = await User.findOne({
      _id: otp.user,
      phone,
      email: otp.email,
      emailVerifiedAt: { $ne: null },
    }).select('+twoFactorPinHash');
    if (!user) return res.status(401).json({ error: 'BAD_CODE', message: 'That code is incorrect or has expired.' });

    if (user.settings?.security?.twoFactorAuth) {
      const pin = String(req.body?.pin ?? '').trim();
      if (!/^\d{6,12}$/.test(pin)) {
        return res.status(428).json({ error: 'SECOND_FACTOR_REQUIRED', message: 'Enter your account security PIN.' });
      }
      const identity = user.phone ?? user.email;
      if (!user.twoFactorPinHash || !safeEqual(user.twoFactorPinHash, hashOtp(config.jwtSecret, identity, `two-factor:${pin}`))) {
        return res.status(401).json({ error: 'BAD_SECOND_FACTOR', message: 'The account security PIN is incorrect.' });
      }
    }

    user.phoneVerifiedAt = new Date();
    await user.save();
    const device = await openDeviceSession(user._id, { platform: req.body?.platform, name: req.body?.device_name });
    await EmailOtp.deleteMany({ phone, purpose: 'phone-recovery' });
    // Every sign-in makes sure the 24/7 support chat exists, so accounts created before this feature get one too.
    void ensureSupportChat(user._id);
    return res.json({ token: signToken(user._id, device.id), user: privateProfileJson(user) });
  })
);

/**
 * @openapi
 * /api/auth/otp/email/request:
 *   post:
 *     summary: Send a phone sign-in code to the supplied email address
 *     description: Codes are sent to the email linked to the account. Completing email OTP marks the submitted phone as verified for this account; it confirms access to the email, not possession of the SIM.
 *     tags: [Auth]
 *     security: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [phone, email]
 *             properties:
 *               phone: { type: string, example: "+2349121598033" }
 *               email: { type: string, format: email }
 *     responses:
 *       200: { description: Code sent by email }
 *       400: { description: Invalid phone number or email }
 *       409: { description: Email or phone is already linked elsewhere, or this existing phone account has no verified email }
 *       429: { description: Too many code requests }
 *       502: { description: Email provider could not send the code }
 *       503: { description: Email delivery is not configured }
 */
router.post(
  '/otp/email/request',
  limiter,
  wrap(async (req, res) => {
    const phone = normalizePhone(req.body?.phone);
    const email = normalizeEmail(req.body?.email);
    if (!phone || !email) {
      return res.status(400).json({ error: 'INVALID', message: 'Enter a valid phone number and email address.' });
    }
    if (config.testPhones[phone]) return res.json({ ok: true });

    const [phoneUser, emailUser] = await Promise.all([
      User.findOne({ phone }).select('_id phone email emailVerifiedAt'),
      User.findOne({ email }).select('_id phone email'),
    ]);
    const accountConflict = phoneEmailAccountConflict(phoneUser, emailUser, phone, email);
    if (accountConflict) return respondWithAccountConflict(res, accountConflict);

    const recent = await EmailOtp.countDocuments({
      phone,
      purpose: 'phone-login',
      createdAt: { $gt: new Date(Date.now() - 3600 * 1000) },
    });
    if (recent >= 5) {
      return res.status(429).json({ error: 'RATE_LIMITED', message: 'Too many codes requested for this number. Try again in an hour.' });
    }

    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    const otp = await EmailOtp.create({
      phone,
      email,
      user: phoneUser?._id ?? emailUser?._id,
      purpose: 'phone-login',
      codeHash: hashOtp(config.jwtSecret, `${phone}:${email}`, code),
      expiresAt: new Date(Date.now() + 5 * 60 * 1000),
    });
    try {
      await sendEmailOtp(email, code);
    } catch (err) {
      await EmailOtp.deleteOne({ _id: otp._id }).catch((cleanupError) => {
        console.error('Could not remove a phone sign-in OTP after email delivery failed:', cleanupError);
      });
      if (err.message === 'EMAIL_NOT_CONFIGURED') {
        console.error('[auth] Email delivery is not configured.');
        return res.status(503).json({
          error: 'EMAIL_NOT_CONFIGURED',
          message: 'Email verification is temporarily unavailable. Please try again later.',
        });
      }
      console.error('Phone sign-in email OTP delivery failed:', err.message);
      return res.status(502).json({ error: 'EMAIL_FAILED', message: 'Could not send the verification email. Try again.' });
    }
    return res.json({ ok: true, ...(config.devOtpEcho ? { dev_code: code } : {}) });
  })
);

/**
 * @openapi
 * /api/auth/otp/email/verify:
 *   post:
 *     summary: Verify an email code for a phone sign-in
 *     description: The verified email is associated with the submitted phone account.
 *     tags: [Auth]
 *     security: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [phone, email, code]
 *             properties:
 *               phone: { type: string, example: "+2349121598033" }
 *               email: { type: string, format: email }
 *               code: { type: string, pattern: '^\\d{4,8}$' }
 *               pin: { type: string, description: Required when account security PIN is enabled }
 *     responses:
 *       200: { description: Login successful }
 *       400: { description: Invalid input }
 *       401: { description: Invalid or expired code }
 *       409: { description: Phone and email are associated with different accounts }
 *       428: { description: Account security PIN required }
 *       429: { description: Too many verification attempts }
 */
router.post(
  '/otp/email/verify',
  verifyLimiter,
  wrap(async (req, res) => {
    const phone = normalizePhone(req.body?.phone);
    const email = normalizeEmail(req.body?.email);
    const code = String(req.body?.code ?? '').trim();
    if (!phone || !email || !/^\d{4,8}$/.test(code)) {
      return res.status(400).json({ error: 'INVALID', message: 'Enter your phone number, email, and the code we sent you.' });
    }

    let codeIsValid = false;
    const fixedCode = config.testPhones[phone];
    if (fixedCode) {
      codeIsValid = safeEqual(fixedCode, code);
    } else {
      const otp = await EmailOtp.findOne({
        phone,
        email,
        purpose: 'phone-login',
        expiresAt: { $gt: new Date() },
      }).sort({ createdAt: -1 });
      if (!otp) return res.status(401).json({ error: 'BAD_CODE', message: 'That code is incorrect or has expired.' });

      const updatedOtp = await EmailOtp.findOneAndUpdate(
        { _id: otp._id, attempts: { $lt: 5 } },
        { $inc: { attempts: 1 } },
        { new: true }
      );
      if (!updatedOtp) {
        return res.status(429).json({ error: 'TOO_MANY_ATTEMPTS', message: 'Too many wrong codes. Request a new one.' });
      }
      codeIsValid = safeEqual(updatedOtp.codeHash, hashOtp(config.jwtSecret, `${phone}:${email}`, code));
    }
    if (!codeIsValid) {
      return res.status(401).json({ error: 'BAD_CODE', message: 'That code is incorrect or has expired.' });
    }

    const [phoneUser, emailUser] = await Promise.all([
      User.findOne({ phone }).select('+twoFactorPinHash'),
      User.findOne({ email }).select('+twoFactorPinHash'),
    ]);
    const accountConflict = phoneEmailAccountConflict(phoneUser, emailUser, phone, email);
    if (accountConflict) return respondWithAccountConflict(res, accountConflict);

    let user = phoneUser ?? emailUser;
    const isNewAccount = !user;
    const pinIdentity = user?.phone ?? user?.email ?? phone;
    if (!user) {
      try {
        user = await User.create({ phone, email, emailVerifiedAt: new Date() });
      } catch (err) {
        if (err?.code === 11000) {
          const conflict = err.keyPattern?.phone
            ? 'PHONE_ALREADY_USED'
            : err.keyPattern?.email
              ? 'EMAIL_ALREADY_USED'
              : 'ACCOUNT_DETAILS_MISMATCH';
          return respondWithAccountConflict(res, conflict);
        }
        throw err;
      }
    } else {
      if (user.phone !== phone) {
        user.phone = phone;
        user.phoneVerifiedAt = null;
      }
      user.email = email;
      user.emailVerifiedAt = new Date();
    }

    if (user.settings?.security?.twoFactorAuth) {
      const pin = String(req.body?.pin ?? '').trim();
      if (!/^\d{6,12}$/.test(pin)) {
        return res.status(428).json({ error: 'SECOND_FACTOR_REQUIRED', message: 'Enter your account security PIN.' });
      }
      const expected = user.twoFactorPinHash;
      if (!expected || !safeEqual(expected, hashOtp(config.jwtSecret, pinIdentity, `two-factor:${pin}`))) {
        return res.status(401).json({ error: 'BAD_SECOND_FACTOR', message: 'The account security PIN is incorrect.' });
      }
      if (pinIdentity !== phone) {
        user.twoFactorPinHash = hashOtp(config.jwtSecret, phone, `two-factor:${pin}`);
      }
    }

    user.phoneVerifiedAt = new Date();
    try {
      await user.save();
    } catch (err) {
      if (err?.code === 11000) {
        const conflict = err.keyPattern?.phone
          ? 'PHONE_ALREADY_USED'
          : err.keyPattern?.email
            ? 'EMAIL_ALREADY_USED'
            : 'ACCOUNT_DETAILS_MISMATCH';
        return respondWithAccountConflict(res, conflict);
      }
      throw err;
    }
    const device = await openDeviceSession(user._id, { platform: req.body?.platform, name: req.body?.device_name });
    await EmailOtp.deleteMany({ phone, purpose: 'phone-login' });
    if (isNewAccount) void sendWelcomeMessage(user._id);
    // Every sign-in makes sure the 24/7 support chat exists, so accounts created before this feature get one too.
    void ensureSupportChat(user._id);
    return res.json({ token: signToken(user._id, device.id), user: privateProfileJson(user) });
  })
);

/**
 * @openapi
 * /api/auth/email/otp/request:
 *   post:
 *     summary: Request a sign-in code for a verified account email
 *     tags: [Auth]
 *     security: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [email]
 *             properties:
 *               email: { type: string, format: email }
 *     responses:
 *       200: { description: A code was sent if the email is linked and verified }
 *       400: { description: Invalid email address }
 *       429: { description: Too many code requests }
 *       502: { description: Email provider could not send the code }
 *       503: { description: Email delivery is not configured }
 */
router.post(
  '/email/otp/request',
  limiter,
  wrap(async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    if (!email) return res.status(400).json({ error: 'INVALID_EMAIL', message: 'Enter a valid email address.' });

    const recent = await EmailOtp.countDocuments({
      email,
      purpose: 'login',
      createdAt: { $gt: new Date(Date.now() - 3600 * 1000) },
    });
    if (recent >= 5) {
      return res.status(429).json({ error: 'RATE_LIMITED', message: 'Too many codes requested for this email. Try again in an hour.' });
    }

    const existingUser = await User.findOne({ email, emailVerifiedAt: { $ne: null } }).select('_id').lean();
    const userId = existingUser?._id ?? null;
    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    const otp = await EmailOtp.create({
      email,
      user: userId,
      purpose: 'login',
      codeHash: hashOtp(config.jwtSecret, email, code),
      expiresAt: new Date(Date.now() + 5 * 60 * 1000),
    });
    try {
      await sendEmailOtp(email, code);
    } catch (err) {
      await EmailOtp.deleteOne({ _id: otp._id }).catch((cleanupError) => {
        console.error('Could not remove an email OTP after delivery failed:', cleanupError);
      });
      if (err.message === 'EMAIL_NOT_CONFIGURED') {
        console.error('[auth] Email delivery is not configured.');
        return res.status(503).json({
          error: 'EMAIL_NOT_CONFIGURED',
          message: 'Email sign-in is temporarily unavailable. Please try again later.',
        });
      }
      console.error('Email OTP delivery failed:', err.message);
      return res.status(502).json({ error: 'EMAIL_FAILED', message: 'Could not send the email. Try again.' });
    }
    return res.json({ ok: true, ...(config.devOtpEcho ? { dev_code: code } : {}) });
  })
);

/**
 * @openapi
 * /api/auth/email/otp/verify:
 *   post:
 *     summary: Verify an email sign-in code and return a session
 *     description: If this account has a phone number, successful email sign-in also marks that phone as verified for the account.
 *     tags: [Auth]
 *     security: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [email, code]
 *             properties:
 *               email: { type: string, format: email }
 *               code: { type: string, pattern: '^\\d{4,8}$' }
 *               pin: { type: string, description: Required when two-step verification is enabled }
 *     responses:
 *       200: { description: Login successful }
 *       400: { description: Invalid input }
 *       401: { description: Invalid or expired code }
 *       428: { description: Account security PIN required }
 *       429: { description: Too many verification attempts }
 */
router.post(
  '/email/otp/verify',
  verifyLimiter,
  wrap(async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    const code = String(req.body?.code ?? '').trim();
    if (!email || !/^\d{4,8}$/.test(code)) {
      return res.status(400).json({ error: 'INVALID', message: 'Enter the code we sent you.' });
    }
    const otp = await EmailOtp.findOne({
      email,
      purpose: 'login',
      expiresAt: { $gt: new Date() },
    }).sort({ createdAt: -1 });
    if (!otp) return res.status(401).json({ error: 'BAD_CODE', message: 'That code is incorrect or has expired.' });

    const updatedOtp = await EmailOtp.findOneAndUpdate(
      { _id: otp._id, attempts: { $lt: 5 } },
      { $inc: { attempts: 1 } },
      { new: true }
    );
    if (!updatedOtp) {
      return res.status(429).json({ error: 'TOO_MANY_ATTEMPTS', message: 'Too many wrong codes. Request a new one.' });
    }
    if (!safeEqual(updatedOtp.codeHash, hashOtp(config.jwtSecret, email, code))) {
      return res.status(401).json({ error: 'BAD_CODE', message: 'That code is incorrect or has expired.' });
    }

    const existingUser = await User.findOne({ email, emailVerifiedAt: { $ne: null } }).select('+twoFactorPinHash').lean();
    let user = existingUser;
    const isNewAccount = !existingUser;
    if (!user) {
      user = await User.findOneAndUpdate(
        { email },
        {
          $set: { email, emailVerifiedAt: new Date() },
        },
        { upsert: true, new: true, setDefaultsOnInsert: true, runValidators: true }
      ).select('+twoFactorPinHash').lean();
    }
    if (!user) return res.status(401).json({ error: 'BAD_CODE', message: 'That code is incorrect or has expired.' });
    if (user.settings?.security?.twoFactorAuth) {
      const pin = String(req.body?.pin ?? '').trim();
      if (!/^\d{6,12}$/.test(pin)) {
        return res.status(428).json({ error: 'SECOND_FACTOR_REQUIRED', message: 'Enter your account security PIN.' });
      }
      const expected = user.twoFactorPinHash;
      if (!expected || !safeEqual(expected, hashOtp(config.jwtSecret, user.phone ?? email, `two-factor:${pin}`))) {
        return res.status(401).json({ error: 'BAD_SECOND_FACTOR', message: 'The account security PIN is incorrect.' });
      }
    }
    const updatedUser = user.phone
      ? await User.findByIdAndUpdate(user._id, { $set: { phoneVerifiedAt: new Date() } }, { new: true }).lean()
      : user;
    if (!updatedUser) return res.status(401).json({ error: 'UNAUTHORIZED' });
    const device = await openDeviceSession(user._id, { platform: req.body?.platform, name: req.body?.device_name });
    await EmailOtp.deleteMany({ email, purpose: 'login' });
    if (isNewAccount) void sendWelcomeMessage(user._id);
    // Every sign-in makes sure the 24/7 support chat exists, so accounts created before this feature get one too.
    void ensureSupportChat(user._id);
    return res.json({ token: signToken(user._id, device.id), user: privateProfileJson(updatedUser) });
  })
);

export default router;
