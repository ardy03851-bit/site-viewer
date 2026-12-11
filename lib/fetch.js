'use strict';

const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15';

const DEFAULT_MAX_BYTES = 30 * 1024 * 1024;

/**
 * Fetches a remote resource with a timeout, a size ceiling and browser-like
 * headers so sites serve their normal markup.
 */
async function fetchResource(url, options = {}) {
  const {
    timeout = 20000,
    maxBytes = DEFAULT_MAX_BYTES,
    accept = 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    referer,
    method = 'GET',
    body,
    headers: extraHeaders,
  } = options;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const headers = {
      'user-agent': BROWSER_UA,
      accept,
      'accept-language': 'en-GB,en;q=0.9,en-US;q=0.8',
      'accept-encoding': 'gzip, deflate, br',
    };
    if (referer) headers.referer = referer;
    if (extraHeaders) {
      for (const [name, value] of Object.entries(extraHeaders)) {
        if (value !== undefined && value !== null) headers[name] = value;
      }
    }

    const init = { signal: controller.signal, redirect: 'follow', method, headers };
    if (body !== undefined && method !== 'GET' && method !== 'HEAD') init.body = body;

    const res = await fetch(url, init);

    const contentType = res.headers.get('content-type') || '';
    const declaredLength = Number(res.headers.get('content-length') || 0);
    let truncated = false;
    let buffer;

    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const chunks = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        if (total + value.length > maxBytes) {
          chunks.push(value.subarray(0, Math.max(0, maxBytes - total)));
          total = maxBytes;
          truncated = true;
          try {
            await reader.cancel();
          } catch {
            /* ignore */
          }
          break;
        }
        chunks.push(value);
        total += value.length;
      }
      buffer = Buffer.concat(chunks.map((c) => Buffer.from(c)));
    } else {
      const raw = Buffer.from(await res.arrayBuffer());
      buffer = raw.length > maxBytes ? raw.subarray(0, maxBytes) : raw;
      truncated = raw.length > maxBytes;
    }

    return {
      ok: res.ok,
      status: res.status,
      contentType,
      buffer,
      truncated,
      declaredLength,
      finalUrl: res.url || url,
    };
  } catch (error) {
    return {
      ok: false,
      status: 0,
      contentType: '',
      buffer: Buffer.alloc(0),
      truncated: false,
      declaredLength: 0,
      finalUrl: url,
      error: error && error.message ? error.message : 'request failed',
    };
  } finally {
    clearTimeout(timer);
  }
}

function mimeOf(contentType) {
  return String(contentType || '').split(';')[0].trim().toLowerCase();
}

function isHtmlType(contentType) {
  const mime = mimeOf(contentType);
  return mime === 'text/html' || mime === 'application/xhtml+xml';
}

function isCssType(contentType) {
  return mimeOf(contentType) === 'text/css';
}

function isTextType(contentType) {
  const mime = mimeOf(contentType);
  return (
    mime.startsWith('text/') ||
    mime === 'application/javascript' ||
    mime === 'application/json' ||
    mime === 'image/svg+xml' ||
    mime === 'application/xml' ||
    mime === 'application/xhtml+xml'
  );
}

function charsetFromContentType(contentType) {
  const match = /charset\s*=\s*["']?([^;"'\s]+)/i.exec(String(contentType || ''));
  return match ? match[1].trim() : null;
}

function charsetFromMarkup(buffer) {
  const head = buffer.subarray(0, 4096).toString('latin1');
  let match = /<meta[^>]+charset\s*=\s*["']?\s*([a-z0-9_\-]+)/i.exec(head);
  if (match) return match[1];
  match = /<meta[^>]+content\s*=\s*["'][^"']*charset\s*=\s*([a-z0-9_\-]+)/i.exec(head);
  if (match) return match[1];
  return null;
}

/**
 * Decodes a response body using the declared charset, the document's meta
 * charset, or UTF-8 in that order.
 */
function decodeText(buffer, contentType) {
  let label = charsetFromContentType(contentType) || charsetFromMarkup(buffer) || 'utf-8';
  const normalised = label.toLowerCase();
  if (normalised === 'iso-8859-1' || normalised === 'latin1' || normalised === 'latin-1') {
    label = 'windows-1252';
  }
  try {
    return new TextDecoder(label, { fatal: false }).decode(buffer);
  } catch {
    try {
      return new TextDecoder('utf-8', { fatal: false }).decode(buffer);
    } catch {
      return buffer.toString('utf8');
    }
  }
}

module.exports = {
  fetchResource,
  decodeText,
  isHtmlType,
  isCssType,
  isTextType,
  mimeOf,
  BROWSER_UA,
};
