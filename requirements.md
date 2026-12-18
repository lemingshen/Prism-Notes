# Software Requirements Specification (SRS): Zotero Enhanced Markdown Note Plugin

**Document Version:** 2.0 (Agile Edition)  
**Methodology:** Scrum / Iterative Agile (2-week Sprints)  
**Target Platform:** Zotero Desktop (Zotero 7.x & Zotero 8.x Bootstrapped Plugin Architecture)  
**Scope:** Real-time Markdown note editor, user-managed template pool, Typora-style standalone window with live outline navigation, and bidirectional interactive PDF annotation linking.

---

## 1. Executive Overview, Product Vision & Personas

### 1.1 Product Vision
Zotero's built-in ProseMirror-based note editor excels at native citation and PDF annotation linking, yet lacks full Markdown syntax ergonomics (GFM tables, fenced code highlighting, native LaTeX math blocks, Mermaid diagrams), reusable template pool management, and an outline-driven distraction-free writing canvas. This plugin upgrades Zotero's note-taking workflow into a first-class Markdown knowledge workspace—combining Typora's seamless real-time editing experience with Zotero's literature database, sync engine, and built-in PDF reader.

### 1.2 Target User Personas
* **Academic Researcher (Primary):** Reads 10–30 technical papers per week, extracts dense mathematical equations, figures, and quotes from PDFs, and requires structured, repeatable paper-reading templates plus rapid one-click verification back to source PDF pages.
* **Graduate Student / Thesis Writer:** Synthesizes long-form literature reviews (3,000–10,000+ words) inside Zotero notes, relying heavily on a detached window with a live heading outline to navigate large documents and export clean `.md` drafts for Overleaf, Obsidian, or Pandoc pipelines.
* **Collaborative Lab Member:** Shares papers and notes across Zotero Group Libraries, requiring cross-platform sync integrity (macOS, Windows, Linux) and graceful readability when teammates open notes in vanilla Zotero without the plugin installed.

### 1.3 In-Scope vs. Out-of-Scope (v1.0 Release)
* **In-Scope:** Embedded and standalone Markdown editing; Typora-style inline rendering; `editor.md` compatibility evaluation and adapter layer; template pool CRUD and dynamic item variables; detached window with outline sidebar and scroll-spy; PDF annotation drag-and-drop and jump-back navigation; lossless Zotero HTML storage; `.md`/HTML/PDF export.
* **Out-of-Scope (Deferred to v2.0+):** Collaborative multi-user real-time CRDT editing; bidirectional live filesystem vault sync with Obsidian/Logseq; AI summarization/auto-tagging; custom Zotero iOS/Android mobile plugin binaries (mobile users will still view rendered HTML notes cleanly via Zotero Sync).

---

## 2. Critical Technical Constraint & Sprint 0 Architecture Spike

### 2.1 The `editor.md` vs. Typora Instant-Rendering Tension
`pandao/editor.md` is built on **jQuery + CodeMirror 5 + Marked** and operates natively as a **split-pane editor** (raw Markdown source on the left, rendered HTML preview on the right). It does not natively implement Typora's single-pane **Instant Rendering (IR) / Live Preview** model, where Markdown tokens disappear upon block completion and unfold automatically when the cursor enters the element. Additionally, legacy jQuery/CodeMirror 5 bundles require strict DOM/CSS isolation inside Zotero 7/8's modern Gecko (Firefox 115–140 ESR) runtime.

### 2.2 Mandatory Editor Abstraction & Architecture Options
To de-risk delivery and keep the backlog independent of editor internals, **Sprint 0** includes a time-boxed **Technical Spike (5 days)** to benchmark two candidates behind a single `IMarkdownEditorAdapter` contract:

| Option | Core Engine Stack | Typora Live-Render Path | Pros | Cons / Risks |
| :--- | :--- | :--- | :--- | :--- |
| **Option A (Strict `editor.md`)** | `editor.md` (CodeMirror 5 + Marked + jQuery) | Custom CodeMirror 5 `markText` widgets and line overlays to hide/render headings, math, images, and tables inline; toggleable back to native split-pane mode. | Directly satisfies explicit `editor.md` preference; built-in toolbar, KaTeX, FlowChart/Sequence hooks. | High custom engineering cost for inline table/math editing; legacy jQuery overhead; unmaintained upstream repo. |
| **Option B (Recommended Fallback)** | **Vditor (IR Mode)**, **Milkdown (ProseMirror)**, or **CodeMirror 6 (Live Preview)** | Native Typora-style single-pane Instant Rendering out of the box, plus optional Split-Pane (`editor.md`-like) and Raw Source views. | Modern ESM architecture; 60 fps performance on large documents; active maintenance; superior accessibility. | Deviates from `editor.md` library specifically (while preserving its split-pane workflow as a mode). |

**Sprint 0 Exit Gate:** The team must deliver a runnable Zotero 7/8 prototype embedding Option A and Option B inside a sandboxed `<iframe>`, testing (1) 5,000-word typing latency, (2) inline LaTeX + GFM table editing, and (3) PDF drag-and-drop cursor positioning, before committing to Sprint 1.

---

## 3. Product Backlog: Flat Functional Requirements List

All functional requirements are structured as a **flat, non-hierarchical Product Backlog** ready for direct import into Jira, Linear, or GitHub Projects. Each item carries an atomic ID, functional Tag (for board filtering), MoSCoW Priority, Story Point estimate (Fibonacci scale), Target Sprint, User Story, and verifiable Acceptance Criteria.

---

* **REQ-01 | `[Editor]` | Priority: Must | Est: 5 pts | Target: Sprint 1**  
  **Title:** Core CommonMark & GFM Rendering  
  **User Story:** As a researcher, I want the note editor to render full CommonMark and GitHub Flavored Markdown so that I can write richly structured technical notes without HTML workarounds.  
  **Acceptance Criteria:**  
  1. **Given** an open note in the plugin editor, **when** the user enters headings (`H1`–`H6`), bold, italic, strikethrough, blockquotes, nested ordered/unordered lists, task lists (`- [ ]`, `- [x]`), GFM tables, horizontal rules, links, images, footnotes, and fenced code blocks, **then** all elements parse and render accurately per GFM specifications.  
  2. Fenced code blocks support syntax highlighting for at least 20 common academic/CS languages (Python, C/C++, TypeScript, JavaScript, Bash, LaTeX, JSON, SQL, Rust, YAML, etc.).  
  3. Clicking a rendered task-list checkbox toggles its state (`- [ ]` ↔ `- [x]`) directly in the underlying Markdown and triggers auto-save.

