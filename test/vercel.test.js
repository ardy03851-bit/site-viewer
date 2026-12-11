'use strict';

const test = require('node:test');
const assert = require('node:assert');

process.env.SITE_DATA_DIR = '/tmp/sitegrab-test';
process.env.PREVIEW_BASE = '/api/preview';

const { restorePath } = require('../api/index.js');

test('restores the path the rewrite moved into svPath', () => {
  const req = { url: '/api/index?svPath=preview/abc/wiki/Ada_Lovelace&x=1' };
  restorePath(req);
  assert.equal(req.url, '/api/preview/abc/wiki/Ada_Lovelace?x=1');
});

test('decodes a remainder that arrived wholly encoded', () => {
  const req = { url: '/api/index?svPath=preview%2Fabc%2Fwiki%2FAda_Lovelace' };
  restorePath(req);
  assert.equal(req.url, '/api/preview/abc/wiki/Ada_Lovelace');
});

test('keeps encoded characters inside a segment', () => {
  const req = { url: '/api/index?svPath=preview/abc/w/load.php%3Flang%3Den' };
  restorePath(req);
  assert.equal(req.url, '/api/preview/abc/w/load.php%3Flang%3Den');
});

test('keeps a nested query string intact', () => {
  const req = { url: '/api/index?svPath=preview/abc/w/load.php&lang=en&modules=a%7Cb' };
  restorePath(req);
  assert.equal(req.url, '/api/preview/abc/w/load.php?lang=en&modules=a%7Cb');
});

test('leaves a direct api hit untouched', () => {
  const req = { url: '/api/health' };
  restorePath(req);
  assert.equal(req.url, '/api/health');
});

test('leaves a non-api hit untouched', () => {
  const req = { url: '/styles.css' };
  restorePath(req);
  assert.equal(req.url, '/styles.css');
});
