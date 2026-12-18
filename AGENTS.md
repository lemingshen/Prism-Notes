---
description: Prism Notes Zotero plugin architecture, UX invariants, CodeMirror 6 guardrails, and verification workflow.
---

# Prism Notes — Project Rules

## Development Environment & Verification

- This repository resides inside Google Drive. Keep `.env` pointing `ZOTERO_PLUGIN_PROFILE_PATH` and `ZOTERO_PLUGIN_DATA_DIR` to a local non-cloud directory (e.g. `~/.zotero-dev/prism-notes/{profile,data}`) so Zotero never opens SQLite inside cloud storage.
- Keep both `npm run dev` and `npm start` working; preserve the Notebook plugin icon (`addon/content/icons/`).
- Before completing any implementation milestone, run and pass:
  `npm run lint:fix && npm run lint:check && npm run build && npm test`
  (Prettier, ESLint 10 including `no-useless-assignment`, all three strict tsconfigs: `tsconfig.json`, `tsconfig.editor.json`, `tsconfig.tests.json`, `.xpi` build, and Vitest).

## Editor UX & Visual Invariants

- **Live Render Mode is the default** (`live`), with `split` and `source` available via the toolbar switcher and `Cmd/Ctrl + /`.
- **Never unfold raw Markdown on single-click or text selection:** Clicking or dragging across rendered prose, headings, tables, code blocks, math, diagrams, or HTML blocks must keep them rendered and freely selectable for copy/paste. Unfold raw source only on explicit hover `Edit`, `F2`/`Cmd+Shift+E`, double-clicking inline math, or active typing.
- **Bare heading hashes stay visible while typing:** Keep `#`, `##`, `### ` visible as plain typed text until non-whitespace heading text follows a space.
- **Zotero Light & Dark Theme Parity:** Match Zotero's surface tokens (`--color-background`, `--color-toolbar`, `--color-border50`). Keep responsive layout custom properties (`--prism-canvas-pad-*`) declared on `:root` alone (never duplicated in `html[data-theme="light"]`) so narrow-sidebar `@media (max-width: 520px)` overrides work in both themes.
- **Unified Selection Color:** Maintain a single consistent selection highlight (`var(--prism-selection)` via `Prec.highest` theme override) and use semi-transparent backgrounds on blockquotes and inline code so selections shine through uniformly.

## CodeMirror 6 & Rendering Guardrails

- **Prevent heightMap / cursor skew:** Never put vertical `margin` on block widget outer wrappers (`.prism-live-block-wrap`, `.prism-live-image`); use internal `padding` and call `view.requestMeasure()` on media/image `load`/`error`, font loads, and `<details>` `toggle`. Trim trailing newlines inside block widget HTML (e.g., `table_close`) and set `white-space: normal` on block wrappers (`white-space: pre` only on `.prism-code-block pre`).
- **Custom block keymaps:** Always pass `addKeymap: false` to `markdown({ base: markdownLanguage, addKeymap: false })` so `@codemirror/lang-markdown`'s `Prec.high` defaults do not shadow `prismBlockKeymap`.
- **First-frame parse completeness & jsdom safety:** Ensure syntax tree parsing up to 64 KB via `ensureSyntaxTree` in `livePreview.ts` so headings/blocks do not flash unstyled under load; wrap `view.lineBlockAtHeight` / `view.lineBlockAt` in `try/catch` for jsdom test environments.
- **Passive edit anchor:** In `activeEditBlockField`, check `tr.changes.iterChangedRanges` against the caret before creating a passive typing anchor so programmatic/remote edits do not unfold unrelated blocks like `[TOC]`.

## Security, Storage & Offline Constraints

- **Sandboxed iframe isolation:** All editor UI lives in `src/editor/` inside `<iframe type="content">`. Never reference `Zotero`, `Services`, or `Components` inside `src/editor/` (enforced by `tsconfig.editor.json`).
- **DOMPurify & mXSS discipline:** Pass all rendered Markdown HTML and SVGs through `src/editor/markdown/sanitizer.ts`; never assign untrusted strings to `innerHTML`. Do not store raw diagram/math source in `data-*` attributes (DOMPurify strips attribute values containing `-->` or `<`); keep them in child elements or base64 `data-raw`.
- **HTML embeds & inline styles:** Allow `<iframe>` only for `https://` / `http://` (auto-upgrading protocol-relative `//...`), always strip `srcdoc` and `on*`, and enforce strict `sandbox` + `loading="lazy"`. Inline `style` must pass through `sanitizeInlineStyle()` whitelist only.
- **Synchronous lossless storage:** Use pure synchronous SHA-256 (`src/editor/markdown/crypto.ts`, since `crypto.subtle` may be absent in Gecko `resource://` contexts) and deterministic `fflate.gzipSync(..., { level: 6, mtime: 0 })` with canonical DOM hashing (`computeCanonicalBodyHash`) to avoid false-positive conflicts.
- **100% offline assets:** Bundle all fonts, KaTeX, highlight grammars, and diagram engines locally inside the `.xpi`.
