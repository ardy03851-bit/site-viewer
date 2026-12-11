'use strict';

const cheerio = require('cheerio');
const { localizeUrl, isHttpUrl } = require('./urls');
const { runtimeShimSource } = require('./shim');

const PAGE_TAGS = new Set(['a', 'area']);
const FRAME_TAGS = new Set(['iframe', 'frame']);

// Attributes that always hold a single URL.
const URL_ATTRS = {
  a: ['href'],
  area: ['href'],
  link: ['href'],
  img: ['src', 'data-src', 'data-original', 'data-lazy-src'],
  source: ['src'],
  script: ['src'],
  iframe: ['src'],
  frame: ['src'],
  embed: ['src'],
  object: ['data'],
  video: ['src', 'poster', 'data-poster'],
  audio: ['src'],
  track: ['src'],
  input: ['src', 'formaction'],
  form: ['action'],
  button: ['formaction'],
  blockquote: ['cite'],
  q: ['cite'],
  use: ['href', 'xlink:href'],
  image: ['href', 'xlink:href'],
  body: ['background'],
  table: ['background'],
  td: ['background'],
  th: ['background'],
  meta: [],
};

const SRCSET_ATTRS = ['srcset', 'data-srcset', 'imagesrcset'];

function rewriteSrcset(value, opts) {
  return String(value)
    .split(',')
    .map((part) => {
      const trimmed = part.trim();
      if (!trimmed) return '';
      const match = trimmed.match(/^(\S+)(\s+.*)?$/);
      if (!match) return trimmed;
      const localized = localizeUrl(match[1], opts);
      return localized + (match[2] || '');
    })
    .filter(Boolean)
    .join(', ');
}

/**
 * Rewrites every URL inside a stylesheet body.
 */