* **REQ-02 | `[Editor]` | Priority: Must | Est: 5 pts | Target: Sprint 1**  
  **Title:** Typora-Style Real-Time Inline Rendering (Live Render Mode)  
  **User Story:** As a note taker, I want Markdown syntax to render inline in real time like Typora so that I read clean formatted output while retaining raw Markdown editing speed.  
  **Acceptance Criteria:**  
  1. **Given** Live Render Mode is active, **when** the user finishes typing a Markdown construct (e.g., `**bold**`, `## Heading`, `[link](url)`, `$E=mc^2$`) and moves the cursor outside the token/block, **then** the raw syntax markers hide and the formatted output renders in place within 16 ms.  
  2. **When** the user moves the cursor back into a rendered element (via keyboard arrows or mouse click), **then** the raw Markdown syntax expands inline for direct editing without jumping scroll position.  
  3. Block-level elements (tables, code blocks, math blocks, blockquotes) support intuitive keyboard entry (`Enter`, `Shift+Enter`, `Tab`, `Backspace` exit) without trapping the cursor.

* **REQ-03 | `[Editor]` | Priority: Must | Est: 3 pts | Target: Sprint 1**  
  **Title:** View Mode Switcher (Live Render, Split-Pane `editor.md`, Raw Source)  
  **User Story:** As a power user, I want to switch between Typora-style live rendering, classic `editor.md` split-pane preview, and raw Markdown source so that I can debug complex syntax or review side-by-side layout.  
  **Acceptance Criteria:**  
  1. Users can toggle among **Live Render** (default), **Split-Pane Preview**, and **Raw Source** via a toolbar/status-bar selector or keyboard shortcut (`Ctrl/Cmd + /`).  
  2. Switching modes preserves the current document scroll region and unsaved edits without losing undo/redo history.  
  3. In Split-Pane Mode, scrolling the left source pane proportionally syncs the right HTML preview pane.

