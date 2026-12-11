'use strict';

// Vercel entry point. Vercel treats a root `server.js` that exports a request
// handler as the project's server, so every request reaches Express with its
// original URL: the page, the static assets and the mirrored previews all work
// through the same routes as a normal deployment.
//
// Serverless instances get a read-only project directory, so mirrored files
// live in the writable temp directory, and each request returns after a bounded
// slice of crawling, with anything not mirrored yet fetched on demand when the
// browser asks for it.

process.env.SITE_DATA_DIR = process.env.SITE_DATA_DIR || '/tmp/sitegrab';
process.env.CRAWL_WAIT_MS = process.env.CRAWL_WAIT_MS || '1200';
process.env.CRAWL_MAX_PAGES = process.env.CRAWL_MAX_PAGES || '4';
process.env.CRAWL_MAX_ASSETS = process.env.CRAWL_MAX_ASSETS || '90';
process.env.CRAWL_CONCURRENCY = process.env.CRAWL_CONCURRENCY || '8';

// Vercel only accepts a root entry as the project's server when that entry
// imports express itself, so the dependency stays visible here even though
// lib/app.js is what assembles the routes.
require('express');

const { createApp } = require('./lib/app');

module.exports = createApp();
