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
 * Absolute preview path for a remote URL (used internally and by tests).
 * Same-origin resources live under /preview/<job>/<path>; other hosts are
 * namespaced under /preview/<job>/__ext/<host>/<path>.
 */
function previewPathFor(abs, jobId, currentOrigin) {
  const suffix = abs.pathname + abs.search + abs.hash;
  const prefix = `/preview/${jobId}`;
  if (abs.origin === currentOrigin) return prefix + suffix;
  return `${prefix}/__ext/${abs.host.toLowerCase()}${suffix}`;
}

/**
 * Relative path from one absolute path to another, so mirrored documents keep
 * working when the whole app is hosted under a sub-path (e.g. a proxy prefix).
 */
function relativePath(fromPath, toPath) {
  const clean = (value) => String(value || '/').split(/[?#]/)[0];
  const from = clean(fromPath);
  const toRaw = String(toPath || '');
  const qIndex = toRaw.search(/[?#]/);
  const to = qIndex === -1 ? toRaw : toRaw.slice(0, qIndex);
  const tail = qIndex === -1 ? '' : toRaw.slice(qIndex);

  const dirEnd = from.lastIndexOf('/');
  const dir = dirEnd === -1 ? '/' : from.slice(0, dirEnd + 1);
  const fromSegs = dir.split('/').filter(Boolean);
  const toSegs = to.split('/').filter(Boolean);

  let common = 0;
  while (common < fromSegs.length && common < toSegs.length && fromSegs[common] === toSegs[common]) {
    common += 1;
  }
  const up = new Array(fromSegs.length - common).fill('..');
  const rest = toSegs.slice(common);
  const joined = [...up, ...rest].join('/');
  return (joined || './') + tail;
}

/**
 * Maps a remote URL onto a URL usable inside the mirrored document. Output is
 * relative to the referring document so the mirror works no matter which path
 * prefix the host serves it from.
 */
function localizeUrl(raw, { baseUrl, hrefBase, jobId, currentOrigin, mainOrigin }) {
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

  const target = previewPathFor(abs, jobId, currentOrigin);

  let self;
  try {
    // Relative URLs are resolved against baseUrl but written relative to the
    // document's own location, which is where the browser will resolve them.
    const base = new URL(hrefBase || baseUrl);
    self = previewPathFor(base, jobId, currentOrigin);
  } catch {
    return target;
  }
  return relativePath(self, target);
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


/**
 * A preview id that carries its own target. Serverless hosts run many isolated
 * instances, so a preview has to be rebuildable from its URL alone rather than
 * from memory. The id is the target address in URL-safe base64.
 */
function scopeIdFor(url) {
  return Buffer.from(String(url), 'utf8').toString('base64url');
}

/** Turns a preview id back into a validated target address, or null. */
function urlFromScopeId(id, options = {}) {
  if (typeof id !== 'string' || id.length < 8 || id.length > 2048) return null;
  let raw;
  try {
    raw = Buffer.from(id, 'base64url').toString('utf8');
  } catch {
    return null;
  }
  if (!raw || Buffer.from(raw, 'utf8').toString('base64url') !== id) return null;
  return parseTargetUrl(raw, options);
}

module.exports = {
  isPrivateHostname,
  parseTargetUrl,
  cacheKey,
  isHttpUrl,
  localizeUrl,
  resolvePreviewRequest,
  sameSite,
  scopeIdFor,
  urlFromScopeId,
};
