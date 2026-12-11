'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseTargetUrl,
  cacheKey,
  localizeUrl,
  resolvePreviewRequest,
  sameSite,
  isPrivateHostname,
} = require('../lib/urls');

test('parseTargetUrl adds https to bare hosts', () => {
  const url = parseTargetUrl('example.com/path?x=1');
  assert.equal(url.toString(), 'https://example.com/path?x=1');
});

test('parseTargetUrl keeps explicit http and https', () => {
  assert.equal(parseTargetUrl('http://example.com').protocol, 'http:');
  assert.equal(parseTargetUrl('https://example.com').protocol, 'https:');
});

test('parseTargetUrl rejects unsupported schemes and junk', () => {
  for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'not a url', '', '   ', 'mailto:a@b.com']) {
    assert.equal(parseTargetUrl(bad), null, `expected null for ${bad}`);
  }
});

test('parseTargetUrl blocks private and loopback hosts', () => {
  for (const bad of ['localhost', '127.0.0.1', '192.168.1.4', '10.0.0.1', '172.20.1.1', '169.254.169.254', 'router.local']) {
    assert.equal(parseTargetUrl(bad), null, `expected block for ${bad}`);
  }
});

test('parseTargetUrl can allow private hosts for tests', () => {
  assert.ok(parseTargetUrl('127.0.0.1:8080', { allowPrivate: true }));
});

test('parseTargetUrl strips fragments', () => {
  assert.equal(parseTargetUrl('https://example.com/a#frag').hash, '');
});

test('isPrivateHostname handles ipv6 loopback and public names', () => {
  assert.equal(isPrivateHostname('::1'), true);
  assert.equal(isPrivateHostname('[::1]'), true);
  assert.equal(isPrivateHostname('example.com'), false);
});

test('cacheKey normalises host casing and drops fragments', () => {
  assert.equal(cacheKey('https://Example.COM/a?b=1#x'), 'https://example.com/a?b=1');
});

test('localizeUrl maps same-origin resources under the job prefix', () => {
  const out = localizeUrl('/css/a.css', {
    baseUrl: 'https://example.com/dir/page.html',
    jobId: 'job1',
    currentOrigin: 'https://example.com',
    mainOrigin: 'https://example.com',
  });
  assert.equal(out, '/preview/job1/css/a.css');
});

test('localizeUrl keeps relative URLs inside the mirrored tree', () => {
  const out = localizeUrl('../img/x.png', {
    baseUrl: 'https://example.com/dir/sub/page.html',
    jobId: 'job1',
    currentOrigin: 'https://example.com',
    mainOrigin: 'https://example.com',
  });
  assert.equal(out, '/preview/job1/dir/img/x.png');
});

test('localizeUrl namespaces third-party hosts', () => {
  const out = localizeUrl('https://cdn.example.net/lib.js?v=2', {
    baseUrl: 'https://example.com/',
    jobId: 'job1',
    currentOrigin: 'https://example.com',
    mainOrigin: 'https://example.com',
  });
  assert.equal(out, '/preview/job1/__ext/cdn.example.net/lib.js?v=2');
});

test('localizeUrl leaves data, blob, mailto and fragments alone', () => {
  for (const raw of ['data:image/png;base64,AAA', 'blob:https://x/y', 'mailto:a@b.com', '#top', 'javascript:void(0)']) {
    assert.equal(
      localizeUrl(raw, { baseUrl: 'https://example.com/', jobId: 'j', currentOrigin: 'https://example.com', mainOrigin: 'https://example.com' }),
      raw,
    );
  }
});

test('resolvePreviewRequest round-trips same-origin paths', () => {
  const resolved = resolvePreviewRequest('css/a.css', 'https://example.com');
  assert.equal(resolved.url, 'https://example.com/css/a.css');
  assert.equal(resolved.origin, 'https://example.com');
});

test('resolvePreviewRequest round-trips third-party paths', () => {
  const resolved = resolvePreviewRequest('__ext/cdn.example.net/lib.js?v=2', 'https://example.com');
  assert.equal(resolved.url, 'https://cdn.example.net/lib.js?v=2');
});

test('resolvePreviewRequest rejects private third-party hosts', () => {
  assert.equal(resolvePreviewRequest('__ext/127.0.0.1/a.js', 'https://example.com'), null);
  assert.equal(resolvePreviewRequest('__ext/localhost/a.js', 'https://example.com'), null);
});

test('resolvePreviewRequest rejects malformed ext paths', () => {
  assert.equal(resolvePreviewRequest('__ext/', 'https://example.com'), null);
  assert.equal(resolvePreviewRequest('__ext/no-slash', 'https://example.com'), null);
});

test('sameSite treats www as the same site', () => {
  assert.equal(sameSite('https://www.example.com/a', 'https://example.com/b'), true);
  assert.equal(sameSite('https://example.com/a', 'https://other.com/b'), false);
  assert.equal(sameSite('http://example.com/a', 'https://example.com/b'), false);
});
