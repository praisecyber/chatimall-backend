import test from 'node:test';
import assert from 'node:assert/strict';
import { detectBrandImageType, sanitizeSvg, validateBrandingPatch } from '../src/branding.js';

test('detects supported image types from their file signatures', () => {
  assert.equal(
    detectBrandImageType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
    'image/png'
  );
  assert.equal(detectBrandImageType(Buffer.from([0xff, 0xd8, 0xff])), 'image/jpeg');
  assert.equal(detectBrandImageType(Buffer.from('RIFF0000WEBP')), 'image/webp');
  assert.equal(detectBrandImageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), 'image/svg+xml');
  assert.equal(detectBrandImageType(Buffer.from('not an image')), null);
});

test('sanitizes safe SVG and rejects active content or external references', () => {
  const safe = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" fill="green"/></svg>'
  );
  const sanitized = sanitizeSvg(safe);
  assert.ok(sanitized);
  assert.match(sanitized.toString(), /<circle/);

  assert.equal(
    sanitizeSvg(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')),
    null
  );
  assert.equal(
    sanitizeSvg(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><image href="https://example.com/a.png"/></svg>')),
    null
  );
});

test('accepts only bounded branding values and server-owned image URLs', () => {
  const result = validateBrandingPatch({
    appName: '  Chatimall Plus  ',
    tagline: 'Better conversations',
    logoUrl: '/api/branding/assets/12345678-1234-1234-1234-123456789abc',
  });
  assert.deepEqual(result, {
    patch: {
      appName: 'Chatimall Plus',
      tagline: 'Better conversations',
      logoUrl: '/api/branding/assets/12345678-1234-1234-1234-123456789abc',
    },
  });

  assert.equal(validateBrandingPatch({ appName: '   ' }).error, 'INVALID_BRANDING');
  assert.equal(validateBrandingPatch({ splashUrl: 'https://example.com/image.png' }).error, 'INVALID_BRANDING_ASSET');
  assert.equal(validateBrandingPatch({}).error, 'EMPTY_BRANDING');
});
