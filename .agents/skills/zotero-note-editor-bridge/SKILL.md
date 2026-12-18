---
name: zotero-note-editor-bridge
description: >-
  Technical runbook for Zotero 7/8/10 <note-editor> interception, Gecko
  <iframe type="content"> postMessage IPC, silencing Zotero's hidden native
  EditorInstance, bidirectional Prism/Native sync, and synchronous teardown
  persistence. Activate when modifying src/chrome/EmbeddedNoteHost.ts,
  src/editor/main.ts, src/shared/ipc.ts, src/hooks.ts, standalone note windows,
  multi-window sync, or debugging Zotero runtime behavior.
---

# Zotero 7/8/10 Note Editor & Gecko Iframe Bridge Runbook

## 1. Universal `<note-editor>` Interception

Hook `win.customElements.get("note-editor").prototype` rather than a single pane element (`#zotero-item-pane` misses PDF Reader Context Pane "Item Notes", standalone tabs, and pop-out windows):

- Intercept prototype `item` setter, `mode` setter (Zotero defaults `mode` to `'view'` and may toggle `'edit'` after assigning `item`), `destroy`, and `focus`.
- Register a `Services.ww` `domwindowopened` observer for `windowtype === "zotero:note"` to attach to pop-out note windows, and unregister cleanly in `onShutdown()`.
- Preserve original prototype descriptors and restore every patched property on `detach()` so hot plugin enable/disable leaks zero listeners or DOM nodes.

## 2. Gecko `<iframe type="content">` `postMessage` Asymmetry

XUL `<iframe type="content">` isolates the content docShell from privileged Chrome:

- **Chrome → Content (`iframe.contentWindow.postMessage(msg, "*")`):**
  - Inside the content iframe, **`event.source` is `null`** (content cannot hold a Chrome WindowProxy) and `window.parent === window`.
  - **NEVER** filter incoming host messages with `event.source !== window && event.source !== window.parent` — that silently drops 100% of host messages (`NOTE_LOAD`, `NOTE_SAVE_ACK`, `NOTE_FLUSH`, `THEME_UPDATE`).
  - Instead, register `window.addEventListener("message", ...)` at **module top-level** (before `DOMContentLoaded`/`load` can race), reject only non-null foreign windows (`event.source !== null && event.source !== window && event.source !== window.parent`), and validate strictly via `IPC_CHANNEL` + per-instance random `instanceId` + typed payload schema.
- **Content → Chrome (`window.postMessage(msg, "*")`):**
  - Content posts to `window` (when `window.parent === window`).
  - Chrome attaches `contentWindow.addEventListener("message", handler)` on both `DOMContentLoaded` and `load` (the initial `about:blank` inner window is replaced on navigation) and verifies `event.source === iframe.contentWindow` + `instanceId`.

## 3. Silencing Zotero's Hidden Native `EditorInstance`

Zotero's `<note-editor>` asynchronously runs `initEditor()` to create `_editorInstance` backed by `#editor-view`:

- `_editorInstance.uninit()` invokes `saveSync()`, and `_editorInstance.reinit()` resets `_disableSaving = false` — if left unguarded, hidden ProseMirror will overwrite plugin-saved dual-representation HTML on note switch or close.
- Wrap `noteEditorEl.initEditor` (and subscribe via `noteEditorEl.onInit`) and define a dynamic property getter on `_editorInstance._disableSaving` returning `!this.destroyed && (this.forceSilenceNative || !this.useNativeEditor)` (restoring a writable `false` in `destroy()`).
- Always call original bound methods with `.call(this.noteEditorEl)` (never invoke detached method references like `this.origSaveSync()`).

## 4. Bidirectional Plugin ↔ Native Editor Sync

- **Plugin → Native (`SWITCH_TO_NATIVE_EDITOR`):**
  1. Pull synchronous snapshot + `await flushSync()` so SQLite has the latest plugin HTML.
  2. Keep `forceSilenceNative = true` while unhiding `#editor-view` and calling original `initEditor(null, true)` so the old hidden instance's `uninit()` cannot clobber the note and the new ProseMirror mounts freshly from `item.note`.
  3. Set `forceSilenceNative = false` so Native edits save normally.
- **Native → Plugin (Return to Prism Notes):**
  1. Blur active element.
  2. Read live Native ProseMirror data directly via `ei._iframeWindow.wrappedJSObject.getDataSync(true)` and `await ei._save(JSON.parse(JSON.stringify(rawData)))` (avoiding `saveSync()`'s unawaited Promise), falling back to `origSaveSync` + brief settle delay if unavailable.
  3. Re-silence Native, switch visibility, re-fetch fresh `Zotero.Items.getAsync(id)`, clear cached note hash, and send `NOTE_LOAD`.

## 5. Synchronous Teardown & Multi-Note Save Safety

- In PDF Reader Item Notes, `notesContext._handleNoteEditorReturn` calls `editor.saveSync()` and removes the iframe DOM on the **very next synchronous line**, killing any async `postMessage` flush.
- Expose a read-only synchronous JSON snapshot hook (`window.__prismGetSyncSnapshot`) in the iframe, pulled by Chrome via `contentWindow.wrappedJSObject` inside `saveSync()`, `setItem()`, `flushSync()`, and `destroy()`.
- Serialize writes per binding (`saveChain`), track `lastPersistedHashByNoteId` keyed by `noteId` (clearing on `sendNoteLoad` so "Restore Previous" is never deduplicated), capture `itemRef: Zotero.Item` for unsaved new notes (`item.id === false`), and register both `Zotero.addShutdownListener` and `quit-application-granted` observers.

## 6. Verifying Zotero Runtime Internals (Read-Only)

When debugging Zotero 7/8/10 DOM or XPCOM behavior, inspect `/Applications/Zotero.app/Contents/Resources/app/omni.ja` read-only via Python `zipfile` (e.g., `chrome/content/zotero/elements/noteEditor.js`, `notesContext.js`, `xpcom/editorInstance.js`, `xpcom/data/item.js`) instead of guessing undocumented APIs.
