'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../lib/app');
const { resolveUrls } = require('./helpers');

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

function startFixture() {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    const send = (status, type, body) => {
      res.writeHead(status, { 'content-type': type });
      res.end(body);
    };
    if (req.url.split('?')[0] === '/api/echo') {
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ method: req.method, body: Buffer.concat(chunks).toString() }));
      });
      return;
    }
    switch (req.url.split('?')[0]) {
      case '/':
        return send(
          200,
          'text/html; charset=utf-8',
          `<!doctype html><html><head><meta charset="utf-8"><title>Fixture</title>
          <link rel="stylesheet" href="/css/style.css">
          <script src="/js/app.js"></script></head>
          <body><h1>Home</h1>
          <a href="/about.html">About</a>
          <a href="/missing.html">Missing</a>
          <a href="/products/item">Product</a>
          <img src="/img/logo.png" srcset="/img/logo.png 1x, /img/logo@2x.png 2x" alt="">
          <div style="background-image:url('/img/hero.jpg')"></div>
          </body></html>`,
        );
      case '/about.html':
        return send(
          200,
          'text/html; charset=utf-8',
          '<!doctype html><html><head><title>About</title></head><body><a href="/">Home</a><img src="/img/logo.png" alt=""></body></html>',
        );
      case '/products/item':
        return send(
          200,
          'text/html; charset=utf-8',
          '<!doctype html><html><head><link rel="stylesheet" href="/css/style.css"></head><body><p>Product</p></body></html>',
        );
      case '/lazy/page.html':
        return send(
          200,
          'text/html; charset=utf-8',
          '<!doctype html><html><head><link rel="stylesheet" href="/css/style.css"></head><body><p>Lazy</p><img src="/img/logo.png"></body></html>',
        );
      case '/css/style.css':
        return send(200, 'text/css', '@import "/css/extra.css"; body{background:url(/img/bg.png)} .x{background:url("/img/bg2.png")}');
      case '/css/extra.css':
        return send(200, 'text/css', '.extra{color:red}');
      case '/js/app.js':
        return send(200, 'application/javascript', 'window.fixture = true;');
      case '/img/logo.png':
      case '/img/logo@2x.png':
      case '/img/bg.png':
      case '/img/bg2.png':
      case '/img/hero.jpg':
        return send(200, 'image/png', PNG);
      default:
        return send(404, 'text/plain', 'not found');
    }
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, port, requests, origin: `http://127.0.0.1:${port}` });
    });
  });
}

