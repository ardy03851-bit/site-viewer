'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { SiteStore } = require('./store');
const { crawlSite } = require('./crawler');
const { parseTargetUrl, scopeIdFor, urlFromScopeId } = require('./urls');

const MAX_JOBS_KEPT = 40;
const PREVIEW_BASE = (process.env.PREVIEW_BASE || '/preview').replace(/\/+$/, '');
const JOB_TTL_MS = 6 * 60 * 60 * 1000;

class JobManager {
  constructor({ dataDir, limits = {}, maxConcurrent = 3, allowPrivate = false, waitMs = 0 }) {
    this.dataDir = dataDir;
    this.sitesDir = path.join(dataDir, 'sites');
    this.limits = limits;
    this.maxConcurrent = maxConcurrent;
    this.allowPrivate = allowPrivate;
    // Serverless hosts freeze the process once the response is sent, so callers
    // there ask for a bounded slice of the crawl to happen before we reply.
    this.waitMs = waitMs;
    this.jobs = new Map();
  }

  async init() {
    await fs.mkdir(this.sitesDir, { recursive: true });
  }

  get(id) {
    return this.jobs.get(id) || null;
  }

  get running() {
    let count = 0;
    for (const job of this.jobs.values()) {
      if (job.status === 'queued' || job.status === 'crawling') count += 1;
    }
    return count;
  }

  /**
   * Validates a target and starts a mirror job. Returns {job} or {error}.
   */
  async create(rawUrl) {
    const target = parseTargetUrl(rawUrl, { allowPrivate: this.allowPrivate });
    if (!target) {
      return { error: 'Enter a valid public website address, for example example.com' };
    }
    if (this.running >= this.maxConcurrent) {
      return { error: 'The server is busy loading other sites. Please try again in a moment.', busy: true };
    }

    await this.prune();

    // The id carries the target address, so a preview can be rebuilt on any
    // instance instead of only the one that started the crawl.
    const id = scopeIdFor(target.toString());
    const existing = this.jobs.get(id);
    if (existing) return { job: existing };

    const dir = path.join(this.sitesDir, id);
    const store = new SiteStore(dir);
    await store.init();

    const job = {
      id,
      startUrl: target.toString(),
      startPath: `${target.pathname || '/'}${target.search || ''}`,
      origin: target.origin,
      host: target.host,
      status: 'queued',
      createdAt: Date.now(),
      finishedAt: null,
      error: null,
      stats: { pagesDone: 0, pagesQueued: 1, assetsDone: 0, assetsQueued: 0, files: 0, bytes: 0, failed: 0, skipped: 0 },
      store,
      dir,
    };
    this.jobs.set(id, job);

    // Fire and forget on a normal server; serverless callers await a slice.
    const running = (async () => {
      job.status = 'crawling';
      try {
        const stats = await crawlSite({
          store,
          startUrl: job.startUrl,
          jobId: id,
          limits: this.limits,
          onProgress: (next) => {
            job.stats = next;
          },
        });
        job.stats = stats;
        job.status = 'ready';
      } catch (error) {
        job.status = 'error';
        job.error = 'The site could not be loaded. It may be offline or blocking automated requests.';
      } finally {
        job.finishedAt = Date.now();
        try {
          await store.flush();
        } catch {
          /* ignore */
        }
      }
    })();
    job.done = running;

    if (this.waitMs > 0) {
      await Promise.race([running, new Promise((resolve) => setTimeout(resolve, this.waitMs))]);
      // Serverless hosts freeze the process once the response is sent, so the
      // rest of the crawl never runs there. The preview fetches whatever it is
      // missing on demand, which makes the job usable as soon as the bounded
      // slice returns.
      if (job.status === 'queued' || job.status === 'crawling') job.status = 'ready';
    }

    return { job };
  }

  /**
   * Rebuilds a preview from its id when this instance never saw the job. The
   * mirrored files may be missing; the preview route fetches whatever the
   * browser asks for straight from the original site.
   */
  async recover(id) {
    const target = urlFromScopeId(id, { allowPrivate: this.allowPrivate });
    if (!target) return null;

    const dir = path.join(this.sitesDir, id);
    const store = new SiteStore(dir);
    await store.init();

    const job = {
      id,
      startUrl: target.toString(),
      startPath: `${target.pathname || '/'}${target.search || ''}`,
      origin: target.origin,
      host: target.host,
      status: 'ready',
      createdAt: Date.now(),
      finishedAt: Date.now(),
      error: null,
      stats: { pagesDone: 0, pagesQueued: 0, assetsDone: 0, assetsQueued: 0, files: 0, bytes: 0, failed: 0, skipped: 0 },
      store,
      dir,
    };
    this.jobs.set(id, job);
    return job;
  }

  publicView(job) {
    return {
      id: job.id,
      url: job.startUrl,
      host: job.host,
      status: job.status,
      error: job.error,
      preview: `${PREVIEW_BASE}/${job.id}${job.startPath || '/'}`,
      stats: job.stats,
      ready: job.status === 'ready',
    };
  }

  async prune() {
    const now = Date.now();
    const all = [...this.jobs.values()].sort((a, b) => a.createdAt - b.createdAt);
    const removable = [];
    for (const job of all) {
      const expired = job.finishedAt && now - job.finishedAt > JOB_TTL_MS;
      const overQuota = all.length - removable.length > MAX_JOBS_KEPT;
      if (expired || overQuota) {
        if (job.status === 'queued' || job.status === 'crawling') continue;
        removable.push(job);
      }
    }
    for (const job of removable) {
      this.jobs.delete(job.id);
      fs.rm(job.dir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

module.exports = { JobManager };
