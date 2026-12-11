'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { cacheKey } = require('./urls');

/**
 * Disk-backed mirror for a single job. Files are stored by content key so no
 * user-supplied path ever reaches the filesystem.
 */
class SiteStore {
  constructor(dir) {
    this.dir = dir;
    this.filesDir = path.join(dir, 'files');
    this.manifestPath = path.join(dir, 'manifest.json');
    this.index = new Map();
    this.pendingWrites = new Map();
    this.saveTimer = null;
    this.savePromise = null;
  }

  static key(url) {
    return crypto.createHash('sha1').update(cacheKey(url)).digest('hex');
  }

  async init() {
    await fs.mkdir(this.filesDir, { recursive: true });
    try {
      const raw = await fs.readFile(this.manifestPath, 'utf8');
      const parsed = JSON.parse(raw);
      for (const entry of parsed.entries || []) {
        if (entry && entry.key) this.index.set(entry.key, entry);
      }
    } catch {
      /* fresh job */
    }
  }

  get(url) {
    return this.index.get(SiteStore.key(url)) || null;
  }

  has(url) {
    return this.index.has(SiteStore.key(url));
  }

  async read(entry) {
    if (!entry) return null;
    try {
      return await fs.readFile(path.join(this.filesDir, entry.key));
    } catch {
      return null;
    }
  }

  async put(url, buffer, contentType) {
    const key = SiteStore.key(url);
    const existing = this.index.get(key);
    if (existing) return existing;

    // Collapse duplicate concurrent downloads of the same resource.
    if (this.pendingWrites.has(key)) return this.pendingWrites.get(key);

    const write = (async () => {
      const file = path.join(this.filesDir, key);
      const tmp = `${file}.tmp`;
      await fs.writeFile(tmp, buffer);
      await fs.rename(tmp, file);
      const entry = {
        url: cacheKey(url),
        key,
        type: contentType || 'application/octet-stream',
        size: buffer.length,
      };
      this.index.set(key, entry);
      this.scheduleSave();
      return entry;
    })();

    this.pendingWrites.set(key, write);
    try {
      return await write;
    } finally {
      this.pendingWrites.delete(key);
    }
  }

  get size() {
    return this.index.size;
  }

  get bytes() {
    let total = 0;
    for (const entry of this.index.values()) total += entry.size || 0;
    return total;
  }

  scheduleSave() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flush().catch(() => {});
    }, 1200);
    if (this.saveTimer.unref) this.saveTimer.unref();
  }

  async flush() {
    const entries = [...this.index.values()];
    const payload = JSON.stringify({ version: 1, entries });
    const tmp = `${this.manifestPath}.tmp`;
    try {
      await fs.writeFile(tmp, payload);
      await fs.rename(tmp, this.manifestPath);
    } catch {
      /* disk full or removed job; serving continues from memory */
    }
  }
}

module.exports = { SiteStore };
