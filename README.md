# Prism Notes

Enhanced Markdown note editor, 30-template Market Gallery, Typora-style standalone window with live outline navigation, bidirectional PDF annotation linking, clean Markdown/HTML/PDF export, 6-language UI with offline vector flags, and 100% lossless Zotero & WebDAV sync for Zotero Desktop (Zotero 7 / 8 / 10+).

- **Documentation:** [lemingshen.github.io/Prism-Notes](https://lemingshen.github.io/Prism-Notes/) (built with Rspress in 6 languages: `en-US`, `en-GB`, `zh-CN`, `zh-TW`, `ja-JP`, `ko-KR`)
- **Releases:** [GitHub Releases](https://github.com/lemingshen/Prism-Notes/releases/latest)
- **Specification:** See [requirements.md](./requirements.md) for the full Software Requirements Specification and Agile sprint roadmap.

## Quick Start

### Prerequisites

- **Node.js** `>= 22.8` (tested on Node 24)
- **Zotero Desktop** 7.0+ (tested locally with Zotero 10.0.10)

### Local Setup

1. Install dependencies:

   ```bash
   npm install
   ```

2. Verify `.env` points to your Zotero executable and an **isolated local development profile & data directory outside cloud-synced folders** (e.g., `~/.zotero-dev/prism-notes/profile` and `~/.zotero-dev/prism-notes/data`). Never point `ZOTERO_PLUGIN_PROFILE_PATH` at your production Zotero profile or store a Zotero SQLite data directory inside Google Drive / iCloud / Dropbox.

3. Build and run checks:

   ```bash
   npm run build        # Build .xpi + generated typings + tsc --noEmit
   npm test             # Run Vitest unit test suite
   npm run lint:check   # Run Prettier + ESLint
   ```

4. Launch Zotero with hot-reload development server:

   ```bash
   npm start
   ```

   > **Note:** `npm start` (`zotero-plugin serve`) restarts Zotero using the profile configured in `.env`. Close your production Zotero instance first or set a dedicated `ZOTERO_PLUGIN_PROFILE_PATH` + `ZOTERO_PLUGIN_DATA_DIR`.

5. Preview or build the Rspress documentation site locally:

   ```bash
   npm --prefix docs install
   npm run docs:dev     # Live Rspress dev server
   npm run docs:build   # Production static build -> docs/doc_build/
   ```

## Project Structure

```text
addon/
├── manifest.json             # Zotero bootstrapped extension manifest (7.0 – 11.*)
├── bootstrap.js              # Bootstrapped startup/shutdown entry
├── prefs.js                  # Default plugin preferences
├── content/
│   ├── editor/               # Sandboxed <iframe> editor host (strict CSP)
│   ├── icons/                # Plugin icons
│   ├── preferences.xhtml     # Zotero Preferences pane UI
│   └── zoteroPane.css        # Main window styles
└── locale/
    ├── en-US/                # English (US) Fluent (.ftl) strings
    ├── en-GB/                # English (UK) Fluent (.ftl) strings
    ├── zh-CN/                # Simplified Chinese Fluent (.ftl) strings
    ├── zh-TW/                # Traditional Chinese Fluent (.ftl) strings
    ├── ja-JP/                # Japanese Fluent (.ftl) strings
    └── ko-KR/                # Korean Fluent (.ftl) strings
docs/                         # Standalone Rspress v2 multi-language docs site
├── components/               # Landing page showcase, flags, previews & support card
├── theme/                    # Custom Rspress theme layout
├── styles/                   # Editorial Light/Dark CSS & flag sprites
└── docs/{en,en-GB,zh-CN,zh-TW,ja-JP,ko-KR}/
src/
├── index.ts                  # Sandbox bootstrap & global registration
├── addon.ts                  # Plugin runtime state container
├── hooks.ts                  # Zotero lifecycle hooks
├── chrome/                   # Privileged Chrome Layer (Zotero APIs)
├── shared/                   # Shared pure-TS contracts & validated IPC protocol
├── editor/                   # Unprivileged sandboxed iframe bundle
└── utils/                    # zotero-plugin-toolkit, Fluent, prefs helpers
tests/unit/                   # Vitest unit & security tests
test/                         # Zotero runtime E2E smoke tests
```

## Available Scripts

| Script                      | Description                                                                    |
| :-------------------------- | :----------------------------------------------------------------------------- |
| `npm run dev` / `npm start` | Start `zotero-plugin serve` with hot reload in Zotero                          |
| `npm run build`             | Bundle plugin + iframe, generate typings, build `.xpi`, and run `tsc --noEmit` |
| `npm run typecheck`         | Run strict TypeScript check (`tsc --noEmit`)                                   |
| `npm run lint:check`        | Verify Prettier formatting and ESLint rules                                    |
| `npm run lint:fix`          | Auto-format with Prettier and fix ESLint issues                                |
| `npm test`                  | Run Vitest unit tests                                                          |
| `npm run test:watch`        | Run Vitest in watch mode                                                       |
| `npm run test:coverage`     | Run Vitest with V8 coverage                                                    |
| `npm run test:e2e`          | Run Mocha E2E smoke test inside Zotero                                         |
| `npm run docs:dev`          | Start local Rspress documentation dev server                                   |
| `npm run docs:build`        | Build production Rspress static site to `docs/doc_build/`                      |
| `npm run docs:preview`      | Preview built Rspress documentation site locally                               |
| `npm run release`           | Package and publish a release via `zotero-plugin-scaffold`                     |
