'use strict';

const { fetchResource, decodeText, isHtmlType, isCssType } = require('./fetch');
const { rewriteHtml, rewriteCss, discoverCssAssets } = require('./rewrite');
const { sameSite, cacheKey, isHttpUrl } = require('./urls');

const MIME_BY_EXT = {
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  eot: 'application/vnd.ms-fontobject',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  wav: 'audio/wav',
  pdf: 'application/pdf',
  xml: 'application/xml',
  txt: 'text/plain; charset=utf-8',
  map: 'application/json; charset=utf-8',
};

function guessContentType(url, reported) {
  if (reported && reported.trim()) return reported;
  try {
    const ext = new URL(url).pathname.split('.').pop().toLowerCase();
    if (MIME_BY_EXT[ext]) return MIME_BY_EXT[ext];
  } catch {
    /* ignore */
  }
  return 'application/octet-stream';
}

/**
 * Mirrors a site into a SiteStore: pages within the same site (breadth first,
 * depth limited) plus every asset those pages reference, including assets
 * referenced from stylesheets.
 */
async function crawlSite({ store, startUrl, jobId, limits = {}, onProgress = () => {} }) {
  const mainOrigin = new URL(startUrl).origin;
  const config = {
    maxPages: 40,
    maxAssets: 600,
    maxDepth: 3,
    cssDepth: 4,
    concurrency: 6,
    timeout: 20000,
    maxFileBytes: 30 * 1024 * 1024,
    totalBytes: 400 * 1024 * 1024,
    timeBudgetMs: 150000,
    ...limits,
  };

  const stats = {
    pagesDone: 0,
    pagesQueued: 1,
    assetsDone: 0,
    assetsQueued: 0,
    files: 0,
    bytes: 0,
    failed: 0,
    skipped: 0,
  };

  let lastReport = 0;
  const report = (force = false) => {
    const now = Date.now();
    if (!force && now - lastReport < 250) return;
    lastReport = now;
    onProgress({ ...stats });
  };

  const queue = [];
  const scheduled = new Set();
  let active = 0;
  let pending = 0;
  let stopped = false;
  let finish;
  const finished = new Promise((resolve) => {
    finish = resolve;
  });

  const deadline = setTimeout(() => {
    stopped = true;
    stats.skipped += queue.length;
    pending -= queue.length;
    queue.length = 0;
    if (pending <= 0) finish();
  }, config.timeBudgetMs);
  if (deadline.unref) deadline.unref();

  function schedule(url, kind, depth) {
    if (stopped) return;
    if (!isHttpUrl(url)) return;
    if (kind === 'page') {
      if (depth > config.maxDepth) return;
      if (!sameSite(url, mainOrigin)) return;
      if (stats.pagesQueued >= config.maxPages) return;
    } else {
      if (depth > config.maxDepth + config.cssDepth) return;
      if (stats.assetsQueued >= config.maxAssets) return;
    }
    const key = cacheKey(url);
    if (scheduled.has(key)) return;
    scheduled.add(key);
    if (kind === 'page') stats.pagesQueued += 1;
    else stats.assetsQueued += 1;
    pending += 1;
    queue.push({ url, kind, depth });
    pump();
  }

  function pump() {
    while (active < config.concurrency && queue.length > 0) {
      const item = queue.shift();
      active += 1;
      processItem(item)
        .catch(() => {
          stats.failed += 1;
        })
        .finally(() => {
          active -= 1;
          pending -= 1;
          if (pending <= 0) {
            clearTimeout(deadline);
            finish();
          } else {
            pump();
          }
        });
    }
  }

  async function processItem({ url, kind, depth }) {
    if (stopped || stats.bytes >= config.totalBytes) return;

    const res = await fetchResource(url, {
      timeout: config.timeout,
      maxBytes: config.maxFileBytes,
      referer: mainOrigin + '/',
    });

    if (!res.ok || res.status >= 400) {
      stats.failed += 1;
      report();
      return;
    }

    let buffer = res.buffer;
    let contentType = guessContentType(url, res.contentType);
    const docUrl = res.finalUrl || url;

    if (isHtmlType(contentType)) {
      const text = decodeText(buffer, contentType);
      const rewritten = rewriteHtml(text, { docUrl, hrefBase: url, jobId, mainOrigin });
      buffer = Buffer.from(rewritten.html, 'utf8');
      contentType = 'text/html; charset=utf-8';

      if (kind === 'page') stats.pagesDone += 1;

      if (depth < config.maxDepth) {
        for (const page of rewritten.pages) schedule(page, 'page', depth + 1);
      }
      for (const asset of rewritten.assets) schedule(asset, 'asset', depth);
    } else if (isCssType(contentType)) {
      const text = decodeText(buffer, contentType);
      for (const nested of discoverCssAssets(text, docUrl)) {
        schedule(nested, 'asset', depth + 1);
      }
      buffer = Buffer.from(
        rewriteCss(text, { cssUrl: docUrl, hrefBase: url, jobId, currentOrigin: new URL(docUrl).origin, mainOrigin }),
        'utf8',
      );
      contentType = 'text/css; charset=utf-8';
    } else if (kind === 'asset') {
      stats.assetsDone += 1;
    }

    await store.put(url, buffer, contentType);
    stats.files += 1;
    stats.bytes += buffer.length;
    report();
  }

  schedule(startUrl, 'page', 0);
  report(true);

  if (pending === 0) {
    clearTimeout(deadline);
    return stats;
  }

  await finished;
  report(true);
  return stats;
}

module.exports = { crawlSite, guessContentType, MIME_BY_EXT };
