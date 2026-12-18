import type { JSX } from "react";
import { DOC_LOCALES, DocFlagIcon } from "./DocFlagIcons";

export type MockPreviewKind =
  | "hero"
  | "live-editor"
  | "blocks-embeds"
  | "template-gallery"
  | "standalone-outline"
  | "pdf-annotations"
  | "export-sync"
  | "find-languages";

/**
 * Clean, theme-aware visual UI previews of Prism Notes shown inside the Hero
 * and Interactive Product Tour whenever real screenshot PNG/MP4 captures have
 * not yet been dropped into `docs/docs/public/images/`.
 */
export function EditorPreviewMock({
  kind,
}: {
  kind: MockPreviewKind;
}): JSX.Element {
  switch (kind) {
    case "hero":
    case "standalone-outline":
      return (
        <div className="pn-mock pn-mock-window">
          <aside className="pn-mock-sidebar">
            <div className="pn-mock-side-head">Outline</div>
            <div className="pn-mock-side-search">Filter headings…</div>
            <div className="pn-mock-side-item is-h1 is-active">
              Attention Is All You Need
            </div>
            <div className="pn-mock-side-item is-h2">
              1. Scaled Dot-Product Attention
            </div>
            <div className="pn-mock-side-item is-h3">
              Key Equation & Intuition
            </div>
            <div className="pn-mock-side-item is-h2">
              2. Multi-Head Architecture
            </div>
            <div className="pn-mock-side-item is-h2">
              3. PDF Highlight Excerpts
            </div>
            <div className="pn-mock-side-item is-h2">4. Open Questions</div>
          </aside>
          <div className="pn-mock-main">
            <div className="pn-mock-toolbar">
              <div className="pn-mock-seg">
                <span className="is-on">Live</span>
                <span>Split</span>
                <span>Source</span>
              </div>
              <div className="pn-mock-tools">
                <span className="pn-mock-pill">Saved</span>
                <span className="pn-mock-chip">Templates</span>
                <span className="pn-mock-chip">Export</span>
              </div>
            </div>
            <div className="pn-mock-canvas">
              <div className="pn-mock-h1">Attention Is All You Need</div>
              <div className="pn-mock-h2">1. Scaled Dot-Product Attention</div>
              <div className="pn-mock-math">
                Attention(Q, K, V) = softmax( QKᵀ / √dₖ ) V
              </div>
              <div className="pn-mock-quote is-yellow">
                <p>
                  “The Transformer allows for significantly more parallelization
                  and reaches a new state of the art in translation quality.”
                </p>
                <span className="pn-mock-cite">
                  <span className="pn-mock-swatch" />
                  (Vaswani et al., 2017, p. 2) ↗
                </span>
              </div>
              <div className="pn-mock-checks">
                <div>
                  <span className="pn-mock-chk is-done">✓</span> Compare O(n²·d)
                  complexity vs recurrent layers
                </div>
                <div>
                  <span className="pn-mock-chk" /> Export manuscript notes with
                  YAML frontmatter
                </div>
              </div>
            </div>
            <div className="pn-mock-statusbar">
              <span>Outline · Focus · Typewriter</span>
              <span>482 words · 2 min read · Live</span>
            </div>
          </div>
        </div>
      );

    case "live-editor":
      return (
        <div className="pn-mock pn-mock-single">
          <div className="pn-mock-toolbar">
            <div className="pn-mock-seg">
              <span className="is-on">Live</span>
              <span>Split</span>
              <span>Source</span>
            </div>
            <div className="pn-mock-fmt-strip">
              <span>H▾</span>
              <strong>B</strong>
              <em>I</em>
              <code>&lt;/&gt;</code>
              <span>∑</span>
              <span>⊞</span>
              <span>⌘F</span>
              <span>? Hints</span>
            </div>
          </div>
          <div className="pn-mock-canvas">
            <div className="pn-mock-h2">
              LaTeX Math, Code & Mermaid Diagrams
            </div>
            <div className="pn-mock-math">
              ℒ(θ) = − ∑ᵢ yᵢ log p_θ(xᵢ) + λ ‖θ‖₂²
            </div>
            <div className="pn-mock-code">
              <div className="pn-mock-code-bar">
                <span>python</span>
                <span>Edit · Copy</span>
              </div>
              <pre>
                {`scores = (Q @ K.transpose(-2, -1)) / math.sqrt(d_k)\nattn   = torch.softmax(scores, dim=-1) @ V`}
              </pre>
            </div>
            <div className="pn-mock-mermaid">
              <span className="pn-mock-node">PDF Highlight</span>
              <span className="pn-mock-arrow">→</span>
              <span className="pn-mock-node is-accent">Prism Note</span>
              <span className="pn-mock-arrow">→</span>
              <span className="pn-mock-node">Markdown / PDF</span>
            </div>
          </div>
        </div>
      );

    case "blocks-embeds":
      return (
        <div className="pn-mock pn-mock-single">
          <div className="pn-mock-canvas">
            <div className="pn-mock-block-row">
              <div className="pn-mock-gutter">
                <span>+</span>
                <span>⋮⋮</span>
              </div>
              <div className="pn-mock-block-body">
                <div className="pn-mock-h2" style={{ margin: 0 }}>
                  Notion-Style Block Handles & Drag Reorder
                </div>
                <p className="pn-mock-p">
                  Hover any paragraph, heading, code block, or table to insert,
                  duplicate, copy Markdown, or drag vertically.
                </p>
              </div>
            </div>
            <div className="pn-mock-bookmark">
              <div className="pn-mock-bm-copy">
                <div className="pn-mock-bm-title">
                  arXiv:1706.03762 — Attention Is All You Need
                </div>
                <div className="pn-mock-bm-desc">
                  Rich bookmark card or live sandboxed web/video embed when
                  pasting any URL directly into your note.
                </div>
                <div className="pn-mock-bm-url">arxiv.org/abs/1706.03762</div>
              </div>
              <div className="pn-mock-bm-thumb">arXiv</div>
            </div>
          </div>
        </div>
      );

    case "template-gallery":
      return (
        <div className="pn-mock pn-mock-gallery">
          <div className="pn-mock-gal-head">
            <span>Template Gallery & Manager</span>
            <span className="pn-mock-chip is-accent">+ New Template</span>
          </div>
          <div className="pn-mock-gal-grid">
            <div className="pn-mock-gal-card is-selected">
              <div className="pn-mock-gal-badge">Default · Academic</div>
              <div className="pn-mock-gal-title">Paper Reading Note</div>
              <div className="pn-mock-gal-vars">
                {"{{title}} · {{authors}} · {{year}}"}
              </div>
            </div>
            <div className="pn-mock-gal-card">
              <div className="pn-mock-gal-badge">Synthesis</div>
              <div className="pn-mock-gal-title">Literature Matrix</div>
              <div className="pn-mock-gal-vars">
                {"{{journal}} · {{doi}} · Table"}
              </div>
            </div>
            <div className="pn-mock-gal-card">
              <div className="pn-mock-gal-badge">Study</div>
              <div className="pn-mock-gal-title">Cornell Lecture Notes</div>
              <div className="pn-mock-gal-vars">
                {"{{today}} · Summary · Cues"}
              </div>
            </div>
            <div className="pn-mock-gal-card">
              <div className="pn-mock-gal-badge">Engineering</div>
              <div className="pn-mock-gal-title">Technical RFC & ADR</div>
              <div className="pn-mock-gal-vars">
                {"Mermaid · Checklist · {{cursor}}"}
              </div>
            </div>
          </div>
        </div>
      );

    case "pdf-annotations":
      return (
        <div className="pn-mock pn-mock-split">
          <div className="pn-mock-pdf-pane">
            <div className="pn-mock-pane-label">Zotero PDF Reader · p. 4</div>
            <div className="pn-mock-pdf-line" />
            <div className="pn-mock-pdf-hl is-blink">
              Highlighted finding blinks smoothly on click-to-jump
            </div>
            <div className="pn-mock-pdf-line short" />
            <div className="pn-mock-pdf-area">Area Snapshot (Figure 3)</div>
          </div>
          <div className="pn-mock-note-pane">
            <div className="pn-mock-pane-label">Prism Notes</div>
            <div className="pn-mock-quote is-yellow">
              <p>
                “Multi-head attention jointly attends to information from
                different representation subspaces.”
              </p>
              <span className="pn-mock-cite">
                <span className="pn-mock-swatch" />
                (Vaswani et al., 2017, p. 4) ↗
              </span>
            </div>
            <div className="pn-mock-quote is-blue">
              <p>Figure 3 embedded natively via zotero://note-image/…</p>
              <span className="pn-mock-cite">
                <span className="pn-mock-swatch is-blue" />
                (Vaswani et al., 2017, p. 4) ↗
              </span>
            </div>
          </div>
        </div>
      );

    case "export-sync":
      return (
        <div className="pn-mock pn-mock-export">
          <div className="pn-mock-exp-card">
            <div className="pn-mock-exp-head">Export Note</div>
            <div className="pn-mock-exp-item is-active">
              <strong>Markdown (.md)</strong>
              <span>YAML frontmatter + adjacent assets/ images</span>
            </div>
            <div className="pn-mock-exp-item">
              <strong>HTML Document</strong>
              <span>Self-contained offline web page</span>
            </div>
            <div className="pn-mock-exp-item">
              <strong>PDF Document</strong>
              <span>Print-ready vector PDF with KaTeX & Mermaid</span>
            </div>
          </div>
          <div className="pn-mock-sync-card">
            <div className="pn-mock-exp-head">Lossless Sync Envelope</div>
            <div className="pn-mock-sync-row">
              <span>Standard HTML</span>
              <span>✓ Zotero Mobile & Web</span>
            </div>
            <div className="pn-mock-sync-row">
              <span>Gzip Raw Markdown</span>
              <span>✓ Exact Source Fidelity</span>
            </div>
            <div className="pn-mock-sync-row">
              <span>WebDAV Images</span>
              <span>✓ Native Attachment Sync</span>
            </div>
            <div className="pn-mock-sync-row">
              <span>SHA-256 Conflict Diff</span>
              <span>✓ Zero Data Loss</span>
            </div>
          </div>
        </div>
      );

    case "find-languages":
      return (
        <div className="pn-mock pn-mock-find-lang">
          <div className="pn-mock-findbar">
            <div className="pn-mock-find-row">
              <span className="pn-mock-find-input">
                <span>(Transformer|Attention)</span>
                <span className="pn-mock-find-badge">2 / 7</span>
              </span>
              <span className="pn-mock-find-flag is-on">Aa</span>
              <span className="pn-mock-find-flag">\b</span>
              <span className="pn-mock-find-flag is-on">.*</span>
            </div>
            <div className="pn-mock-find-row">
              <span className="pn-mock-find-input is-muted">[$1]</span>
              <span className="pn-mock-chip">Replace</span>
              <span className="pn-mock-chip is-accent">All</span>
            </div>
          </div>
          <div className="pn-mock-lang-grid">
            {DOC_LOCALES.map((loc, idx) => (
              <div
                key={loc.lang}
                className={`pn-mock-lang-card${idx === 0 ? " is-active" : ""}`}
              >
                <DocFlagIcon lang={loc.lang} width={22} height={15} />
                <span>{loc.label}</span>
              </div>
            ))}
          </div>
        </div>
      );
  }
}
