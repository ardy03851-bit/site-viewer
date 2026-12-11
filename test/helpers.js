'use strict';

/**
 * Mirrored documents reference their assets with paths relative to their own
 * location so they keep working under any hosting prefix. Tests assert on the
 * resolved absolute preview paths, which is what the browser would request.
 */
function resolveUrls(text, docPath) {
  const base = `https://mirror.test${docPath}`;
  const resolveOne = (raw) => {
    const value = String(raw).trim();
    if (!value || value.startsWith('#') || /^(data|blob|mailto|tel|javascript|about):/i.test(value)) {
      return raw;
    }
    try {
      const url = new URL(value, base);
      return url.pathname + url.search + url.hash;
    } catch {
      return raw;
    }
  };

  let out = String(text);

  // url(...) inside style attributes and <style> blocks.
  out = out.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (match, quote, raw) => {
    const resolved = resolveOne(raw);
    return `url(${quote}${resolved}${quote})`;
  });

  // srcset-style candidate lists.
  out = out.replace(/\b(srcset|data-srcset|imagesrcset)="([^"]*)"/gi, (match, attr, value) => {
    const list = value
      .split(',')
      .map((part) => {
        const trimmed = part.trim();
        if (!trimmed) return '';
        const [candidate, ...descriptor] = trimmed.split(/\s+/);
        const resolved = resolveOne(candidate);
        return [resolved, ...descriptor].join(' ');
      })
      .filter(Boolean)
      .join(', ');
    return `${attr}="${list}"`;
  });

  // @import targets.
  out = out.replace(/@import\s+(['"])([^'"]+)\1/gi, (match, quote, raw) => `@import ${quote}${resolveOne(raw)}${quote}`);

  // Single-URL attributes.
  const attrPattern = /\b(href|src|data|action|formaction|poster|cite|background|xlink:href)="([^"]*)"/gi;
  out = out.replace(attrPattern, (match, attr, value) => `${attr}="${resolveOne(value)}"`);

  // meta refresh targets.
  out = out.replace(/(content="[^"]*?url=)([^";]+)/gi, (match, lead, raw) => `${lead}${resolveOne(raw)}`);

  return out;
}

module.exports = { resolveUrls };
