import { XMLBuilder, XMLParser, XMLValidator } from 'fast-xml-parser';

export const DEFAULT_BRANDING = Object.freeze({
  appName: 'Chatimall',
  tagline: 'THE SOCIAL NETWORKS',
  logoUrl: '',
  splashUrl: '',
});

const ASSET_URL_PATTERN = /^\/api\/branding\/assets\/[0-9a-f-]{36}$/i;
const SVG_ELEMENTS = new Set([
  'svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon',
  'defs', 'linearGradient', 'radialGradient', 'stop', 'clipPath', 'mask',
  'title', 'desc', 'text', 'tspan',
]);
const SVG_TEXT_ELEMENTS = new Set(['title', 'desc', 'text', 'tspan']);
const SVG_ATTRIBUTES = new Set([
  'xmlns', 'viewBox', 'width', 'height', 'x', 'y', 'x1', 'y1', 'x2', 'y2',
  'cx', 'cy', 'r', 'rx', 'ry', 'd', 'points', 'fill', 'fill-rule', 'fill-opacity',
  'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit',
  'stroke-dasharray', 'stroke-dashoffset', 'stroke-opacity', 'opacity', 'transform',
  'id', 'clip-path', 'mask', 'gradientUnits', 'gradientTransform', 'offset',
  'stop-color', 'stop-opacity', 'preserveAspectRatio', 'version', 'role', 'aria-label',
  'font-family', 'font-size', 'font-style', 'font-weight', 'text-anchor',
  'dominant-baseline', 'letter-spacing',
]);
const SVG_PARSER = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  preserveOrder: true,
  processEntities: false,
  parseTagValue: false,
  parseAttributeValue: false,
});
const SVG_BUILDER = new XMLBuilder({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  preserveOrder: true,
  suppressEmptyNode: true,
});

export function validateBrandingPatch(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { error: 'INVALID_BRANDING' };
  }

  const patch = {};
  const stringFields = [
    ['appName', 40, false],
    ['tagline', 80, true],
    ['logoUrl', 100, true],
    ['splashUrl', 100, true],
  ];

  for (const [field, maxLength, allowEmpty] of stringFields) {
    if (!Object.hasOwn(input, field)) continue;
    const value = input[field];
    if (typeof value !== 'string') return { error: 'INVALID_BRANDING' };
    const trimmed = value.trim();
    if (trimmed.length > maxLength || (!allowEmpty && !trimmed)) {
      return { error: 'INVALID_BRANDING' };
    }
    if ((field === 'logoUrl' || field === 'splashUrl') && trimmed && !ASSET_URL_PATTERN.test(trimmed)) {
      return { error: 'INVALID_BRANDING_ASSET' };
    }
    patch[field] = trimmed;
  }

  if (Object.keys(patch).length === 0) return { error: 'EMPTY_BRANDING' };
  return { patch };
}

export function detectBrandImageType(buffer) {
  if (!Buffer.isBuffer(buffer)) return null;
  if (
    buffer.length >= 8 &&
    buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) return 'image/png';
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buffer.length >= 12 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  ) return 'image/webp';
  const prefix = buffer.toString('utf8', 0, Math.min(buffer.length, 512));
  if (/^\uFEFF?\s*(?:<\?xml[^?]*\?>\s*)?<svg(?:\s|>)/i.test(prefix)) return 'image/svg+xml';
  return null;
}

function sanitizeSvgNode(node, parentTag = null) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return null;
  if (Object.hasOwn(node, '#text')) {
    const text = node['#text'];
    if (typeof text !== 'string' || !parentTag || !SVG_TEXT_ELEMENTS.has(parentTag)) {
      return typeof text === 'string' && !text.trim() ? null : null;
    }
    return { '#text': text };
  }

  const elements = Object.keys(node).filter((key) => key !== ':@');
  if (elements.length !== 1) return null;
  const tag = elements[0];
  if (!SVG_ELEMENTS.has(tag) || (parentTag === null && tag !== 'svg')) return null;

  const attributes = node[':@'] || {};
  const safeAttributes = {};
  for (const [key, value] of Object.entries(attributes)) {
    const name = key.startsWith('@_') ? key.slice(2) : key;
    if (!SVG_ATTRIBUTES.has(name) || typeof value !== 'string') return null;
    if (name === 'xmlns' && (tag !== 'svg' || value !== 'http://www.w3.org/2000/svg')) return null;
    if (name !== 'xmlns' && /javascript:|data:|https?:|\/\/|\\\\/i.test(value)) return null;
    if (/url\s*\(/i.test(value)) {
      if (!['fill', 'stroke', 'clip-path', 'mask'].includes(name) || !/^url\(#[-\w:.]+\)$/.test(value)) {
        return null;
      }
    }
    safeAttributes[key] = value;
  }
  if (tag === 'svg' && safeAttributes['@_xmlns'] !== 'http://www.w3.org/2000/svg') return null;

  const children = node[tag];
  if (!Array.isArray(children)) return null;
  const safeChildren = [];
  for (const child of children) {
    const safeChild = sanitizeSvgNode(child, tag);
    if (safeChild) safeChildren.push(safeChild);
    else if (child && typeof child === 'object' && Object.keys(child).some((key) => key !== '#text')) {
      return null;
    } else if (child?.['#text'] && child['#text'].trim()) {
      return null;
    }
  }
  return {
    [tag]: safeChildren,
    ...(Object.keys(safeAttributes).length ? { ':@': safeAttributes } : {}),
  };
}

export function sanitizeSvg(buffer) {
  if (!Buffer.isBuffer(buffer)) return null;
  let xml = buffer.toString('utf8');
  if (xml.includes('\uFFFD') || /<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml)) return null;

  try {
    if (XMLValidator.validate(xml) !== true) return null;
    xml = xml.replace(/^\uFEFF?\s*(?:<\?xml[^?]*\?>\s*)?/i, '');
    const parsed = SVG_PARSER.parse(xml);
    if (!Array.isArray(parsed) || parsed.length !== 1) return null;
    const safeTree = sanitizeSvgNode(parsed[0]);
    if (!safeTree) return null;
    return Buffer.from(SVG_BUILDER.build([safeTree]), 'utf8');
  } catch {
    return null;
  }
}