function rewriteCss(css, { cssUrl, hrefBase, jobId, currentOrigin, mainOrigin }) {
  const opts = { baseUrl: cssUrl, hrefBase: hrefBase || cssUrl, jobId, currentOrigin, mainOrigin };
  let out = String(css);

  out = out.replace(/url\(\s*(['"]?)([^'")]*)\1\s*\)/gi, (match, quote, raw) => {
    if (!raw || raw.startsWith('#') || /^(data|blob|about):/i.test(raw)) return match;
    const localized = localizeUrl(raw, opts);
    if (localized === raw) return match;
    return `url(${quote}${localized}${quote})`;
  });

  out = out.replace(/@import\s+(['"])([^'"]+)\1/gi, (match, quote, raw) => {
    const localized = localizeUrl(raw, opts);
    if (localized === raw) return match;
    return `@import ${quote}${localized}${quote}`;
  });

  return out;
}

function rewriteStyleAttribute(value, opts) {
  if (!value || !/url\(/i.test(value)) return value;
  return String(value).replace(/url\(\s*(['"]?)([^'")]*)\1\s*\)/gi, (match, quote, raw) => {
    if (!raw || raw.startsWith('#') || /^(data|blob|about):/i.test(raw)) return match;
    const localized = localizeUrl(raw, opts);
    if (localized === raw) return match;
    return `url(${quote}${localized}${quote})`;
  });
}

function rewriteMetaRefresh(content, opts) {
  return String(content).replace(/(url\s*=\s*)(['"]?)([^'";]+)\2/i, (match, lead, quote, raw) => {
    const localized = localizeUrl(raw, opts);
    return `${lead}${quote}${localized}${quote}`;
  });
}

/**
 * Parses and rewrites an HTML document, collecting every remote resource it
 * references so the crawler can mirror it.
 *
 * @returns {{html: string, pages: string[], assets: string[]}}
 */
function rewriteHtml(html, { docUrl, hrefBase: servedUrl, jobId, mainOrigin }) {
  const $ = cheerio.load(String(html));
  const currentOrigin = new URL(docUrl).origin;
  const opts = { baseUrl: docUrl, jobId, currentOrigin, mainOrigin };

  // Honour a <base href> while rewriting, then drop it so the mirrored copy
  // resolves against its own (preserved) path.
  let baseUrl = docUrl;
  let hrefBase = servedUrl || docUrl;
  const baseTag = $('base[href]').first();
  if (baseTag.length) {
    const raw = baseTag.attr('href');
    try {
      const resolved = new URL(raw, docUrl);
      if (isHttpUrl(resolved.href)) baseUrl = resolved.href;
    } catch {
      /* ignore malformed base */
    }
    baseTag.remove();
  }
  opts.baseUrl = baseUrl;
  opts.hrefBase = hrefBase;

  const pages = new Set();
  const assets = new Set();

  const collect = (absolute, kind) => {
    if (!isHttpUrl(absolute)) return;
    try {
      const u = new URL(absolute);
      u.hash = '';
      const cleaned = u.toString();
      if (kind === 'page') pages.add(cleaned);
      else assets.add(cleaned);
    } catch {
      /* ignore */
    }
  };

  const absoluteOf = (raw) => {
    try {
      return new URL(raw, baseUrl).toString();
    } catch {
      return null;
    }
  };

  // Walk every element that can carry a URL.
  $('*').each((_, el) => {
    const tag = (el.tagName || '').toLowerCase();
    if (tag === 'base') return;

    const attrs = URL_ATTRS[tag];
    if (attrs) {
      for (const attr of attrs) {
        const raw = $(el).attr(attr);
        if (!raw || raw.trim().startsWith('#')) continue;
        const absolute = absoluteOf(raw);
        if (!absolute || !isHttpUrl(absolute)) continue;
        const kind = PAGE_TAGS.has(tag) || FRAME_TAGS.has(tag) ? 'page' : 'asset';
        collect(absolute, kind);
        $(el).attr(attr, localizeUrl(raw, opts));
      }
    }

    for (const attr of SRCSET_ATTRS) {
      const raw = $(el).attr(attr);
      if (!raw) continue;
      String(raw)
        .split(',')
        .forEach((part) => {
          const candidate = part.trim().split(/\s+/)[0];
          if (!candidate) return;
          const absolute = absoluteOf(candidate);
          if (absolute && isHttpUrl(absolute)) collect(absolute, tag === 'img' ? 'asset' : 'asset');
        });
      $(el).attr(attr, rewriteSrcset(raw, opts));
    }

    const style = $(el).attr('style');
    if (style && /url\(/i.test(style)) {
      $(el).attr('style', rewriteStyleAttribute(style, opts));
      const matches = String(style).match(/url\(\s*(['"]?)([^'")]*)\1\s*\)/gi) || [];
      for (const m of matches) {
        const raw = m.replace(/^url\(\s*['"]?/i, '').replace(/['"]?\s*\)$/, '');
        const absolute = raw ? absoluteOf(raw) : null;
        if (absolute && isHttpUrl(absolute)) collect(absolute, 'asset');
      }
    }
  });

  // Inline <style> blocks.
  $('style').each((_, el) => {
    const css = $(el).html() || '';
    if (!css) return;
    const matches = css.match(/url\(\s*(['"]?)([^'")]*)\1\s*\)/gi) || [];
    for (const m of matches) {
      const raw = m.replace(/^url\(\s*['"]?/i, '').replace(/['"]?\s*\)$/, '');
      const absolute = raw && !raw.startsWith('#') ? absoluteOf(raw) : null;
      if (absolute && isHttpUrl(absolute)) collect(absolute, 'asset');
    }
    $(el).text(rewriteCss(css, { cssUrl: baseUrl, hrefBase, jobId, currentOrigin, mainOrigin }));
  });

  // Connection hints are meaningless against a mirror and would only create
  // pointless proxy requests.
  $('link[rel]').each((_, el) => {
    const rel = ($(el).attr('rel') || '').toLowerCase();
    if (/^(preconnect|dns-prefetch|prerender)$/.test(rel.trim())) {
      $(el).remove();
    }
  });

  // Meta refresh redirects should stay inside the mirror.
  $('meta[http-equiv]').each((_, el) => {
    const equiv = ($(el).attr('http-equiv') || '').toLowerCase();
    if (equiv === 'content-security-policy') {
      $(el).remove();
      return;
    }
    if (equiv === 'refresh') {
      const content = $(el).attr('content');
      if (content) $(el).attr('content', rewriteMetaRefresh(content, opts));
    }
  });

  // Subresource integrity no longer matches after rewriting.
  $('[integrity]').removeAttr('integrity');
  $('[crossorigin]').removeAttr('crossorigin');
  $('[nonce]').removeAttr('nonce');

  // Anything with an http(s) action/url in data attributes of common lazy-load
  // libraries is covered above; generic data-* URL attributes are picked up by
  // the lazy proxy on demand.

  // Point the page's own JavaScript requests back at this preview so apps that
  // fetch their data keep working.
  if (mainOrigin) {
    const shim = $('<script></script>');
    shim.text(runtimeShimSource({ jobId, mainOrigin }));
    const head = $('head').first();
    if (head.length) head.prepend(shim);
    else $.root().prepend(shim);
  }

  return {
    html: $.html(),
    pages: [...pages],
    assets: [...assets],
  };
}

/** Extracts asset URLs from a stylesheet so nested files get mirrored too. */
function discoverCssAssets(css, cssUrl) {
  const found = new Set();
  const push = (raw) => {
    if (!raw || raw.startsWith('#') || /^(data|blob|about):/i.test(raw)) return;
    try {
      const abs = new URL(raw.trim(), cssUrl);
      if (!isHttpUrl(abs.href)) return;
      abs.hash = '';
      found.add(abs.toString());
    } catch {
      /* ignore */
    }
  };
  const pattern = /url\(\s*(['"]?)([^'")]*)\1\s*\)/gi;
  let m;
  while ((m = pattern.exec(css))) push(m[2]);
  const importPattern = /@import\s+(['"])([^'"]+)\1/gi;
  while ((m = importPattern.exec(css))) push(m[2]);
  return [...found];
}

module.exports = { rewriteHtml, rewriteCss, rewriteSrcset, discoverCssAssets };