* **REQ-04 | `[Editor]` | Priority: Must | Est: 5 pts | Target: Sprint 2**  
  **Title:** Extended Academic Syntax (LaTeX Math, Mermaid Diagrams & `[TOC]`)  
  **User Story:** As a STEM researcher, I want native inline/block LaTeX math and diagram blocks inside my notes so that I can record proofs, formulas, and system architectures directly alongside papers.  
  **Acceptance Criteria:**  
  1. Inline math (`$...$`) and display math (`$$...$$`) render via bundled offline KaTeX (no external CDN calls required), supporting standard AMS environments (`align`, `matrix`, `cases`, `\mathbb`, `\mathcal`).  
  2. Invalid LaTeX displays an inline non-crashing error indicator showing the offending token while keeping the rest of the document responsive.  
  3. Fenced ```` ```mermaid ```` blocks render flowcharts, sequence diagrams, and state diagrams offline into sanitized SVG.  
  4. Typing `[TOC]` on its own line renders a live auto-updating inline table of contents.

* **REQ-05 | `[Storage]` | Priority: Must | Est: 8 pts | Target: Sprint 1**  
  **Title:** Lossless Dual-Representation Zotero HTML Storage & Sync Integrity  
  **User Story:** As a multi-device Zotero user, I want my Markdown notes stored inside Zotero's native database without losing Markdown syntax or breaking Zotero Sync, search, or mobile viewing.  
  **Acceptance Criteria:**  
  1. Saving a note writes a valid HTML payload to `item.setNote(html)` containing: (a) clean semantic HTML for native Zotero full-text indexing, mobile/web display, and citation export, and (b) compressed/encoded canonical Markdown source in a hidden non-indexed metadata node (`data-raw`) plus a SHA-256 hash (`data-html-hash`) of the rendered HTML body.  
  2. Re-opening the note in the plugin restores the exact original Markdown character-for-character (including custom LaTeX macros, Mermaid code, and Markdown spacing).  
  3. Auto-save debounces at 1,500 ms after typing stops and flushes synchronously on note switch, blur, or Zotero shutdown.  
  4. **Conflict Detection:** If `data-html-hash` does not match the current HTML body on load (indicating the note was edited in vanilla Zotero or Zotero iOS), the plugin converts the updated HTML back to Markdown via Turndown and displays a non-blocking banner offering to view the previous raw Markdown diff.

* **REQ-06 | `[Storage]` | Priority: Must | Est: 5 pts | Target: Sprint 2**  
  **Title:** Legacy HTML Note Migration & Native Editor Fallback  
  **User Story:** As an existing Zotero user with hundreds of legacy HTML notes, I want to open old notes seamlessly in Markdown and switch back to Zotero's native editor whenever needed.  
  **Acceptance Criteria:**  
  1. Opening a standard Zotero HTML note converts its HTML (headings, lists, tables, blockquotes, Zotero citations, and PDF annotations) cleanly into Markdown on first edit.  
  2. Before overwriting a legacy note for the first time, the plugin converts it in memory without mutating the Zotero record until the user makes an actual edit (avoiding accidental dirty writes just from viewing).  
  3. A one-click toggle ("Open in Native Zotero Editor") lets the user revert the active view to Zotero's built-in editor for any note without disabling the plugin.

* **REQ-07 | `[Editor]` | Priority: Should | Est: 5 pts | Target: Sprint 2**  
  **Title:** Native Image Paste, Drag-and-Drop & Sync-Safe Attachment Embedding  
  **User Story:** As a researcher, I want to paste screenshots or drag local images directly into my Markdown notes so that diagrams and experimental plots travel safely with Zotero Sync.  
  **Acceptance Criteria:**  
  1. Pasting clipboard image data (`Ctrl/Cmd + V`) or dragging local image files (`.png`, `.jpg`, `.webp`, `.gif`) inserts a Markdown image reference and stores the binary using Zotero's native embedded note-image mechanism (so Zotero Sync uploads/downloads it automatically).  
  2. Images render inline in Live Render Mode with max-width responsiveness and optional click-to-zoom lightbox.  
  3. Deleting an image reference cleanly handles orphan cleanup on save without throwing broken-resource errors.

* **REQ-08 | `[Templates]` | Priority: Must | Est: 3 pts | Target: Sprint 2**  
  **Title:** Pre-Populated Initial Template Pool  
  **User Story:** As a new plugin user, I want a curated starter set of academic Markdown templates available immediately so that I can start structured note-taking right after installation.  
  **Acceptance Criteria:**  
  1. First-run initialization seeds the template pool with 5 built-in templates: (1) **Paper Reading Note** (Metadata, Core Problem, Methodology, Key Results, Limitations, Questions), (2) **Literature Synthesis / Comparison Matrix**, (3) **Cornell Study Note**, (4) **Experiment & Code Reproduction Log**, and (5) **Blank Markdown Note**.  
  2. Built-in templates are tagged `isBuiltin: true` so users can customize them freely while retaining a "Restore Default" action.

* **REQ-09 | `[Templates]` | Priority: Must | Est: 5 pts | Target: Sprint 2**  
  **Title:** Template Pool Manager (Full CRUD & Organization)  
  **User Story:** As a user with domain-specific note workflows, I want a dedicated interface to create, edit, organize, duplicate, and delete templates in my template pool.  
  **Acceptance Criteria:**  
  1. Accessible from Zotero Preferences and the editor toolbar, the Template Manager lists all templates with search, category filter, and drag-or-button reordering.  
  2. Creating or editing a template opens the plugin's own Markdown editor with a side panel listing clickable variable placeholders (e.g., `{{title}}`, `{{authors}}`).  
  3. Deleting a template prompts for confirmation; built-in templates can be restored individually or reset all at once without deleting user-created templates.  
  4. Changes to the template pool reflect immediately in all "New Note from Template" menus without restarting Zotero.

* **REQ-10 | `[Templates]` | Priority: Must | Est: 5 pts | Target: Sprint 2**  
  **Title:** Dynamic Item Metadata Variable Interpolation  
  **User Story:** As a researcher, I want templates to auto-fill paper metadata (title, authors, year, venue, DOI, tags) when I create a child note so that I never copy bibliographic details manually.  
  **Acceptance Criteria:**  
  1. Instantiating a template on a library item resolves at minimum: `{{title}}`, `{{shortTitle}}`, `{{authors}}`, `{{firstAuthor}}`, `{{year}}`, `{{datePublished}}`, `{{publicationTitle}}`, `{{conferenceName}}`, `{{doi}}`, `{{url}}`, `{{abstractNote}}`, `{{tags}}`, `{{citekey}}` (if Better BibTeX is installed, graceful empty fallback otherwise), `{{itemKey}}`, `{{today}}`, `{{now}}`, and `{{cursor}}` (places initial editor focus at this marker and strips the token).  
  2. When instantiated as a standalone note (no parent item), item-specific variables resolve gracefully to empty strings (or configurable fallback text) rather than printing raw `{{...}}` tokens.  
  3. Supports basic conditional blocks (e.g., `{{#doi}}DOI: {{doi}}{{/doi}}`) so empty fields do not leave awkward blank labels.

* **REQ-11 | `[Templates]` | Priority: Must | Est: 3 pts | Target: Sprint 3**  
  **Title:** Template Instantiation Entry Points & Slash Insertion  
  **User Story:** As a user, I want fast ways to create notes from templates or insert template snippets into existing notes from anywhere in Zotero.  
  **Acceptance Criteria:**  
  1. Registers "New Note from Template → {Template Name}" submenus in Zotero's library item context menu, the "New Note" toolbar button (`main/library/addNote`), and the PDF reader Notes pane (`notesPane/addItemNote`, `notesPane/addStandaloneNote`).  
  2. Users can designate one template as the **Default New Note Template** so clicking standard "Add Child Note" optionally applies it automatically.  
  3. Inside any open note, typing `/template` (or clicking the toolbar template icon) opens a fuzzy-searchable quick picker to insert a template snippet at the current cursor position without overwriting existing content.

* **REQ-12 | `[Templates]` | Priority: Should | Est: 2 pts | Target: Sprint 3**  
  **Title:** Save Active Note as Template  
  **User Story:** As a user who refines a note structure while reading, I want to save my current note directly into the template pool so that I can reuse its layout on future papers.  
  **Acceptance Criteria:**  
  1. Clicking "Save as Template" in the note toolbar or item context menu opens a compact modal pre-filled with the note's Markdown, asking for Template Name, Category, and Description.  
  2. Optionally strips concrete PDF annotation blockquotes if the user checks "Keep headings & structure only."

* **REQ-13 | `[Templates]` | Priority: Should | Est: 3 pts | Target: Sprint 4**  
  **Title:** Template Pool Import, Export & Cross-Device Sync  
  **User Story:** As a researcher working across lab desktop and personal laptop, I want to back up, share, and sync my template pool across devices.  
  **Acceptance Criteria:**  
  1. Users can export the entire pool as a single `.json` bundle or a folder of `.md` files with YAML frontmatter (`name`, `category`, `description`), and import them with duplicate-ID conflict handling (Skip / Overwrite / Duplicate).  
  2. Optional Zotero Sync storage: users can enable "Sync Templates via Zotero" in Preferences, which persists the serialized pool inside a dedicated hidden/tagged Zotero item so Zotero's native sync replicates templates automatically.

* **REQ-14 | `[Standalone Window]` | Priority: Must | Est: 5 pts | Target: Sprint 3**  
  **Title:** Typora-Style Detached Standalone Note Window  
  **User Story:** As a writer working on long literature notes, I want to pop any note out into a clean, Typora-like standalone window so that I can read a PDF on one monitor and write distraction-free on another.  
  **Acceptance Criteria:**  
  1. Users can launch a standalone window via: (a) "Open in Standalone Window" toolbar button in the embedded note pane / PDF reader notes pane, (b) library item context menu, or (c) configurable double-click on a note item.  
  2. The detached window renders a minimal, Typora-inspired two-pane chrome: a collapsible, drag-resizable **Left Outline Sidebar** and a centered **Main Editing Canvas** with configurable max line width (default 800 px) and a subtle bottom status bar (word count, character count, reading time, view mode switcher).  
  3. Multiple distinct notes can be open simultaneously in separate standalone windows; re-opening an already-open note focuses its existing window instead of spawning a duplicate.

* **REQ-15 | `[Standalone Window]` | Priority: Must | Est: 5 pts | Target: Sprint 3**  
  **Title:** Live-Synced Outline Sidebar & Click-to-Scroll Navigation  
  **User Story:** As a user navigating lengthy structured notes, I want an interactive heading outline sidebar on the left side of the standalone window just like Typora so that I can see document hierarchy at a glance and jump between sections.  
  **Acceptance Criteria:**  
  1. Parses `H1`–`H6` headings from the Markdown AST in real time (debounced at 150 ms) into a nested, collapsible outline tree.  
  2. Clicking any heading in the outline smoothly scrolls the main editor canvas to that heading and places editor focus at the start of that line.  
  3. **Scroll-Spy:** As the user scrolls or moves the cursor through the document, the corresponding heading in the outline highlights automatically and scrolls into view within the sidebar if needed.  
  4. Displays a clean empty state ("No headings yet — add `# Heading` to build an outline") when a note has no headings.

* **REQ-16 | `[Standalone Window]` | Priority: Should | Est: 3 pts | Target: Sprint 4**  
  **Title:** Outline Filtering, Quick Toggle & Collapse Controls  
  **User Story:** As a user working on massive synthesis documents, I want to filter headings by keyword and quickly hide/show the outline sidebar to maximize screen space.  
  **Acceptance Criteria:**  
  1. Pressing `Ctrl/Cmd + Shift + L` or clicking the sidebar toggle icon smoothly collapses/expands the Outline Sidebar.  
  2. A compact filter input at the top of the outline filters visible headings in real time (preserving ancestor hierarchy for matched child headings).  
  3. Header controls allow one-click "Expand All" and "Collapse All" on nested outline branches.

* **REQ-17 | `[Standalone Window]` | Priority: Must | Est: 5 pts | Target: Sprint 4**  
  **Title:** Multi-Window Real-Time State Synchronization  
  **User Story:** As a user who may view the same note in both the PDF reader sidebar and a standalone window, I want edits made in one view to stay synchronized with the other without data loss or cursor jumps.  
  **Acceptance Criteria:**  
  1. Subscribes to `Zotero.Notifier` (`item` `modify`/`delete` events) and tracks an originating `windowInstanceId` to ignore self-emitted save echoes.  
  2. When Note X is modified in Window A, Window B updates its buffer seamlessly within 500 ms without resetting Window B's scroll position when Window B is unfocused.  
  3. If Note X is deleted or moved to Trash in the main library while open in a standalone window, the window displays a warning banner allowing the user to export/copy the text or close the window safely.

* **REQ-18 | `[Standalone Window]` | Priority: Should | Est: 3 pts | Target: Sprint 5**  
  **Title:** Typora Focus Mode, Typewriter Mode & Theme Parity  
  **User Story:** As a writer, I want Typora's Focus Mode, Typewriter Mode, and automatic Light/Dark theme synchronization so that long writing sessions remain comfortable on the eyes.  
  **Acceptance Criteria:**  
  1. **Focus Mode** (`F8` or status bar toggle) dims all non-active paragraphs/blocks to 30% opacity while keeping the active block at 100% contrast.  
  2. **Typewriter Mode** (`F9` or status bar toggle) keeps the active editing line vertically centered in the viewport during typing.  
  3. Automatically inherits Zotero's active Light/Dark theme (reacting live to OS/Zotero theme changes) and allows overriding typography (font family, base font size, line height, content max-width) in Preferences.

* **REQ-19 | `[Standalone Window]` | Priority: Could | Est: 2 pts | Target: Sprint 5**  
  **Title:** Standalone Window Geometry & Layout Persistence  
  **User Story:** As a user with a dual-monitor workflow, I want standalone note windows to remember their size, position, and sidebar width across restarts.  
  **Acceptance Criteria:**  
  1. Persists last window width, height, `(x, y)` coordinates (clamped to currently connected display bounds), sidebar width, and sidebar collapsed state in Zotero preferences.  
  2. Opening a second simultaneous standalone window offsets its position by `(+28px, +28px)` so windows do not stack invisibly on top of each other.

* **REQ-20 | `[PDF Annotations]` | Priority: Must | Est: 8 pts | Target: Sprint 3**  
  **Title:** Drag-and-Drop PDF Annotation Ingestion (All Annotation Types)  
  **User Story:** As a researcher reading in Zotero's built-in PDF viewer, I want to drag highlights, underlines, sticky comments, and area snapshots directly into my Markdown note so that I can compile evidence effortlessly.  
  **Acceptance Criteria:**  
  1. Both the embedded note pane and standalone note window accept `dragover` and `drop` events originating from: (a) highlighted regions on the PDF canvas, (b) items in the PDF reader's left Annotations sidebar, and (c) raw text dragged from the PDF.  
  2. Handles Firefox 128+ / Zotero 8 `DataTransfer.types.includes(...)` semantics and parses Zotero's internal annotation payload (`text/x-zotero-annotations`, HTML `data-annotation`, or fallback JSON).  
  3. Supports all four native annotation types: **Highlight**, **Underline**, **Sticky Note / Comment**, and **Image / Area Selection**.  
  4. Drops insert cleanly at the exact caret/drop target position inside the editor (showing a clear drop-cursor indicator while hovering).

* **REQ-21 | `[PDF Annotations]` | Priority: Must | Est: 8 pts | Target: Sprint 3**  
  **Title:** Clickable PDF Annotation Deep Linking & Jump-to-Location  
  **User Story:** As a researcher reviewing old notes, I want every dragged PDF annotation in my Markdown note to be clickable so that clicking it opens the paper and scrolls straight to the exact highlighted passage.  
  **Acceptance Criteria:**  
  1. Each dropped annotation is formatted in Markdown with a persistent Zotero deep-link URI: `zotero://open-pdf/library/items/{attachmentKey}?page={page}&annotation={annotationKey}` (or `zotero://open-pdf/groups/{groupID}/items/{attachmentKey}?page={page}&annotation={annotationKey}` for Group Libraries).  
  2. In Live Render Mode, clicking the rendered annotation link badge (or clicking anywhere on the interactive annotation callout, without blocking text selection) triggers the jump handler; in Raw Source Mode, `Ctrl/Cmd + Click` triggers the jump handler.  
  3. Invoking the jump handler calls Zotero's internal `Zotero.Reader` / `Zotero.OpenPDF` API to: (a) focus the PDF tab if already open, or open the PDF in Zotero's built-in reader if closed, (b) scroll to the exact page number, and (c) select/flash the specific annotation in the PDF viewport and sidebar.  
  4. Works identically whether clicked from the embedded note pane or from a detached standalone window (bringing the main Zotero PDF window to the foreground automatically).

* **REQ-22 | `[PDF Annotations]` | Priority: Must | Est: 5 pts | Target: Sprint 4**  
  **Title:** Image / Area Annotation Snapshot Embedding with Clickable Backlink  
  **User Story:** As a researcher extracting figures, tables, and architecture diagrams from papers, I want dragged area-selection annotations to render as inline images with a clickable link back to the original PDF page.  
  **Acceptance Criteria:**  
  1. When an image/area annotation is dragged from Zotero's PDF reader, the plugin embeds the annotation's cached snapshot image into the note using Zotero-sync-compatible image storage.  
  2. Inserts the clickable PDF deep link directly in the image caption / line beneath the image (e.g., `[Figure — Smith et al., 2025, p. 6](zotero://open-pdf/...)`), plus any attached user comment.  
  3. Clicking the link navigates directly to the bounded area box on the source PDF page.

* **REQ-23 | `[PDF Annotations]` | Priority: Should | Est: 3 pts | Target: Sprint 4**  
  **Title:** Customizable Annotation Drag Format & Highlight Color Preservation  
  **User Story:** As a researcher who uses color-coded highlighting (e.g., yellow = key finding, red = limitation, blue = method), I want dropped annotations to optionally reflect their highlight color and follow my preferred Markdown format.  
  **Acceptance Criteria:**  
  1. Preferences include an editable **Annotation Insertion Template** supporting variables: `{{quote}}`, `{{comment}}`, `{{citation}}`, `{{page}}`, `{{color}}`, `{{colorName}}`, `{{tags}}`, and `{{pdfLink}}`.  
  2. When "Preserve Highlight Color" is enabled, rendered blockquotes or badges display a subtle 3–4 px colored left border or pill matching the Zotero annotation hex color while remaining valid, clean Markdown on export.

* **REQ-24 | `[PDF Annotations]` | Priority: Must | Est: 3 pts | Target: Sprint 4**  
  **Title:** Broken Link Detection, Deleted Annotation & External Reader Fallback  
  **User Story:** As a user who occasionally cleans up attachments or deletes redundant highlights, I want clicking a stale annotation link to fail gracefully and still get me as close to the paper as possible.  
  **Acceptance Criteria:**  
  1. If the `annotationKey` was deleted but the PDF attachment still exists, clicking the link opens the PDF to `?page={page}` and shows a non-intrusive toast: *"Original annotation was deleted; jumped to page {page}."*  
  2. If the PDF attachment itself was deleted or is in Trash, clicking displays a toast: *"Source PDF attachment not found"* and selects the parent bibliographic item in the library if available.  
  3. If the user configured an external PDF reader in Zotero settings, navigation delegates cleanly to Zotero's native page-opening URI handler.

* **REQ-25 | `[Platform]` | Priority: Must | Est: 5 pts | Target: Sprint 1**  
  **Title:** Zotero 7 & 8 Bootstrapped Lifecycle & Sandboxed Security Host  
  **User Story:** As a Zotero user, I want the plugin to install, enable, update, and disable cleanly without restarting Zotero or exposing my system to malicious scripts hidden in web-clipped Markdown.  
  **Acceptance Criteria:**  
  1. Packaged as a standard Zotero 7/8 bootstrapped `.xpi` (`manifest.json` + `bootstrap.js`), supporting hot enable/disable with zero leaked DOM nodes, event listeners, or `Notifier` observers on `shutdown()`.  
  2. The Markdown editor UI runs exclusively inside an unprivileged sandboxed `<iframe>` with a strict Content Security Policy (CSP: `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: zotero:;`).  
  3. All rendered Markdown HTML and Mermaid SVGs pass through DOMPurify before DOM insertion; inline `<script>` tags and `javascript:` / `on*=` event handlers are stripped completely.

* **REQ-26 | `[Platform]` | Priority: Must | Est: 3 pts | Target: Sprint 4**  
  **Title:** Dedicated Zotero Preferences Pane  
  **User Story:** As a user, I want a unified settings page inside Zotero Preferences so that I can configure editor behavior, templates, annotation formatting, and appearance in one place.  
  **Acceptance Criteria:**  
  1. Registered via Zotero's official `Zotero.PreferencePanes.register()` API using isolated Zotero 8-safe scoping (no global window pollution).  
  2. Exposes grouped controls for: General (default editor mode, default standalone launch behavior), Templates (launch Template Manager, default new-note template, sync toggle), Annotations (insertion format template, color preservation), and Appearance (font family, font size, max width, focus/typewriter defaults).

* **REQ-27 | `[Export]` | Priority: Should | Est: 3 pts | Target: Sprint 5**  
  **Title:** Clean Markdown, HTML & PDF Export  
  **User Story:** As a researcher writing manuscripts outside Zotero, I want to export any note to a standalone `.md` file (with images and optional YAML frontmatter) or PDF without manual cleanup.  
  **Acceptance Criteria:**  
  1. Context menu and toolbar offer **Export Note → Markdown (.md)**, **Export Note → HTML**, and **Export Note → PDF**.  
  2. Markdown export optionally prepends parent item metadata as YAML frontmatter (`title`, `authors`, `year`, `doi`, `tags`), writes embedded note images into an adjacent `assets/` subfolder with rewritten relative paths, and offers a toggle to keep `zotero://open-pdf/...` deep links or strip them to plain `(Author, Year, p. X)` citations.

* **REQ-28 | `[UX & i18n]` | Priority: Should | Est: 3 pts | Target: Sprint 5**  
  **Title:** Keyboard Shortcuts, Undo/Redo, Find-and-Replace & Localization  
  **User Story:** As a keyboard-first writer, I want standard Markdown shortcuts, in-note find/replace, and localized UI labels so that my workflow feels native and fast.  
  **Acceptance Criteria:**  
  1. Supports standard formatting shortcuts (`Ctrl/Cmd + B/I/K/E`, `Ctrl/Cmd + 1..6` for headings, `Ctrl/Cmd + Z / Shift+Z` undo/redo) and in-note **Find & Replace** (`Ctrl/Cmd + F` / `Ctrl/Cmd + H`) with regex and case-sensitivity toggles.  
  2. All UI labels, tooltips, menus, and toasts use Mozilla Fluent (`.ftl`) with plugin-prefixed message IDs (`mdnote-*`), shipping with English (`en-US`) and Simplified Chinese (`zh-CN`) locales in v1.0.

---

## 4. Non-Functional Requirements (NFR)

| ID | Category | Requirement | Target Metric / Verification Method |
| :--- | :--- | :--- | :--- |
| **NFR-01** | **Performance (Typing)** | Keystroke-to-render latency in Live Render Mode on a 5,000-word note containing 20 LaTeX equations and 5 tables. | Less than 16 ms p95 per keystroke (60 fps); verified via automated Performance API timing harness. |
| **NFR-02** | **Performance (Outline)** | AST heading re-parse and Outline Sidebar DOM diff latency after heading edits. | Less than 50 ms execution time (debounced at 150 ms); verified on a 100-heading benchmark note. |
| **NFR-03** | **Performance (Startup)** | Cold-start overhead added to Zotero application launch. | Less than 200 ms; KaTeX, Mermaid, and editor bundles lazy-load only when the first note opens. |
| **NFR-04** | **Performance (Memory)** | Memory footprint per open standalone note window and clean GC on window close. | Less than 80 MB RAM per detached window; zero retained window/iframe references after close (verified via Firefox DevTools memory snapshot). |
| **NFR-05** | **Data Integrity** | Crash resilience and database safety. | Zero corruption of Zotero SQLite records under sudden kill; auto-save debounced every 1.5 s plus synchronous flush on `unload`; automated round-trip test guarantees 100% fidelity across 50 golden Markdown fixtures. |
| **NFR-06** | **Security** | Privilege isolation and XSS prevention inside Zotero's chrome-privileged Gecko runtime. | Mandatory sandboxed `<iframe>`, strict CSP, DOMPurify sanitization, and validated `postMessage` RPC schema (no `eval`, no `innerHTML` with unsanitized strings, no direct XPCOM exposure to editor scripts). |
| **NFR-07** | **Compatibility** | Zotero versions & OS matrix. | Zotero 7.0+ and Zotero 8.x across macOS (Apple Silicon & Intel), Windows 10/11 (x64), and Ubuntu/Linux (x64). |
| **NFR-08** | **Accessibility** | Keyboard navigation & contrast compliance. | WCAG 2.1 AA contrast ratios in both Light and Dark themes; full keyboard reachability for toolbar actions, Template Manager, and Outline Sidebar (`Tab`, `Arrow` keys, `Enter`, `Escape`). |
| **NFR-09** | **Offline-First** | Zero external network dependencies at runtime. | All fonts, KaTeX assets, Mermaid runtime, and highlight grammars ship locally inside the `.xpi`; 100% functional with network disabled. |

---

## 5. System Architecture, Interfaces & Data Models

### 5.1 Layered Component Architecture
1. **Chrome Layer (Privileged Zotero Context):**
   * `BootstrapController` (`bootstrap.js`): Manages plugin lifecycle, menu registration (`Zotero.MenuManager`), item pane hooks, preference pane registration, and full teardown.
   * `ZoteroBridgeService`: Mediates all Zotero API access (`Zotero.Items`, `Zotero.Reader`, `Zotero.Notifier`, `Zotero.Prefs`, `Zotero.File`) over a strictly typed message bus.
   * `StandaloneWindowManager`: Spawns and tracks detached Typora-style XUL/XHTML windows (`Services.ww.openWindow`), manages window deduplication by `noteItemID`, and persists window bounds.
   * `AnnotationNavigator`: Parses `zotero://open-pdf/...` URIs, resolves library/group attachment items, activates or opens Zotero's PDF reader tab, scrolls to the target page, and highlights the annotation.
2. **Bridge Layer (Typed `postMessage` IPC):**
   * Validates message origin, channel `instanceId`, and strict JSON payload schemas between the privileged Chrome Layer and the unprivileged Editor Iframe.
3. **Sandboxed UI Layer (Unprivileged `<iframe>` Context):**
   * `IMarkdownEditorAdapter`: Pluggable interface isolating `editor.md` (Option A) or Vditor/Milkdown/CodeMirror 6 (Option B).
   * `OutlineEngine`: Extracts `H1`–`H6` AST nodes, renders the collapsible sidebar tree, and executes IntersectionObserver/scroll-spy synchronization.
   * `NoteCodec`: Performs bidirectional HTML ↔ Markdown serialization, DOMPurify sanitization, SHA-256 divergence hashing, and Turndown legacy conversion.
   * `TemplateEngine`: Renders Mustache-style `{{...}}` placeholders and manages the Template Manager UI.

### 5.2 Core TypeScript Interfaces

```ts
export type EditorViewMode = "live" | "split" | "source";

export interface HeadingNode {
  id: string;
  level: 1 | 2 | 3 | 4 | 5 | 6;
  text: string;
  line: number;
}

export interface AnnotationPayload {
  type: "highlight" | "underline" | "note" | "image";
  libraryType: "library" | "group";
  groupId?: number;
  attachmentKey: string;
  annotationKey: string;
  pageIndex: number;
  pageLabel: string;
  quote?: string;
  comment?: string;
  color?: string;
  citationLabel?: string;
  imageDataUrl?: string;
}

export interface IMarkdownEditorAdapter {
  mount(container: HTMLElement, options: { mode: EditorViewMode; theme: "light" | "dark" }): Promise<void>;
  destroy(): void;
  getMarkdown(): string;
  setMarkdown(markdown: string, preserveScroll?: boolean): void;
  insertAtCursor(markdownSnippet: string): void;
  setViewMode(mode: EditorViewMode): void;
  setTheme(theme: "light" | "dark"): void;
  getHeadings(): HeadingNode[];
  scrollToHeading(headingId: string): void;
  onChange(cb: (markdown: string) => void): () => void;
  onActiveHeadingChange(cb: (headingId: string | null) => void): () => void;
  onDeepLinkClick(cb: (uri: string) => void): () => void;
  onAnnotationDrop(cb: (payload: AnnotationPayload, dropPoint: { x: number; y: number }) => void): () => void;
}
```

### 5.3 Typed IPC Protocol (Iframe ↔ Chrome Host)

| Direction | Message Type | Payload Summary |
| :--- | :--- | :--- |
| Host → Iframe | `NOTE_LOAD` | `{ noteId, html, readOnly, theme, settings }` |
| Host → Iframe | `NOTE_EXTERNAL_UPDATE` | `{ noteId, html, revisionHash }` |
| Host → Iframe | `TEMPLATE_INSERT` | `{ renderedMarkdown, cursorOffset }` |
| Iframe → Host | `NOTE_SAVE` | `{ noteId, html, rawHash, instanceId }` |
| Iframe → Host | `OPEN_PDF_ANNOTATION` | `{ uri, attachmentKey, annotationKey, page, groupId }` |
| Iframe → Host | `OPEN_STANDALONE_WINDOW` | `{ noteId }` |
| Iframe → Host | `STORE_IMAGE_ATTACHMENT` | `{ noteId, mimeType, bytesBase64 }` → returns `{ imageSrc }` |
| Iframe → Host | `REQUEST_TEMPLATE_LIST` | `{ parentItemId? }` → returns `{ templates[] }` |

### 5.4 Note Dual-Representation Storage Schema

```html
<div class="zotero-mdnote-root"
     data-mdnote-version="1.0"
     data-mdnote-html-hash="sha256:9f86d081884c7d659a2feaa0c55ad015"
     data-mdnote-encoding="gzip-base64">
  <!-- 1. Rendered Semantic HTML (Indexed by Zotero Search & Readable on Mobile/Web) -->
  <div class="zotero-mdnote-body">
    <h1>Attention Is All You Need</h1>
    <blockquote style="border-left: 4px solid #ffd400; padding-left: 10px;">
      <p>"We propose a new simple network architecture, the Transformer..."
        <a href="zotero://open-pdf/library/items/ABCD1234?page=1&amp;annotation=XYZ98765"
           data-annotation='{"attachmentKey":"ABCD1234","annotationKey":"XYZ98765","pageLabel":"1","color":"#ffd400"}'>
           (Vaswani et al., 2017, p. 1)
        </a>
      </p>
    </blockquote>
  </div>
  <!-- 2. Lossless Canonical Markdown Source (Hidden from Native Viewers) -->
  <div class="zotero-mdnote-raw" style="display:none;" data-raw="H4sIAAAAAAAA/..."></div>
</div>
```

**Conflict Resolution State Machine on Note Load:**
1. Check for `.zotero-mdnote-root`. If absent → **Legacy HTML Note**: convert HTML → Markdown in memory (do not mutate Zotero DB until user edits).
2. If present → compute SHA-256 of `.zotero-mdnote-body`.
3. If computed hash equals `data-mdnote-html-hash` → **Clean Match**: decode `data-raw` for 100% lossless Markdown restoration.
4. If computed hash differs → **External Edit Detected** (e.g., edited via Zotero iOS): derive Markdown from the newer `.zotero-mdnote-body`, display a dismissible conflict banner (*"External edits detected — synced from HTML. View previous Markdown?"*), and keep the old `data-raw` accessible for one session so the user can merge manually if needed.

### 5.5 Template Pool & Settings Schemas

```json
{
  "schemaVersion": "1.0",
  "defaultNewNoteTemplateId": "builtin-paper-reading",
  "syncViaZotero": false,
  "templates": [
    {
      "id": "builtin-paper-reading",
      "name": "Paper Reading Note",
      "category": "Academic",
      "isBuiltin": true,
      "order": 0,
      "description": "Structured literature note with bibliographic metadata and critique sections.",
      "content": "# {{title}}\n\n- **Authors:** {{authors}} ({{year}})\n- **Venue:** {{publicationTitle}}\n{{#doi}}- **DOI:** {{doi}}\n{{/doi}}\n## 1. Core Problem & Motivation\n\n{{cursor}}\n\n## 2. Methodology\n\n## 3. Key Findings & PDF Annotations\n\n## 4. Limitations & Open Questions\n",
      "updatedAt": "2026-12-16T10:00:00Z"
    }
  ]
}
```

---

## 6. Key User Flows & Edge Case Matrix

### 6.1 Primary End-to-End Flows
* **Flow A — Template-Driven Note Creation:** Select item → right-click → *Add Note from Template → Paper Reading Note* → `TemplateEngine` interpolates parent metadata → `NoteCodec` creates child note → editor opens with cursor positioned at `{{cursor}}`.
* **Flow B — PDF Annotation Drag & Jump-Back:** Open PDF in Zotero Reader + open note (embedded or standalone) → drag highlight or area box into editor → `AnnotationDropHandler` extracts metadata and inserts formatted blockquote/image + `zotero://open-pdf/...` link → click link anytime later → `AnnotationNavigator` activates/opens PDF tab, scrolls to exact page, and highlights annotation.
* **Flow C — Standalone Typora Writing Session:** Click *Open in Standalone Window* → detached window spawns with saved geometry and live Outline Sidebar → edit headings → outline updates within 150 ms → click outline node to jump → toggle Focus Mode → edits sync live to Zotero DB and any open main-window note preview.

### 6.2 Edge Case Handling Matrix

| Edge Case | Expected System Behavior |
| :--- | :--- |
| **User drags multiple annotations at once** from PDF sidebar | Iterate over all annotation objects in the drag payload and insert them sequentially as separate formatted blocks separated by blank lines. |
| **Note belongs to a Group Library** | Detect `item.libraryID` → construct `zotero://open-pdf/groups/{groupID}/items/...` instead of `/library/items/...` so jump-back resolves the correct library scope. |
| **Two windows edit the same note rapidly** | Debounced saves tag each write with `instanceId`; incoming `Notifier` events merge/refresh only unfocused views; if both windows have dirty unsaved edits simultaneously, prompt with a lightweight reload/keep choice rather than silently clobbering. |
| **Note contains 10,000+ words and 50 Mermaid/KaTeX blocks** | Virtualize/lazy-render offscreen Mermaid SVGs and KaTeX blocks via `IntersectionObserver` to hold 60 fps typing performance. |
| **User disables plugin mid-session** | Flush all active auto-save timers immediately, close open standalone plugin windows cleanly, remove injected menu/pane nodes, and revert Zotero's note pane to native ProseMirror. |

---

## 7. Agile Delivery Plan, Sprint Roadmap & Governance

### 7.1 Sprint Plan (2-Week Iterations — 12 Weeks to v1.0)

| Sprint | Duration | Sprint Goal | Committed Backlog Items | Sprint Review Deliverable |
| :--- | :--- | :--- | :--- | :--- |
| **Sprint 0** | Week 1 (1 wk) | Architecture Spike & Repo Foundation | Spike: `editor.md` vs. Vditor/CM6 benchmark; TypeScript scaffold (`zotero-plugin-scaffold`, `zotero-types`, `zotero-plugin-toolkit`); CI lint/build pipeline. | Signed-off ADR locking Option A or Option B; runnable skeleton `.xpi` in Zotero 7 & 8. |
| **Sprint 1** | Weeks 2–3 | Core Markdown Editor & Lossless Storage | `REQ-25`, `REQ-01`, `REQ-02`, `REQ-03`, `REQ-05` (26 pts) | Users can write, live-render, switch modes, and losslessly save/sync Markdown notes inside Zotero's embedded note pane. |
| **Sprint 2** | Weeks 4–5 | Academic Syntax, Legacy Notes & Template Core | `REQ-04`, `REQ-06`, `REQ-07`, `REQ-08`, `REQ-09`, `REQ-10` (28 pts) | Full LaTeX/Mermaid + image paste working; legacy notes safely editable; Template Manager CRUD + dynamic metadata variables operational. |
| **Sprint 3** | Weeks 6–7 | PDF Annotation Linking & Standalone Window MVP | `REQ-11`, `REQ-12`, `REQ-14`, `REQ-15`, `REQ-20`, `REQ-21` (31 pts) | End-to-end PDF highlight drag-and-drop with one-click jump-back; Typora-style standalone window with live outline sidebar working. |
| **Sprint 4** | Weeks 8–9 | Sync, Image Annotations, Preferences & Resilience | `REQ-13`, `REQ-16`, `REQ-17`, `REQ-22`, `REQ-23`, `REQ-24`, `REQ-26` (25 pts) | Image annotations clickable; multi-window real-time sync verified; Preferences pane complete; broken-link fallbacks and template sync/export ready. |
| **Sprint 5** | Weeks 10–11 | Writing Ergonomics, Export & Localization | `REQ-18`, `REQ-19`, `REQ-27`, `REQ-28` (11 pts) + NFR hardening | Focus/Typewriter modes, window state persistence, `.md`/HTML/PDF export, shortcuts, and Fluent (`en-US`, `zh-CN`) localization complete. |
| **Sprint 6** | Week 12 (1 wk) | Release Hardening & Beta Sign-Off | Cross-OS QA (macOS/Win/Linux × Zotero 7/8), XSS security audit, 5k-word perf benchmark, docs & `.xpi` release automation. | Production-ready **v1.0.0** `.xpi` package and GitHub Release with `updates.json`. |

### 7.2 Definition of Ready (DoR)
A backlog item may enter a Sprint only when:
1. User Story and Given/When/Then Acceptance Criteria are unambiguous and reviewed.
2. Any Zotero 7/8 API dependencies (e.g., `DataTransfer` format, `Zotero.Reader` method signature) are verified in source or docs.
3. UI wireframes or component states (Light/Dark, empty, error) are agreed upon.
4. Story size is estimated at 8 points or fewer (anything larger is split before Sprint Planning).

### 7.3 Definition of Done (DoD)
A backlog item is **Done** only when:
1. Code compiles cleanly under strict TypeScript (`tsc --noEmit`) and passes ESLint/Prettier checks.
2. Unit tests cover core logic (`NoteCodec`, `TemplateEngine`, `OutlineEngine`, `AnnotationDropHandler`) with at least 80% branch coverage on services.
3. Tested manually in both Zotero 7 and Zotero 8 with hot enable/disable verification (zero console errors, zero leaked DOM elements).
4. Security checklist verified (no unsanitized HTML injection; CSP violations = 0).
5. All new user-facing strings extracted to `.ftl` Fluent locale files.

### 7.4 Testing & CI/CD Strategy
* **Unit & Round-Trip Tests (Vitest):** Automated test suite validating 50+ Markdown ↔ HTML round-trip fixtures, conflict hash detection, variable interpolation edge cases, and `zotero://open-pdf/...` URI parsing.
* **Security Tests:** Automated XSS fuzz test corpus (OWASP XSS filter evasion payloads inside Markdown, LaTeX, and Mermaid blocks) run on every pull request.
* **Integration / E2E Smoke Suite:** Automated launch of Zotero with the built `.xpi` to verify plugin bootstrap, note creation from template, standalone window spawn, and clean shutdown.
* **Release Pipeline (GitHub Actions):** Tagging `vX.Y.Z` builds the signed/packaged `.xpi`, runs the full test suite, updates `updates.json` for Zotero's automatic updater, and publishes release notes.

---

## 8. Risk Register & Technical Debt Guardrails

| Risk ID | Risk Description | Likelihood / Impact | Concrete Mitigation Strategy |
| :--- | :--- | :--- | :--- |
| **RSK-01** | **`editor.md` cannot achieve smooth Typora-like inline rendering** without brittle CodeMirror 5 hacks. | High / High | Enforce Sprint 0 Spike Gate; isolate all editor calls behind `IMarkdownEditorAdapter` so switching to Vditor (IR) or CodeMirror 6 requires zero changes to storage, templates, outline, or PDF linking. |
| **RSK-02** | **XSS privilege escalation** from untrusted HTML/Markdown inside Zotero's desktop chrome. | Medium / Critical | Hard architectural rule: editor never executes in chrome context; mandatory sandboxed `<iframe>`, strict CSP, and DOMPurify gate before any DOM render. |
| **RSK-03** | **Zotero Sync size limits or payload bloat** from storing dual HTML + raw Markdown. | Medium / Medium | Gzip-compress `data-raw` before base64 encoding (~70% reduction); omit `data-raw` on trivial plain-text notes where Turndown round-trips losslessly. |
| **RSK-04** | **Zotero 7 vs. Zotero 8 API drift** (e.g., `DataTransfer.types`, preference pane scoping, `MenuManager` changes). | High / Medium | Abstract Zotero version shims inside `ZoteroBridgeService`; run CI/QA matrix against both Zotero 7 latest and Zotero 8 latest every sprint. |
| **RSK-05** | **PDF drag-and-drop payload inconsistency** across highlight, sidebar drag, and raw text selection. | Medium / High | Implement a cascading parser in `AnnotationDropHandler` (check `text/x-zotero-annotations` → inspect HTML `data-annotation` → fallback to plain text + active reader tab context). |