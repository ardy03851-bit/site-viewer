'use strict';

// Vercel entry point. Two platform quirks shape this file:
//
// 1. Serverless instances get a read-only project directory, so mirrored files
//    live in the writable temp directory and each request returns after a
//    bounded slice of crawling, with anything not mirrored yet fetched on
//    demand when the browser asks for it.
// 2. Vercel's filesystem routing for `api/` only resolves one path segment, so
//    a catch-all file would never see deeper preview URLs. vercel.json instead
//    rewrites every `/api/*` request here with the remainder in `svPath`, and
//    the handler restores the original URL before the app sees it.

process.env.SITE_DATA_DIR = process.env.SITE_DATA_DIR || '/tmp/sitegrab';
process.env.CRAWL_WAIT_MS = process.env.CRAWL_WAIT_MS || '9000';
process.env.CRAWL_MAX_PAGES = process.env.CRAWL_MAX_PAGES || '4';
process.env.CRAWL_MAX_ASSETS = process.env.CRAWL_MAX_ASSETS || '90';
process.env.CRAWL_CONCURRENCY = process.env.CRAWL_CONCURRENCY || '8';
// Everything the app serves at runtime lives under /api so it reaches this
// function through the rewrite below.
process.env.PREVIEW_BASE = process.env.PREVIEW_BASE || '/api/preview';

const { createApp } = require('../lib/app');

const app = createApp();

const ENTRY_PATH = /^\/api(?:\/index)?\/?$/i;
const API_PATH = /^\/api(?:$|[/.?])/i;

function splitQuery(url) {
  const index = url.indexOf('?');
  return index === -1 ? [url, ''] : [url.slice(0, index), url.slice(index + 1)];
}

/**
 * Restore the URL the rewrite moved into `svPath`. Vercel may insert the
 * remainder verbatim, keeping its slashes, or as one encoded segment; both
 * shapes have to resolve back to the same path.
 */
function restorePath(req) {
  const [pathname, query] = splitQuery(typeof req.url === 'string' ? req.url : '');
  if (!ENTRY_PATH.test(pathname)) {
    // A direct hit already carries the real URL; nothing to restore.
    if (API_PATH.test(pathname)) return pathname;
    return null;
  }

  const match = /(?:^|&)svPath=([^&]*)/.exec(query);
  if (!match) return null;

  let raw = match[1];
  if (!raw.includes('/') && /%2f/i.test(raw)) {
    try {
      raw = decodeURIComponent(raw);
    } catch {
      // Leave an undecodable remainder as it arrived.
    }
  }

  const params = new URLSearchParams(query);
  params.delete('svPath');
  const search = params.toString();
  const restored = '/api/' + raw.replace(/^\/+/, '');
  req.url = search ? `${restored}?${search}` : restored;
  return restored;
}

module.exports = (req, res) => {
  restorePath(req);
  return app(req, res);
};
module.exports.restorePath = restorePath;
