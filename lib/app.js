'use strict';

const path = require('node:path');
const express = require('express');
const { JobManager } = require('./jobs');
const { resolvePreviewRequest, cacheKey } = require('./urls');
const { fetchResource, decodeText, isHtmlType, isCssType, mimeOf } = require('./fetch');
const { rewriteHtml, rewriteCss } = require('./rewrite');
const { guessContentType } = require('./crawler');

/** Optional crawl budget overrides, used by serverless hosts with time limits. */
function envLimits() {
  const limits = {};
  for (const [env, key] of [
    ['CRAWL_MAX_PAGES', 'maxPages'],
    ['CRAWL_MAX_ASSETS', 'maxAssets'],
    ['CRAWL_MAX_DEPTH', 'maxDepth'],
    ['CRAWL_CONCURRENCY', 'concurrency'],
  ]) {
    const value = Number(process.env[env]);
    if (Number.isFinite(value) && value > 0) limits[key] = value;
  }
  return limits;
}

function createApp(options = {}) {
  const dataDir = options.dataDir || process.env.SITE_DATA_DIR || path.join(__dirname, '..', 'data');
  const limits = options.limits || envLimits();
  const manager = new JobManager({
    dataDir,
    limits,
    maxConcurrent: options.maxConcurrent || Number(process.env.MAX_CONCURRENT || 3),
    allowPrivate: !!options.allowPrivate,
    waitMs: options.waitMs != null ? options.waitMs : Number(process.env.CRAWL_WAIT_MS || 0),
  });

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', true);

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    if (req.path.startsWith('/api') || req.path.startsWith('/preview')) {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    }
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });

  app.use('/api', express.json({ limit: '4kb' }));

  // Simple sliding-window limiter for job creation.
  const attempts = new Map();
  function rateLimited(ip) {
    const now = Date.now();
    const windowMs = 10 * 60 * 1000;
    const list = (attempts.get(ip) || []).filter((t) => now - t < windowMs);
    if (list.length >= 15) {
      attempts.set(ip, list);
      return true;
    }
    list.push(now);
    attempts.set(ip, list);
    if (attempts.size > 5000) attempts.clear();
    return false;
  }

  app.get('/api/health', (req, res) => {
    res.json({ ok: true, jobs: manager.jobs.size, running: manager.running });
  });

  app.post('/api/jobs', async (req, res) => {
    const ip = req.ip || 'unknown';
    if (rateLimited(ip)) {
      return res.status(429).json({ error: 'Too many requests. Please wait a few minutes and try again.' });
    }
    const url = req.body && req.body.url;
    if (typeof url !== 'string' || url.length > 2048) {
      return res.status(400).json({ error: 'Enter a website address to load.' });
    }
    const result = await manager.create(url);
    if (result.error) {
      return res.status(result.busy ? 429 : 400).json({ error: result.error });
    }
    res.status(201).json({ job: manager.publicView(result.job) });
  });

  app.get('/api/jobs/:id', async (req, res) => {
    const job = manager.get(req.params.id) || (await manager.recover(req.params.id));
    if (!job) return res.status(404).json({ error: 'That preview is no longer available.' });
    res.json({ job: manager.publicView(job) });
  });

  const inflight = new Map();

  // Headers of the browser's own request that must not be replayed upstream.
  const SKIP_REQUEST_HEADERS = new Set([
    'host',
    'connection',
    'content-length',
    'accept-encoding',
    'transfer-encoding',
    'upgrade',
    'keep-alive',
    'te',
    'trailer',
    'cookie',
    'x-forwarded-for',
    'x-forwarded-host',
    'x-forwarded-proto',
    'x-real-ip',
    'x-vercel-id',
    'cdn-loop',
  ]);

  const CHALLENGE_HINT = /(just a moment|checking your browser|enable javascript and cookies|cf-mitigated|challenge-platform|attention required)/i;

  function isChallenge(remote) {
    if (!remote || ![403, 429, 503].includes(remote.status)) return false;
    if (!remote.buffer || !remote.buffer.length) return false;
    const head = remote.buffer.subarray(0, 4000).toString('utf8');
    return CHALLENGE_HINT.test(head);
  }

  async function mirrorResource(job, url, options = {}) {
    const method = String(options.method || 'GET').toUpperCase();
    const cacheable = method === 'GET' || method === 'HEAD';
    const key = cacheKey(url);
    if (cacheable && inflight.has(key)) return inflight.get(key);
    const work = (async () => {
      const headers = {};
      const incoming = options.requestHeaders || {};
      for (const [name, value] of Object.entries(incoming)) {
        if (!value || SKIP_REQUEST_HEADERS.has(name)) continue;
        headers[name] = Array.isArray(value) ? value.join(', ') : String(value);
      }
      const requestType = options.contentType;
      if (requestType) headers['content-type'] = requestType;
      const remote = await fetchResource(url, {
        timeout: 25000,
        method,
        body: options.body,
        headers: Object.keys(headers).length ? headers : undefined,
      });
      if (!remote.ok || remote.status >= 400) {
        // Bot protection answers with a challenge page instead of content, and
        // saying so is more useful than an empty preview.
        if (isChallenge(remote)) return { blocked: true };
        return null;
      }
      let buffer = remote.buffer;
      let type = guessContentType(remote.finalUrl || url, remote.contentType);
      const docUrl = remote.finalUrl || url;
      if (isHtmlType(type)) {
        const html = rewriteHtml(decodeText(buffer, type), {
          docUrl,
          hrefBase: url,
          jobId: job.id,
          mainOrigin: job.origin,
        }).html;
        buffer = Buffer.from(html, 'utf8');
        type = 'text/html; charset=utf-8';
      } else if (isCssType(type)) {
        const css = rewriteCss(decodeText(buffer, type), {
          cssUrl: docUrl,
          hrefBase: url,
          jobId: job.id,
          currentOrigin: new URL(docUrl).origin,
          mainOrigin: job.origin,
        });
        buffer = Buffer.from(css, 'utf8');
        type = 'text/css; charset=utf-8';
      }
      if (!cacheable) return { buffer, type };
      try {
        await job.store.put(url, buffer, type);
      } catch {
        /* keep serving even if the disk write fails */
      }
      return { buffer, type };
    })().finally(() => inflight.delete(key));
    inflight.set(key, work);
    return work;
  }

  function sendBuffer(req, res, buffer, type) {
    res.setHeader('Content-Type', type);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.setHeader('Content-Disposition', 'inline');

    const isMedia = /^(video|audio)\//i.test(mimeOf(type)) || mimeOf(type) === 'application/octet-stream';
    const range = req.headers.range;
    if (isMedia && range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (match) {
        const size = buffer.length;
        let start = match[1] === '' ? null : Number(match[1]);
        let end = match[2] === '' ? null : Number(match[2]);
        if (start === null && end !== null) {
          start = Math.max(0, size - end);
          end = size - 1;
        }
        start = start === null ? 0 : start;
        end = end === null ? size - 1 : Math.min(end, size - 1);
        if (start <= end && start < size) {
          const chunk = buffer.subarray(start, end + 1);
          res.status(206);
          res.setHeader('Accept-Ranges', 'bytes');
          res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
          res.setHeader('Content-Length', chunk.length);
          return res.end(chunk);
        }
      }
    }

    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Length', buffer.length);
    res.end(buffer);
  }

  const previewBase = (process.env.PREVIEW_BASE || '/preview').replace(/\/+$/, '');

  // Bodies of API calls a mirrored app makes have to reach the original site.
  app.use(previewBase, express.raw({ type: () => true, limit: '25mb' }));

  app.all([`${previewBase}/:jobId`, `${previewBase}/:jobId/*`], async (req, res, next) => {
    try {
      const job = manager.get(req.params.jobId) || (await manager.recover(req.params.jobId));
      if (!job) {
        return res.status(404).type('html').send('<!doctype html><meta name="viewport" content="width=device-width"><p style="font:16px -apple-system,system-ui,sans-serif;padding:24px">This preview has expired. Load the site again to rebuild it.</p>');
      }

      // Redirects stay relative so the app keeps working when it is hosted
      // under a path prefix (for example a proxy).
      if (req.path.replace(/\/$/, '') === `${previewBase}/${job.id}` && !req.originalUrl.split('?')[0].endsWith('/')) {
        return res.redirect(301, `${job.id}/`);
      }

      const rest = req.params[0] || '';

      // The bare preview root shows the page the visitor asked for. Send the
      // browser to that page's real path instead of aliasing it, so relative
      // links inside the mirrored document keep resolving correctly.
      if (!rest && job.startPath && job.startPath !== '/' && job.startPath !== '') {
        return res.redirect(302, job.startPath.replace(/^\/+/, ''));
      }

      const resolved = resolvePreviewRequest(rest, job.origin);
      if (!resolved) return res.status(400).type('text').send('Invalid preview path');

      const query = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
      const targetUrl = resolved.url + query;

      const method = String(req.method || 'GET').toUpperCase();
      const isRead = method === 'GET' || method === 'HEAD';

      const entry = isRead ? job.store.get(targetUrl) : null;
      if (entry) {
        const buffer = await job.store.read(entry);
        if (buffer) return sendBuffer(req, res, buffer, entry.type);
      }

      let body;
      if (!isRead) {
        if (Buffer.isBuffer(req.body) && req.body.length) body = req.body;
        else if (typeof req.body === 'string' && req.body) body = Buffer.from(req.body);
        else if (req.body && typeof req.body === 'object') body = Buffer.from(JSON.stringify(req.body));
      }
      const fetched = await mirrorResource(job, targetUrl, {
        method,
        body,
        contentType: req.headers['content-type'],
        requestHeaders: req.headers,
      });
      if (fetched && fetched.blocked) {
        return res.status(502).type('html').send(
          '<!doctype html><meta name="viewport" content="width=device-width"><body style="margin:0;display:grid;place-items:center;height:100vh;padding:24px;font:15px -apple-system,system-ui,sans-serif;color:#555;background:#fff;text-align:center">This site checks that visitors are real people before it shows anything, so it cannot be copied here.</body>',
        );
      }
      if (!fetched) {
        return res.status(404).type('html').send(
          '<!doctype html><meta name="viewport" content="width=device-width"><body style="margin:0;display:grid;place-items:center;height:100vh;font:15px -apple-system,system-ui,sans-serif;color:#666;background:#fff">Resource not available in this mirror.</body>',
        );
      }
      return sendBuffer(req, res, fetched.buffer, fetched.type);
    } catch (error) {
      return next(error);
    }
  });

  app.use(express.static(path.join(__dirname, '..', 'public'), { index: 'index.html', maxAge: '1h' }));

  app.use((req, res) => {
    res.status(404).type('text').send('Not found');
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    res.status(500).type('text').send('Something went wrong');
  });

  manager.init().catch(() => {});
  app.locals.manager = manager;
  return app;
}

if (require.main === module) {
  const port = Number(process.env.PORT || 3000);
  const app = createApp();
  app.listen(port, '0.0.0.0', () => {
    // eslint-disable-next-line no-console
    console.log(`Site Viewer listening on ${port}`);
  });
}

module.exports = { createApp };
