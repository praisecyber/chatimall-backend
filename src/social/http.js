// Tiny shared HTTP helpers used by every social adapter. Kept dependency-free (global fetch) so
// adding a network never means adding a package.

/** Error carrying an HTTP-ish status and a machine code, so the scheduler can report it cleanly. */
export class SocialApiError extends Error {
  constructor(message, { status = 502, code = 'PUBLISH_FAILED' } = {}) {
    super(message);
    this.name = 'SocialApiError';
    this.status = status;
    this.code = code;
  }
}

export function qs(params) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') search.set(key, String(value));
  }
  return search.toString();
}

/** JSON request that never throws on a non-2xx — the caller decides. Returns `{ ok, status, data, headers }`. */
export async function httpJson(url, { method = 'GET', headers = {}, body, timeoutMs = 20_000 } = {}) {
  const response = await fetch(url, {
    method,
    headers,
    body,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text().catch(() => '');
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { ok: response.ok, status: response.status, data, headers: response.headers };
}

/** Downloads a binary asset (our own media file) so it can be re-uploaded to a network. */
export async function httpBytes(url, { timeoutMs = 60_000 } = {}) {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) {
    throw new SocialApiError(`Could not read the media file (HTTP ${response.status}).`, { code: 'MEDIA_FETCH_FAILED' });
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  return { bytes: buffer, contentType: response.headers.get('content-type') || 'application/octet-stream' };
}

/** Picks the first error message a network returned, across the shapes they use. */
export function errorMessage(data, fallback) {
  if (!data) return fallback;
  if (typeof data === 'string') return data.slice(0, 300) || fallback;
  return (
    data?.error?.message ||
    data?.error_description ||
    data?.error?.error_user_msg ||
    (typeof data?.error === 'string' ? data.error : null) ||
    data?.message ||
    data?.detail ||
    fallback
  );
}
