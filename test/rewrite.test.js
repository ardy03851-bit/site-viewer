'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const raw = require('../lib/rewrite');
const { discoverCssAssets } = raw;
const { resolveUrls } = require('./helpers');

// Mirrored documents use paths relative to their own location; assertions below
// check the absolute preview path the browser would request.
const docPath = (url) => `/preview/job1${new URL(url).pathname}`;
function rewriteHtml(html, ctx) {
  const result = raw.rewriteHtml(html, ctx);
  return { ...result, html: resolveUrls(result.html, docPath(ctx.docUrl)) };
}
function rewriteCss(css, ctx) {
  return resolveUrls(raw.rewriteCss(css, ctx), docPath(ctx.cssUrl));
}
function rewriteSrcset(value, ctx) {
  const out = raw.rewriteSrcset(value, ctx);
  return resolveUrls(`srcset="${out}"`, docPath(ctx.baseUrl)).slice(8, -1);
}

const context = {
  docUrl: 'https://example.com/index.html',
  jobId: 'job1',
  mainOrigin: 'https://example.com',
};

test('rewriteHtml rewrites navigation links and records pages', () => {
  const { html, pages } = rewriteHtml('<a href="/about">About</a><a href="#x">Top</a>', context);
  assert.match(html, /href="\/preview\/job1\/about"/);
  assert.match(html, /href="#x"/);
  assert.deepEqual(pages, ['https://example.com/about']);
});

test('rewriteHtml namespaces external links', () => {
  const { html } = rewriteHtml('<a href="https://other.example/page">Out</a>', context);
  assert.match(html, /href="\/preview\/job1\/__ext\/other\.example\/page"/);
});

test('rewriteHtml rewrites stylesheets, scripts, images and srcset', () => {
  const source = [
    '<link rel="stylesheet" href="/css/site.css">',
    '<script src="/js/app.js"></script>',
    '<img src="/img/a.png" srcset="/img/a.png 1x, /img/a@2x.png 2x" alt="">',
  ].join('');
  const { html, assets } = rewriteHtml(source, context);
  assert.match(html, /href="\/preview\/job1\/css\/site\.css"/);
  assert.match(html, /src="\/preview\/job1\/js\/app\.js"/);
  assert.match(html, /srcset="\/preview\/job1\/img\/a\.png 1x, \/preview\/job1\/img\/a@2x\.png 2x"/);
  assert.ok(assets.includes('https://example.com/img/a@2x.png'));
});

test('rewriteHtml rewrites inline styles and style blocks', () => {
  const source =
    '<div style="background-image:url(/img/hero.jpg)"></div>' +
    '<style>.a{background:url("../img/bg.png")} .b{background:url(data:image/gif;base64,AA)}</style>';
  const { html } = rewriteHtml(source, context);
  assert.match(html, /\/preview\/job1\/img\/hero\.jpg/);
  assert.match(html, /\/preview\/job1\/img\/bg\.png/);
  assert.match(html, /data:image\/gif;base64,AA/);
});

test('rewriteHtml honours a base tag then removes it', () => {
  const source = '<base href="https://example.com/sub/"><img src="pic.png">';
  const { html, assets } = rewriteHtml(source, context);
  assert.ok(!/<base/i.test(html));
  assert.match(html, /src="\/preview\/job1\/sub\/pic\.png"/);
  assert.ok(assets.includes('https://example.com/sub/pic.png'));
});

test('rewriteHtml strips integrity, crossorigin and CSP meta', () => {
  const source =
    '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'">' +
    '<script src="/a.js" integrity="sha384-abc" crossorigin="anonymous"></script>';
  const { html } = rewriteHtml(source, context);
  assert.ok(!/integrity/i.test(html));
  assert.ok(!/crossorigin/i.test(html));
  assert.ok(!/content-security-policy/i.test(html));
});

test('rewriteHtml treats iframes as pages, not assets', () => {
  const { pages, assets } = rewriteHtml('<iframe src="https://player.example/embed/1"></iframe>', context);
  assert.ok(pages.includes('https://player.example/embed/1'));
  assert.ok(!assets.includes('https://player.example/embed/1'));
});

test('rewriteHtml rewrites meta refresh targets', () => {
  const { html } = rewriteHtml('<meta http-equiv="refresh" content="0; url=/next">', context);
  assert.match(html, /\/preview\/job1\/next/);
});

test('rewriteHtml drops preconnect hints', () => {
  const { html } = rewriteHtml('<link rel="preconnect" href="https://fonts.example">', context);
  assert.ok(!/preconnect/i.test(html));
});

test('rewriteHtml keeps document structure intact', () => {
  const source = '<!doctype html><html><head><title>T</title></head><body><p class="x">Hi</p></body></html>';
  const { html } = rewriteHtml(source, context);
  assert.match(html, /^<!DOCTYPE html>/i);
  assert.match(html, /<title>T<\/title>/);
  assert.match(html, /<p class="x">Hi<\/p>/);
});

test('rewriteCss resolves relative and absolute urls', () => {
  const css = 'a{background:url(../img/x.png)} b{background:url(/i/y.png)} c{background:url(data:image/png;base64,AA)}';
  const out = rewriteCss(css, {
    cssUrl: 'https://example.com/css/main.css',
    jobId: 'job1',
    currentOrigin: 'https://example.com',
    mainOrigin: 'https://example.com',
  });
  assert.match(out, /url\(\/preview\/job1\/img\/x\.png\)/);
  assert.match(out, /url\(\/preview\/job1\/i\/y\.png\)/);
  assert.match(out, /data:image\/png;base64,AA/);
});

test('rewriteCss namespaces third-party urls and imports', () => {
  const css = '@import "https://cdn.example/base.css"; a{background:url(https://cdn.example/i/x.png)}';
  const out = rewriteCss(css, {
    cssUrl: 'https://example.com/css/main.css',
    jobId: 'job1',
    currentOrigin: 'https://example.com',
    mainOrigin: 'https://example.com',
  });
  assert.match(out, /@import "\/preview\/job1\/__ext\/cdn\.example\/base\.css"/);
  assert.match(out, /url\(\/preview\/job1\/__ext\/cdn\.example\/i\/x\.png\)/);
});

test('rewriteSrcset handles empty and multi candidates', () => {
  const out = rewriteSrcset('/a.png 1x, , /b.png 2x', {
    baseUrl: 'https://example.com/',
    jobId: 'job1',
    currentOrigin: 'https://example.com',
    mainOrigin: 'https://example.com',
  });
  assert.equal(out, '/preview/job1/a.png 1x, /preview/job1/b.png 2x');
});

test('discoverCssAssets finds url() and @import targets', () => {
  const found = discoverCssAssets('@import "a.css"; b{background:url(/i/b.png)} c{background:url(#grad)}', 'https://example.com/css/main.css');
  assert.ok(found.includes('https://example.com/css/a.css'));
  assert.ok(found.includes('https://example.com/i/b.png'));
  assert.equal(found.length, 2);
});

test('rewriteHtml writes paths relative to where the page is served', () => {
  // A redirected page is stored under the URL that was requested, so relative
  // links must be measured from there, not from the final remote address.
  const { html } = raw.rewriteHtml('<a href="/deep/page">Deep</a>', {
    docUrl: 'https://example.com/final/',
    hrefBase: 'https://example.com/orig',
    jobId: 'job1',
    mainOrigin: 'https://example.com',
  });
  assert.match(html, /href="deep\/page"/);
});