async function startApp(dataDir, allowPrivate = true) {
  const app = createApp({
    dataDir,
    allowPrivate,
    limits: { maxPages: 8, maxAssets: 40, concurrency: 3, timeBudgetMs: 8000, maxDepth: 3 },
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return { server, base: `http://127.0.0.1:${port}` };
}

async function waitForJob(base, id, timeoutMs = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const res = await fetch(`${base}/api/jobs/${id}`);
    assert.equal(res.status, 200);
    const { job } = await res.json();
    if (job.status === 'ready' || job.status === 'error') return job;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error('job timed out');
}

test('mirrors a website end to end', async (t) => {
  const fixture = await startFixture();
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sitegrab-test-'));
  const app = await startApp(dataDir);

  t.after(async () => {
    await new Promise((resolve) => app.server.close(resolve));
    await new Promise((resolve) => fixture.server.close(resolve));
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  const health = await fetch(`${app.base}/api/health`).then((r) => r.json());
  assert.equal(health.ok, true);

  const created = await fetch(`${app.base}/api/jobs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: fixture.origin }),
  });
  assert.equal(created.status, 201);
  const { job: createdJob } = await created.json();
  assert.ok(['queued', 'crawling'].includes(createdJob.status));

  const job = await waitForJob(app.base, createdJob.id);
  assert.equal(job.status, 'ready');
  assert.ok(job.stats.pagesDone >= 3, `expected several pages, got ${job.stats.pagesDone}`);
  assert.ok(job.stats.files >= 8, `expected several files, got ${job.stats.files}`);
  assert.ok(job.stats.failed >= 1, 'missing page should be counted as a failure');

  const preview = await fetch(`${app.base}/preview/${job.id}/`);
  assert.equal(preview.status, 200);
  const html = resolveUrls(await preview.text(), `/preview/${job.id}/`);
  assert.match(html, /<h1>Home<\/h1>/);
  assert.match(html, new RegExp(`/preview/${job.id}/about\\.html`));
  assert.match(html, new RegExp(`/preview/${job.id}/css/style\\.css`));
  assert.match(html, new RegExp(`/preview/${job.id}/img/logo@2x\\.png`));
  // The runtime shim names the origin it translates requests for; everything
  // the document itself asks for has to stay inside the mirror.
  const withoutShim = html.replace(/<script>[\s\S]*?MARKER[\s\S]*?<\/script>/, '');
  assert.ok(!withoutShim.includes(fixture.origin), 'mirrored HTML must not point at the original origin');

  const cssRes = await fetch(`${app.base}/preview/${job.id}/css/style.css`);
  assert.equal(cssRes.status, 200);
  assert.match(cssRes.headers.get('content-type'), /text\/css/);
  const css = resolveUrls(await cssRes.text(), `/preview/${job.id}/css/style.css`);
  assert.match(css, new RegExp(`/preview/${job.id}/img/bg\\.png`));
  assert.match(css, new RegExp(`/preview/${job.id}/css/extra\\.css`));

  const imgRes = await fetch(`${app.base}/preview/${job.id}/img/logo.png`);
  assert.equal(imgRes.status, 200);
  assert.match(imgRes.headers.get('content-type'), /image\/png/);
  const img = Buffer.from(await imgRes.arrayBuffer());
  assert.equal(img.length, PNG.length);

  // Not linked from any crawled page: the lazy proxy should mirror it on demand.
  const lazy = await fetch(`${app.base}/preview/${job.id}/lazy/page.html`);
  assert.equal(lazy.status, 200);
  const lazyHtml = resolveUrls(await lazy.text(), `/preview/${job.id}/lazy/page.html`);
  assert.match(lazyHtml, /<p>Lazy<\/p>/);
  assert.match(lazyHtml, new RegExp(`/preview/${job.id}/css/style\\.css`));

  // Deep pages reached only through navigation still resolve.
  const deep = await fetch(`${app.base}/preview/${job.id}/products/item`);
  assert.equal(deep.status, 200);

  const missing = await fetch(`${app.base}/preview/${job.id}/nope.html`);
  assert.equal(missing.status, 404);

  const traversal = await fetch(`${app.base}/preview/${job.id}/../../../../etc/passwd`);
  assert.ok(traversal.status >= 400, 'path traversal must not serve files');

  const sourceLeak = await fetch(`${app.base}/data/sites/${job.id}/manifest.json`);
  assert.equal(sourceLeak.status, 404);

  const download = await fetch(`${app.base}/preview/${job.id}/img/logo.png`);
  assert.equal(download.headers.get('content-disposition'), 'inline');
});

test('rejects bad input without starting a job', async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sitegrab-test-'));
  const app = await startApp(dataDir, false);
  t.after(async () => {
    await new Promise((resolve) => app.server.close(resolve));
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  const empty = await fetch(`${app.base}/api/jobs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: '' }),
  });
  assert.equal(empty.status, 400);

  const bad = await fetch(`${app.base}/api/jobs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: 'javascript:alert(1)' }),
  });
  assert.equal(bad.status, 400);

  const blocked = await fetch(`${app.base}/api/jobs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: 'http://169.254.169.254/latest/meta-data' }),
  });
  assert.equal(blocked.status, 400);

  const unknown = await fetch(`${app.base}/api/jobs/deadbeef`);
  assert.equal(unknown.status, 404);

  const preview = await fetch(`${app.base}/preview/deadbeef/`);
  assert.equal(preview.status, 404);
});

