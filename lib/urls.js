'use strict';

const PASSTHROUGH = /^(data|blob|javascript|mailto|tel|sms|about|chrome|file|ftp|ws|wss):/i;

const PRIVATE_PATTERNS = [
  /^localhost$/i,
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^169\.254\./,
  /^0\./,
  /^\[?::1\]?$/,
  /\.local$/i,
  /\.internal$/i,
  /\.localhost$/i,
];

function isPrivateHostname(hostname) {
  if (!hostname) return true;
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (PRIVATE_PATTERNS.some((re) => re.test(host))) return true;
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 169 && b === 254) return true;
  }
  return false;
}

/**
 * Accepts "example.com", "https://example.com/x" etc. and returns a URL object,
 * or null when the input cannot be used.
 */
function parseTargetUrl(input, options = {}) {
  if (typeof input !== 'string') return null;
  let value = input.trim();
  if (!value) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(value) && !/^\d+\.\d+\.\d+\.\d+/.test(value)) {
      return null;
    }
    value = `https://${value}`;
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (!url.hostname) return null;
  if (!options.allowPrivate && isPrivateHostname(url.hostname)) return null;
  if (url.username || url.password) return null;
  url.hash = '';
  return url;
}

/** Stable key for caching: lowercase host, no fragment, no default port. */
function cacheKey(url) {
  try {
    const u = new URL(url);
    const path = u.pathname || '/';
    return `${u.protocol}//${u.host.toLowerCase()}${path}${u.search}`;
  } catch {
    return String(url);
  }
}

function isHttpUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Maps an absolute URL onto a local preview path.
 * Same-origin resources live under /preview/<job>/<path>; other hosts are
 * namespaced under /preview/<job>/__ext/<host>/<path>.
 */
function localizeUrl(raw, { baseUrl, jobId, currentOrigin, mainOrigin }) {
  if (raw == null) return raw;
  const value = String(raw).trim();
  if (!value) return value;
  if (value.startsWith('#')) return value;
  if (PASSTHROUGH.test(value)) return value;

  let abs;
  try {
    abs = new URL(value, baseUrl);
  } catch {
    return value;
  }
  if (abs.protocol !== 'http:' && abs.protocol !== 'https:') return value;

  const suffix = abs.pathname + abs.search + abs.hash;
  const prefix = `/preview/${jobId}`;
  if (abs.origin === currentOrigin) {
    return prefix + suffix;
  }
  return `${prefix}/__ext/${abs.host.toLowerCase()}${suffix}`;
}

/**
 * Reverse of localizeUrl: turns a preview path back into the remote URL.
 * Returns { url } or null when the path is not a valid preview request.
 */
function resolvePreviewRequest(rest, mainOrigin) {
  let path = String(rest || '');
  if (path.startsWith('/')) path = path.slice(1);
  if (path.startsWith('__ext/')) {
    const remainder = path.slice('__ext/'.length);
    const slash = remainder.indexOf('/');
    if (slash === -1) return null;
    const host = remainder.slice(0, slash);
    const tail = remainder.slice(slash);
    if (!host || /[^a-z0-9.:\-[\]]/i.test(host)) return null;
    const scheme = /:80$/.test(host) ? 'http' : 'https';
    try {
      const u = new URL(`${scheme}://${host}${tail}`);
      if (isPrivateHostname(u.hostname)) return null;
      return { url: u.toString(), origin: u.origin, pathname: u.pathname };
    } catch {
      return null;
    }
  }
  try {
    const u = new URL(mainOrigin + '/' + path);
    return { url: u.toString(), origin: u.origin, pathname: u.pathname };
  } catch {
    return null;
  }
}

/** Same-site test used to decide which pages are worth crawling. */
function sameSite(a, b) {
  try {
    const ua = new URL(a);
    const ub = new URL(b);
    const strip = (h) => h.toLowerCase().replace(/^www\./, '');
    return ua.protocol === ub.protocol && strip(ua.hostname) === strip(ub.hostname);
  } catch {
    return false;
  }
}

module.exports = {
  isPrivateHostname,
  parseTargetUrl,
  cacheKey,
  isHttpUrl,
  localizeUrl,
  resolvePreviewRequest,
  sameSite,
};
