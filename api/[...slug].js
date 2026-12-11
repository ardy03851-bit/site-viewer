'use strict';

// Vercel entry point. Serverless instances get a read-only project directory, so
// mirrored files live in the writable temp directory, and each request returns
// after a bounded slice of crawling; anything not mirrored yet is fetched on
// demand when the browser asks for it.

process.env.SITE_DATA_DIR = process.env.SITE_DATA_DIR || '/tmp/sitegrab';
process.env.CRAWL_WAIT_MS = process.env.CRAWL_WAIT_MS || '9000';
process.env.CRAWL_MAX_PAGES = process.env.CRAWL_MAX_PAGES || '4';
process.env.CRAWL_MAX_ASSETS = process.env.CRAWL_MAX_ASSETS || '90';
process.env.CRAWL_CONCURRENCY = process.env.CRAWL_CONCURRENCY || '8';
// Everything the app serves at runtime lives under /api so it reaches this
// function without any rewrite rules.
process.env.PREVIEW_BASE = process.env.PREVIEW_BASE || '/api/preview';

const { createApp } = require('../server');

module.exports = createApp();