test('serves the app shell with the expected meta tags', async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sitegrab-test-'));
  const app = await startApp(dataDir);
  t.after(async () => {
    await new Promise((resolve) => app.server.close(resolve));
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  const res = await fetch(`${app.base}/`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /viewport-fit=cover/);
  assert.match(html, /Site Viewer/);
  assert.match(html, /sandbox="allow-scripts allow-same-origin/);
  assert.ok(!/download/i.test(html) || !/download source/i.test(html));
});

test('preview opens the page that was requested', async (t) => {
  const fixture = await startFixture();
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sitegrab-test-'));
  const app = await startApp(dataDir);
  t.after(async () => {
    await new Promise((resolve) => app.server.close(resolve));
    await new Promise((resolve) => fixture.server.close(resolve));
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  const res = await fetch(`${app.base}/api/jobs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: `${fixture.origin}/about.html` }),
  });
  const { job } = await res.json();
  assert.equal(job.preview, `/preview/${job.id}/about.html`);

  const ready = await waitForJob(app.base, job.id);
  assert.equal(ready.status, 'ready');
  const page = await fetch(`${app.base}${job.preview}`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<title>About<\/title>/);
});

test('serves a preview on an instance that never crawled it', async (t) => {
  const fixture = await startFixture();
  const crawled = await fs.mkdtemp(path.join(os.tmpdir(), 'sitegrab-crawled-'));
  const fresh = await fs.mkdtemp(path.join(os.tmpdir(), 'sitegrab-fresh-'));
  const first = await startApp(crawled);
  const second = await startApp(fresh);

  t.after(async () => {
    await new Promise((resolve) => first.server.close(resolve));
    await new Promise((resolve) => second.server.close(resolve));
    await new Promise((resolve) => fixture.server.close(resolve));
    await fs.rm(crawled, { recursive: true, force: true });
    await fs.rm(fresh, { recursive: true, force: true });
  });

  const created = await fetch(`${first.base}/api/jobs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: fixture.origin }),
  }).then((r) => r.json());
  const job = await waitForJob(first.base, created.job.id);
  assert.equal(job.status, 'ready');

  // The second instance has an empty data directory and never ran a crawl, so
  // everything it returns comes from its own on-demand mirroring.
  const status = await fetch(`${second.base}/api/jobs/${job.id}`);
  assert.equal(status.status, 200);

  const page = await fetch(`${second.base}/preview/${job.id}/`);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /Home/);

  const pageAtPath = await fetch(`${second.base}/preview/${job.id}/about.html`);
  assert.equal(pageAtPath.status, 200);
  assert.match(await pageAtPath.text(), /About/);

  const css = await fetch(`${second.base}/preview/${job.id}/css/style.css`);
  assert.equal(css.status, 200);
  assert.match(await css.text(), /background/);
});

test('proxies the API calls a mirrored app makes', async (t) => {
  const fixture = await startFixture();
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sitegrab-post-'));
  const app = await startApp(dataDir);

  t.after(async () => {
    await new Promise((resolve) => app.server.close(resolve));
    await new Promise((resolve) => fixture.server.close(resolve));
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  const created = await fetch(`${app.base}/api/jobs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: fixture.origin }),
  }).then((r) => r.json());
  const job = await waitForJob(app.base, created.job.id);

  const res = await fetch(`${app.base}/preview/${job.id}/api/echo`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ q: 'ada' }),
  });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.method, 'POST');
  assert.match(data.body, /ada/);
});

test('mirrored pages carry the runtime request shim', async (t) => {
  const fixture = await startFixture();
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sitegrab-shim-'));
  const app = await startApp(dataDir);

  t.after(async () => {
    await new Promise((resolve) => app.server.close(resolve));
    await new Promise((resolve) => fixture.server.close(resolve));
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  const created = await fetch(`${app.base}/api/jobs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: fixture.origin }),
  }).then((r) => r.json());
  const job = await waitForJob(app.base, created.job.id);

  const html = await fetch(`${app.base}/preview/${job.id}/`).then((r) => r.text());
  assert.match(html, /MARKER = \"\/preview\/[^\"]+\"/);
  assert.match(html, /window\.fetch = function/);
  assert.match(html, /XMLHttpRequest/);
});
