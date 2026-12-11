# Site Viewer

A minimal, iPad-first website that turns any address into a working copy of that site and opens it in a full-screen preview.

It is a website first: open the link, type an address, and the site appears. There is nothing to install, nothing to run locally and nothing to download — the whole experience happens in the page. The app keeps the mirrored copy on its own server so the preview behaves like the original site instead of a saved file.

## What it does

- Fetches the page you asked for plus the same-site pages it links to (breadth-first, depth and count limited).
- Mirrors everything those pages need: CSS (including nested `@import` and `url()` references), JS, images, `srcset` sets, fonts, video/audio, icons, iframes.
- Preserves the site's directory layout, so relative links and asset paths keep working exactly as the original intended.
- Rewrites absolute and root-relative URLs, inline styles, `<style>` blocks, meta refresh targets and third-party assets (namespaced under `/__ext/<host>/`).
- Falls back to a live on-demand proxy for anything the crawl missed — including pages reached only by navigating or by JavaScript — so the copy keeps working as you browse.
- Serves unlimited-range media so video and audio scrub correctly.
- Keeps the mirror private: no file browser, no source editor, no download endpoint, no directory listings. The preview is served inline only.

## Using it

Open the hosted site, type an address (or tap one of the examples) and wait for the status line to say the copy is ready. Use **Full screen** to hand the whole screen to the site and **Exit** to come back. No account, no install, no download.

## Running it yourself

Deploying is optional; the hosted site is the product. To run the same thing locally:

```bash
npm install
npm start          # http://localhost:3000
```

Tests:

```bash
npm test           # 38 unit + integration tests
```

Deploying to Vercel works as is: `server.js` exports the Express app, which Vercel runs for every request. Previews there are rebuilt from their own URLs, so any instance can serve a site the browser asks for even if it never ran the crawl, and mirrored files live in the writable temp directory.

## How it works

| File | Role |
| --- | --- |
| `lib/app.js` | Express app: job API, preview server, on-demand mirroring, media ranges |
| `server.js` | Vercel entry point: exports the app for serverless hosting |
| `lib/crawler.js` | Breadth-first crawler with a concurrency pool and hard budgets |
| `lib/rewrite.js` | HTML/CSS URL rewriting and resource discovery |
| `lib/urls.js` | URL normalisation, local path mapping and SSRF guards |
| `lib/store.js` | Content-addressed, disk-backed mirror per job |
| `lib/jobs.js` | Job lifecycle, progress stats and pruning |
| `public/` | The app shell: one input, one button, one preview |

Mirrored files are content-addressed (SHA-1 of the normalised URL), so a request can never be turned into a filesystem path by a visitor. Data lives in `data/sites/<job>/` and is pruned automatically.

Every URL written into a mirrored document is relative to that document, so the whole app keeps working when it is served from a sub-path such as a hosting proxy, not just from a domain root.

## Limits worth knowing

- Pages behind a login or paywall are mirrored only as far as the site allows anonymous access.
- Sites that build themselves entirely in JavaScript are mirrored shell-first; their runtime requests resolve through the on-demand proxy.
- Cross-origin iframes and embeds are mirrored, but services that require their own cookies or anti-bot checks may not render.
- Job creation is rate limited and private/internal network addresses are rejected.

## Design

One row of chrome: brand, address field, Load. A single status line reports progress and file counts, and holds Reload and Full screen. Everything else is the site itself. The layout uses `100dvh`, safe-area insets, 44px tap targets and 16px inputs so it behaves properly on iPad in either orientation, and full screen falls back to a CSS immersive mode where the Fullscreen API is unavailable (iPadOS Safari).
