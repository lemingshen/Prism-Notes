import TurndownService from "turndown";

interface ParsedZoteroItemScope {
  librarySegment: string;
  itemKey: string;
}

interface ParsedZoteroAnnotationLink {
  pdfUri: string;
  pageLabel: string;
  color?: string;
}

function parseZoteroItemUri(
  rawUri: string | undefined,
): ParsedZoteroItemScope | null {
  if (!rawUri || typeof rawUri !== "string") {
    return null;
  }
  const trimmed = rawUri.trim();
  const groupMatch = /\/groups\/(\d+)\/items\/([A-Za-z0-9]+)/i.exec(trimmed);
  if (groupMatch) {
    return {
      librarySegment: `groups/${groupMatch[1]}`,
      itemKey: groupMatch[2],
    };
  }
  const userMatch =
    /\/(?:users\/[^/]+(?:\/[^/]+)?|library)\/items\/([A-Za-z0-9]+)/i.exec(
      trimmed,
    );
  if (userMatch) {
    return {
      librarySegment: "library",
      itemKey: userMatch[1],
    };
  }
  return null;
}

function parseJsonAttr(raw: string | null): Record<string, unknown> | null {
  if (!raw) {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  const candidates: string[] = [];
  try {
    candidates.push(decodeURIComponent(trimmed));
  } catch {
    // Not URI-encoded; try raw directly
  }
  candidates.push(trimmed);
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Try next candidate
    }
  }
  return null;
}

function buildZoteroPdfLinkFromAnnotation(
  rawAttr: string | null,
): ParsedZoteroAnnotationLink | null {
  const data = parseJsonAttr(rawAttr);
  if (!data) {
    return null;
  }

  let scope: ParsedZoteroItemScope | null = null;
  // Zotero note-editor v4+ uses `attachmentURI`; older notes used `uri`
  const rawAttachmentUri =
    typeof data.attachmentURI === "string"
      ? data.attachmentURI
      : typeof data.uri === "string"
        ? data.uri
        : undefined;
  if (rawAttachmentUri) {
    scope = parseZoteroItemUri(rawAttachmentUri);
  }
  if (
    !scope &&
    typeof data.attachmentKey === "string" &&
    /^[A-Za-z0-9]+$/.test(data.attachmentKey)
  ) {
    const groupId =
      typeof data.groupId === "number" && Number.isInteger(data.groupId)
        ? data.groupId
        : null;
    scope = {
      librarySegment: groupId !== null ? `groups/${groupId}` : "library",
      itemKey: data.attachmentKey,
    };
  }
  if (!scope) {
    return null;
  }

  const annotationKey =
    typeof data.annotationKey === "string" &&
    /^[A-Za-z0-9]+$/.test(data.annotationKey)
      ? data.annotationKey
      : undefined;

  const position =
    data.position && typeof data.position === "object"
      ? (data.position as {
          type?: unknown;
          value?: unknown;
          pageIndex?: unknown;
        })
      : null;

  const query = new URLSearchParams();
  let pageLabel: string;
  if (
    position?.type === "FragmentSelector" &&
    typeof position.value === "string" &&
    position.value.trim()
  ) {
    query.set("cfi", position.value.trim());
    pageLabel =
      typeof data.pageLabel === "string" && data.pageLabel.trim()
        ? data.pageLabel.trim()
        : "epub";
  } else if (
    position?.type === "CssSelector" &&
    typeof position.value === "string" &&
    position.value.trim()
  ) {
    query.set("sel", position.value.trim());
    pageLabel =
      typeof data.pageLabel === "string" && data.pageLabel.trim()
        ? data.pageLabel.trim()
        : "snapshot";
  } else {
    const pageFromIndex =
      typeof position?.pageIndex === "number" &&
      Number.isFinite(position.pageIndex) &&
      position.pageIndex >= 0
        ? Math.floor(position.pageIndex) + 1
        : null;

    const rawPageLabel =
      typeof data.pageLabel === "string" ? data.pageLabel.trim() : "";
    const pageFromLabel = /^\d+$/.test(rawPageLabel)
      ? Number.parseInt(rawPageLabel, 10)
      : null;
    const page = pageFromIndex ?? pageFromLabel ?? 1;
    pageLabel = rawPageLabel || String(page);
    query.set("page", String(page));
  }
  if (annotationKey) {
    query.set("annotation", annotationKey);
  }

  const color =
    typeof data.color === "string" &&
    /^#[0-9a-f]{3,8}$/i.test(data.color.trim())
      ? data.color.trim()
      : undefined;

  return {
    pdfUri: `zotero://open-pdf/${scope.librarySegment}/items/${scope.itemKey}?${query.toString()}`,
    pageLabel,
    color,
  };
}

function buildZoteroSelectUrisFromCitation(rawAttr: string | null): string[] {
  const data = parseJsonAttr(rawAttr);
  if (!data || !Array.isArray(data.citationItems)) {
    return [];
  }
  const results: string[] = [];
  for (const entry of data.citationItems) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const uris = (entry as { uris?: unknown }).uris;
    if (!Array.isArray(uris)) {
      continue;
    }
    for (const uri of uris) {
      if (typeof uri !== "string") {
        continue;
      }
      const parsed = parseZoteroItemUri(uri);
      if (parsed) {
        results.push(
          `zotero://select/${parsed.librarySegment}/items/${parsed.itemKey}`,
        );
        break;
      }
    }
  }
  return results;
}

function findNextSiblingElement(node: Node): Element | null {
  let cursor = node.nextSibling;
  while (cursor) {
    if (cursor.nodeType === 3) {
      if ((cursor.textContent ?? "").trim().length > 0) {
        return null;
      }
    } else if (cursor.nodeType === 1) {
      const el = cursor as Element;
      if (el.tagName.toLowerCase() === "br") {
        cursor = cursor.nextSibling;
        continue;
      }
      return el;
    }
    cursor = cursor.nextSibling;
  }
  return null;
}

function findPrevSiblingElement(node: Node): Element | null {
  let cursor = node.previousSibling;
  while (cursor) {
    if (cursor.nodeType === 3) {
      if ((cursor.textContent ?? "").trim().length > 0) {
        return null;
      }
    } else if (cursor.nodeType === 1) {
      const el = cursor as Element;
      if (el.tagName.toLowerCase() === "br") {
        cursor = cursor.previousSibling;
        continue;
      }
      return el;
    }
    cursor = cursor.previousSibling;
  }
  return null;
}

function escapeMarkdownLinkLabel(label: string): string {
  return label.replace(/([[\]])/g, "\\$1");
}

function buildCodeFence(code: string): string {
  let maxTicks = 2;
  const matches = code.match(/`+/g);
  if (matches) {
    for (const run of matches) {
      if (run.length > maxTicks) {
        maxTicks = run.length;
      }
    }
  }
  return "`".repeat(maxTicks + 1);
}

function extractCodeLanguage(codeEl: Element | null, fallback = ""): string {
  if (codeEl) {
    const className = codeEl.getAttribute("class") ?? "";
    const langMatch = /(?:^|\s)language-([A-Za-z0-9_+-]+)/i.exec(className);
    if (langMatch) {
      const lang = langMatch[1].toLowerCase();
      return lang === "text" || lang === "plaintext" ? "" : lang;
    }
  }
  const cleanFallback = fallback.trim().toLowerCase();
  if (
    !cleanFallback ||
    cleanFallback === "text" ||
    cleanFallback === "plaintext"
  ) {
    return "";
  }
  return cleanFallback;
}

function detectCellAlign(
  cell: Element,
): "left" | "center" | "right" | "default" {
  const cls = cell.getAttribute("class") ?? "";
  if (/\bprism-align-center\b/i.test(cls)) {
    return "center";
  }
  if (/\bprism-align-right\b/i.test(cls)) {
    return "right";
  }
  if (/\bprism-align-left\b/i.test(cls)) {
    return "left";
  }

  const alignAttr = (cell.getAttribute("align") ?? "").trim().toLowerCase();
  if (alignAttr === "center" || alignAttr === "right" || alignAttr === "left") {
    return alignAttr;
  }

  const styleAttr = cell.getAttribute("style") ?? "";
  const styleMatch = /text-align\s*:\s*(left|center|right)/i.exec(styleAttr);
  if (styleMatch) {
    return styleMatch[1].toLowerCase() as "left" | "center" | "right";
  }

  return "default";
}

function alignmentSeparator(
  align: "left" | "center" | "right" | "default",
): string {
  switch (align) {
    case "left":
      return ":---";
    case "center":
      return ":---:";
    case "right":
      return "---:";
    default:
      return "---";
  }
}

function escapeTableCell(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .trim()
    .replace(/\|/g, "\\|")
    .replace(/\n+/g, "<br>");
}

function findDirectTaskCheckbox(li: Element): HTMLInputElement | null {
  for (const child of Array.from(li.children)) {
    const tag = child.tagName.toLowerCase();
    if (
      tag === "input" &&
      child.getAttribute("type")?.toLowerCase() === "checkbox"
    ) {
      return child as HTMLInputElement;
    }
    if (tag === "p" || tag === "label") {
      const nested = child.querySelector('input[type="checkbox"]');
      if (nested) {
        return nested as HTMLInputElement;
      }
    }
  }
  return null;
}

function createTurndownService(): TurndownService {
  const service = new TurndownService({
    headingStyle: "atx",
    hr: "---",
    bulletListMarker: "-",
    codeBlockStyle: "fenced",
    fence: "```",
    emDelimiter: "*",
    strongDelimiter: "**",
    linkStyle: "inlined",
  });

  // Never serialize hidden Prism raw metadata blocks, scripts, styles, or code headers
  service.addRule("prismIgnoreHidden", {
    filter(node) {
      if (node.nodeType !== 1) {
        return false;
      }
      const el = node as Element;
      const tag = el.tagName.toLowerCase();
      if (tag === "script" || tag === "style") {
        return true;
      }
      return (
        el.classList.contains("zotero-mdnote-raw") ||
        el.classList.contains("prism-code-copy") ||
        el.classList.contains("prism-code-header")
      );
    },
    replacement() {
      return "";
    },
  });

  // Strip task checkbox elements (emitted by our unified listItem rule)
  service.addRule("prismTaskCheckbox", {
    filter(node) {
      if (node.nodeType !== 1) {
        return false;
      }
      const el = node as Element;
      return (
        el.tagName.toLowerCase() === "input" &&
        el.getAttribute("type")?.toLowerCase() === "checkbox"
      );
    },
    replacement() {
      return "";
    },
  });

  // Prism Notes rendered TOC block -> [TOC]
  service.addRule("prismToc", {
    filter(node) {
      return (
        node.nodeType === 1 &&
        (node as Element).tagName.toLowerCase() === "nav" &&
        (node as Element).classList.contains("prism-toc")
      );
    },
    replacement() {
      return "\n\n[TOC]\n\n";
    },
  });

  // Zotero native math blocks (`<pre class="math">$$...$$</pre>`) & inline math (`<span class="math">$...$</span>`)
  service.addRule("zoteroNativeMathBlock", {
    filter(node) {
      return (
        node.nodeType === 1 &&
        (node as Element).tagName.toLowerCase() === "pre" &&
        (node as Element).classList.contains("math")
      );
    },
    replacement(_content, node) {
      let tex = ((node as Element).textContent ?? "").trim();
      if (tex.startsWith("$$") && tex.endsWith("$$") && tex.length > 4) {
        tex = tex.slice(2, -2).trim();
      }
      return tex ? `\n\n$$\n${tex}\n$$\n\n` : "";
    },
  });

  service.addRule("zoteroNativeMathInline", {
    filter(node) {
      return (
        node.nodeType === 1 &&
        (node as Element).tagName.toLowerCase() === "span" &&
        (node as Element).classList.contains("math")
      );
    },
    replacement(_content, node) {
      let tex = ((node as Element).textContent ?? "").trim();
      if (tex.startsWith("$") && tex.endsWith("$") && tex.length > 2) {
        tex = tex.slice(1, -1).trim();
      }
      return tex ? `$${tex}$` : "";
    },
  });

  // Zotero legacy PDF highlight & underline annotations (`<span class="highlight|underline" data-annotation="...">`)
  service.addRule("zoteroLegacyAnnotationSpan", {
    filter(node) {
      if (node.nodeType !== 1) {
        return false;
      }
      const el = node as Element;
      return (
        el.tagName.toLowerCase() === "span" &&
        el.hasAttribute("data-annotation") &&
        (el.classList.contains("highlight") ||
          el.classList.contains("underline") ||
          !el.classList.contains("citation"))
      );
    },
    replacement(content, node) {
      const el = node as Element;
      const text = content.trim();
      if (!text) {
        return "";
      }
      const parsed = buildZoteroPdfLinkFromAnnotation(
        el.getAttribute("data-annotation"),
      );
      if (!parsed) {
        return text;
      }
      // If immediately followed by a Zotero `.citation` span, that citation rule
      // carries the clickable `zotero://open-pdf/...` link so we don't duplicate it.
      const nextEl = findNextSiblingElement(el);
      if (
        nextEl &&
        nextEl.classList.contains("citation") &&
        nextEl.textContent?.trim()
      ) {
        return text;
      }
      const pageText =
        parsed.pageLabel === "epub" || parsed.pageLabel === "snapshot"
          ? parsed.pageLabel
          : `p. ${parsed.pageLabel}`;
      return `${text} [(${escapeMarkdownLinkLabel(pageText)})](${parsed.pdfUri})`;
    },
  });

  // Zotero legacy citations (`<span class="citation" data-citation="...">`)
  service.addRule("zoteroLegacyCitation", {
    filter(node) {
      if (node.nodeType !== 1) {
        return false;
      }
      const el = node as Element;
      return (
        el.tagName.toLowerCase() === "span" &&
        (el.classList.contains("citation") || el.hasAttribute("data-citation"))
      );
    },
    replacement(content, node) {
      const el = node as Element;
      const label = (content || el.textContent || "")
        .replace(/\s+/g, " ")
        .trim();
      if (!label) {
        return "";
      }
      // Check if paired with an immediately preceding PDF/EPUB/snapshot/image annotation
      const prevEl = findPrevSiblingElement(el);
      if (prevEl && prevEl.hasAttribute("data-annotation")) {
        const annLink = buildZoteroPdfLinkFromAnnotation(
          prevEl.getAttribute("data-annotation"),
        );
        if (annLink) {
          const hasLeadingSpace =
            node.previousSibling?.nodeType === 3 &&
            /\s$/.test(node.previousSibling.textContent ?? "");
          const gap = hasLeadingSpace ? "" : " ";
          return `${gap}[${escapeMarkdownLinkLabel(label)}](${annLink.pdfUri})`;
        }
      }
      // Standalone Zotero citation(s) -> link each cited item via `zotero://select/...`
      const selectUris = buildZoteroSelectUrisFromCitation(
        el.getAttribute("data-citation"),
      );
      if (selectUris.length > 1) {
        let itemLabels = Array.from(el.querySelectorAll(".citation-item"))
          .map((itemEl) => (itemEl.textContent ?? "").trim())
          .filter(Boolean);
        if (itemLabels.length !== selectUris.length) {
          const unwrapped =
            label.startsWith("(") && label.endsWith(")")
              ? label.slice(1, -1)
              : label;
          const splitParts = unwrapped
            .split(/;\s*/)
            .map((s) => s.trim())
            .filter(Boolean);
          if (splitParts.length === selectUris.length) {
            itemLabels = splitParts;
          }
        }
        if (itemLabels.length === selectUris.length) {
          const linked = itemLabels
            .map(
              (itemLabel, idx) =>
                `[${escapeMarkdownLinkLabel(itemLabel)}](${selectUris[idx]})`,
            )
            .join("; ");
          return label.startsWith("(") && label.endsWith(")")
            ? `(${linked})`
            : linked;
        }
      }
      if (selectUris.length > 0) {
        return `[${escapeMarkdownLinkLabel(label)}](${selectUris[0]})`;
      }
      return label;
    },
  });

  // Zotero legacy embedded images & PDF area-selection annotations (`<img data-attachment-key="..." data-annotation="...">`)
  service.addRule("zoteroLegacyImage", {
    filter(node) {
      if (node.nodeType !== 1) {
        return false;
      }
      const el = node as Element;
      return (
        el.tagName.toLowerCase() === "img" &&
        (el.hasAttribute("data-attachment-key") ||
          el.hasAttribute("data-annotation"))
      );
    },
    replacement(_content, node) {
      const el = node as Element;
      const attachmentKey = (
        el.getAttribute("data-attachment-key") ?? ""
      ).trim();
      const rawSrc = (el.getAttribute("src") ?? "").trim();
      const alt = (el.getAttribute("alt") ?? "").trim();
      const resolvedSrc =
        attachmentKey && /^[A-Za-z0-9]+$/.test(attachmentKey)
          ? `zotero://note-image/${attachmentKey}`
          : rawSrc;

      const annLink = buildZoteroPdfLinkFromAnnotation(
        el.getAttribute("data-annotation"),
      );
      const imgMd = resolvedSrc
        ? `![${escapeMarkdownLinkLabel(alt || (annLink ? "Annotation" : "Image"))}](${resolvedSrc})`
        : "";

      if (!annLink) {
        return imgMd;
      }

      const nextEl = findNextSiblingElement(el);
      if (
        nextEl &&
        nextEl.classList.contains("citation") &&
        nextEl.textContent?.trim()
      ) {
        return imgMd;
      }
      const backlink = `[(Figure, p. ${escapeMarkdownLinkLabel(annLink.pageLabel)})](${annLink.pdfUri})`;
      return imgMd ? `${imgMd}\n${backlink}` : backlink;
    },
  });

  // Zotero legacy TinyMCE strikethrough (`<span style="text-decoration: line-through">`) -> `~~...~~`
  service.addRule("zoteroLegacyStrikethroughSpan", {
    filter(node) {
      if (node.nodeType !== 1) {
        return false;
      }
      const el = node as Element;
      if (el.tagName.toLowerCase() !== "span") {
        return false;
      }
      const style = (el.getAttribute("style") ?? "").toLowerCase();
      return /text-decoration\s*:\s*[^;]*line-through/.test(style);
    },
    replacement(content) {
      return content.trim() ? `~~${content}~~` : "";
    },
  });

  // Zotero legacy highlight color spans (`<span style="background-color: ...">`) -> `<mark>`
  service.addRule("zoteroLegacyColorSpan", {
    filter(node) {
      if (node.nodeType !== 1) {
        return false;
      }
      const el = node as Element;
      if (
        el.tagName.toLowerCase() !== "span" ||
        el.hasAttribute("data-annotation") ||
        el.hasAttribute("data-citation") ||
        el.classList.contains("citation") ||
        el.classList.contains("math") ||
        el.closest("[data-annotation]") !== null
      ) {
        return false;
      }
      const style = (el.getAttribute("style") ?? "").toLowerCase();
      return (
        style.includes("background-color") || /(?:^|;)\s*color\s*:/i.test(style)
      );
    },
    replacement(content, node) {
      if (!content.trim()) {
        return "";
      }
      const el = node as Element;
      const style = (el.getAttribute("style") ?? "").trim();
      if (
        /background-color\s*:/i.test(style) &&
        !/(?:^|;)\s*color\s*:/i.test(style)
      ) {
        return `<mark>${content}</mark>`;
      }
      const safeColor = /(?:^|;)\s*(color\s*:\s*[^;]+)/i
        .exec(style)?.[1]
        ?.trim();
      const safeBg = /(?:^|;)\s*(background-color\s*:\s*[^;]+)/i
        .exec(style)?.[1]
        ?.trim();
      const parts = [safeColor, safeBg].filter(Boolean).join("; ");
      return parts
        ? `<span style="${parts.replace(/"/g, "&quot;")}">${content}</span>`
        : content;
    },
  });

  // Prism Notes inert KaTeX math slots -> $...$ / $$...$$
  service.addRule("prismMathSlot", {
    filter(node) {
      return (
        node.nodeType === 1 &&
        (node as Element).classList.contains("prism-math-slot")
      );
    },
    replacement(_content, node) {
      const el = node as Element;
      const mode = el.getAttribute("data-math-mode");
      const tex = (el.textContent ?? "").trim();
      if (!tex) {
        return "";
      }
      if (mode === "display") {
        return `\n\n$$\n${tex}\n$$\n\n`;
      }
      return `$${tex}$`;
    },
  });

  // Rendered KaTeX HTML (if pasted or serialized with MathML TeX annotation)
  service.addRule("renderedKatex", {
    filter(node) {
      if (node.nodeType !== 1) {
        return false;
      }
      const el = node as Element;
      if (
        el.classList.contains("katex-display") ||
        (el.classList.contains("katex") && !el.closest(".katex-display"))
      ) {
        return (
          el.querySelector('annotation[encoding="application/x-tex"]') !== null
        );
      }
      return false;
    },
    replacement(_content, node) {
      const el = node as Element;
      const annotation = el.querySelector(
        'annotation[encoding="application/x-tex"]',
      );
      const tex = (annotation?.textContent ?? "").trim();
      if (!tex) {
        return "";
      }
      if (el.classList.contains("katex-display")) {
        return `\n\n$$\n${tex}\n$$\n\n`;
      }
      return `$${tex}$`;
    },
  });

  // Prism Notes diagram slots -> ```mermaid / ```flow / ```seq
  service.addRule("prismDiagramSlot", {
    filter(node) {
      return (
        node.nodeType === 1 &&
        (node as Element).classList.contains("prism-diagram-slot")
      );
    },
    replacement(_content, node) {
      const el = node as Element;
      const kind = el.getAttribute("data-diagram-kind") || "mermaid";
      const codeEl = el.querySelector("code") ?? el;
      const src = (codeEl.textContent ?? "").replace(/\r\n?/g, "\n").trim();
      const fence = buildCodeFence(src);
      return `\n\n${fence}${kind}\n${src}\n${fence}\n\n`;
    },
  });

  // Prism Notes fenced code blocks (strips .prism-code-header & Copy button cleanly)
  service.addRule("prismCodeBlock", {
    filter(node) {
      return (
        node.nodeType === 1 &&
        (node as Element).classList.contains("prism-code-block")
      );
    },
    replacement(_content, node) {
      const el = node as Element;
      const codeEl = el.querySelector("pre code") ?? el.querySelector("code");
      const langHeader =
        el.querySelector(".prism-code-lang")?.textContent ?? "";
      const lang = extractCodeLanguage(codeEl, langHeader);
      const rawCode = (codeEl?.textContent ?? "")
        .replace(/\r\n?/g, "\n")
        .replace(/\n$/, "");
      const fence = buildCodeFence(rawCode);
      return `\n\n${fence}${lang}\n${rawCode}\n${fence}\n\n`;
    },
  });

  // Generic <pre><code> blocks (from native Zotero editor or legacy HTML notes)
  service.addRule("genericPreCode", {
    filter(node) {
      if (node.nodeType !== 1) {
        return false;
      }
      const el = node as Element;
      if (el.tagName.toLowerCase() !== "pre" || el.classList.contains("math")) {
        return false;
      }
      return !el.closest(".prism-code-block, .prism-diagram-slot");
    },
    replacement(_content, node) {
      const el = node as Element;
      const codeEl = el.querySelector("code");
      const lang = extractCodeLanguage(codeEl);
      const rawCode = ((codeEl ?? el).textContent ?? "")
        .replace(/\r\n?/g, "\n")
        .replace(/\n$/, "");
      const fence = buildCodeFence(rawCode);
      return `\n\n${fence}${lang}\n${rawCode}\n${fence}\n\n`;
    },
  });

  // Unwrap responsive table wrappers
  service.addRule("prismTableWrap", {
    filter(node) {
      return (
        node.nodeType === 1 &&
        (node as Element).classList.contains("prism-table-wrap")
      );
    },
    replacement(content) {
      return `\n\n${content.trim()}\n\n`;
    },
  });

  // GFM tables preserving column alignment (prism-align-* / align / text-align),
  // falling back to clean HTML `<table>` when legacy tables use `colspan`/`rowspan`
  service.addRule("gfmTable", {
    filter: "table",
    replacement(_content, node) {
      const table = node as HTMLTableElement;
      const allRows = Array.from(table.querySelectorAll("tr")).filter(
        (tr) => tr.closest("table") === table,
      );
      if (allRows.length === 0) {
        return "";
      }

      const hasMergedCells = allRows.some((tr) =>
        Array.from(tr.children).some((cell) => {
          const cs = Number.parseInt(cell.getAttribute("colspan") ?? "1", 10);
          const rs = Number.parseInt(cell.getAttribute("rowspan") ?? "1", 10);
          return cs > 1 || rs > 1;
        }),
      );
      if (hasMergedCells) {
        return `\n\n${table.outerHTML}\n\n`;
      }

      const matrix: string[][] = [];
      let colCount = 0;
      const alignments: Array<"left" | "center" | "right" | "default"> = [];

      allRows.forEach((tr, rowIdx) => {
        const cells = Array.from(tr.children).filter((c) => {
          const tag = c.tagName.toLowerCase();
          return tag === "th" || tag === "td";
        });
        colCount = Math.max(colCount, cells.length);

        const rowTexts = cells.map((cell, colIdx) => {
          if (
            rowIdx === 0 ||
            alignments[colIdx] === undefined ||
            alignments[colIdx] === "default"
          ) {
            const align = detectCellAlign(cell);
            if (align !== "default" || alignments[colIdx] === undefined) {
              alignments[colIdx] = align;
            }
          }
          const cellMd = service.turndown(cell as HTMLElement);
          return escapeTableCell(cellMd);
        });
        matrix.push(rowTexts);
      });

      if (colCount === 0) {
        return "";
      }

      const normalizeRow = (row: string[]): string[] => {
        const padded = row.slice();
        while (padded.length < colCount) {
          padded.push("");
        }
        return padded;
      };

      const headerRow = normalizeRow(matrix[0]);
      const sepRow = Array.from({ length: colCount }, (_, i) =>
        alignmentSeparator(alignments[i] ?? "default"),
      );
      const bodyRows = matrix.slice(1).map(normalizeRow);

      const lines = [
        `| ${headerRow.join(" | ")} |`,
        `| ${sepRow.join(" | ")} |`,
        ...bodyRows.map((row) => `| ${row.join(" | ")} |`),
      ];
      return `\n\n${lines.join("\n")}\n\n`;
    },
  });

  // GFM strikethrough (`<del>`, `<s>`, `<strike>`)
  service.addRule("gfmStrikethrough", {
    filter(node) {
      if (node.nodeType !== 1) {
        return false;
      }
      const tag = (node as Element).tagName.toLowerCase();
      return tag === "del" || tag === "s" || tag === "strike";
    },
    replacement(content) {
      if (!content.trim()) {
        return "";
      }
      return `~~${content}~~`;
    },
  });

  // Clean idiomatic Markdown lists & GFM task lists (`- `, `1. `, `- [x] `, `- [ ] `)
  service.addRule("gfmListItem", {
    filter: "li",
    replacement(content, node, options) {
      const li = node as Element;
      const checkbox = findDirectTaskCheckbox(li);

      let cleaned = content
        .replace(/^\n+/, "")
        .replace(/\n+$/, "")
        .replace(/\n(?=[^\n])/g, "\n  ");

      let prefix = `${options.bulletListMarker ?? "-"} `;
      if (checkbox) {
        const checked = Boolean(
          checkbox.checked || checkbox.hasAttribute("checked"),
        );
        prefix = checked ? "- [x] " : "- [ ] ";
        cleaned = cleaned.replace(/^[ \t]+/, "");
      } else {
        const parent = node.parentNode as Element | null;
        if (parent && parent.tagName?.toLowerCase() === "ol") {
          const startAttr = parent.getAttribute("start");
          const start = startAttr ? Number.parseInt(startAttr, 10) : 1;
          const siblings = Array.from(parent.children).filter(
            (c) => c.tagName.toLowerCase() === "li",
          );
          const index = Math.max(0, siblings.indexOf(li));
          prefix = `${(Number.isFinite(start) ? start : 1) + index}. `;
        }
      }

      const trailingNewline = node.nextSibling ? "\n" : "";
      return `${prefix}${cleaned}${trailingNewline}`;
    },
  });

  // Preserve embedded iframes (`<iframe src="..."></iframe>`) cleanly across HTML sync
  service.addRule("preservedIframe", {
    filter: "iframe",
    replacement(_content, node) {
      const el = node as Element;
      const src = (el.getAttribute("src") ?? "").trim();
      if (!src) {
        return "";
      }
      const attrs: string[] = [`src="${src.replace(/"/g, "&quot;")}"`];
      for (const name of ["title", "width", "height", "allow"]) {
        const val = el.getAttribute(name);
        if (val) {
          attrs.push(`${name}="${val.replace(/"/g, "&quot;")}"`);
        }
      }
      if (el.hasAttribute("allowfullscreen")) {
        attrs.push("allowfullscreen");
      }
      return `\n\n<iframe ${attrs.join(" ")}></iframe>\n\n`;
    },
  });

  // Preserve `<video>` and `<audio>` media elements cleanly
  service.addRule("preservedMedia", {
    filter(node) {
      if (node.nodeType !== 1) {
        return false;
      }
      const tag = (node as Element).tagName.toLowerCase();
      return tag === "video" || tag === "audio";
    },
    replacement(_content, node) {
      const el = node as Element;
      const tag = el.tagName.toLowerCase();
      const attrs: string[] = [];
      for (const name of ["src", "poster", "width", "height"]) {
        const val = el.getAttribute(name);
        if (val) {
          attrs.push(`${name}="${val.replace(/"/g, "&quot;")}"`);
        }
      }
      attrs.push("controls");
      const sources = Array.from(el.querySelectorAll("source"))
        .map((s) => {
          const sSrc = s.getAttribute("src");
          if (!sSrc) {
            return "";
          }
          const sType = s.getAttribute("type");
          return sType
            ? `<source src="${sSrc.replace(/"/g, "&quot;")}" type="${sType.replace(/"/g, "&quot;")}" />`
            : `<source src="${sSrc.replace(/"/g, "&quot;")}" />`;
        })
        .filter(Boolean)
        .join("\n  ");
      if (sources) {
        return `\n\n<${tag} ${attrs.join(" ")}>\n  ${sources}\n</${tag}>\n\n`;
      }
      return `\n\n<${tag} ${attrs.join(" ")}></${tag}>\n\n`;
    },
  });

  // Preserve `<details>` + `<summary>` disclosure blocks cleanly
  service.addRule("preservedDetails", {
    filter: "details",
    replacement(_content, node) {
      const el = node as Element;
      const openAttr = el.hasAttribute("open") ? " open" : "";
      const summaryEl = el.querySelector(":scope > summary");
      const summaryText = (summaryEl?.textContent ?? "Details").trim();
      const clone = el.cloneNode(true) as Element;
      clone.querySelector(":scope > summary")?.remove();
      const innerMd = service.turndown(clone as HTMLElement).trim();
      return `\n\n<details${openAttr}>\n<summary>${summaryText}</summary>\n\n${innerMd}\n\n</details>\n\n`;
    },
  });

  // Preserve Notion-style Bookmark cards verbatim as clean HTML blocks
  service.addRule("prismBookmarkCard", {
    filter(node) {
      return (
        node.nodeType === 1 &&
        (node as Element).tagName.toLowerCase() === "div" &&
        (node as Element).classList.contains("prism-bookmark")
      );
    },
    replacement(_content, node) {
      return `\n\n${(node as Element).outerHTML}\n\n`;
    },
  });

  // Preserve Notion-style inline Link Mentions verbatim
  service.addRule("prismLinkMention", {
    filter(node) {
      return (
        node.nodeType === 1 &&
        (node as Element).tagName.toLowerCase() === "a" &&
        (node as Element).classList.contains("prism-link-mention")
      );
    },
    replacement(_content, node) {
      return (node as Element).outerHTML;
    },
  });

  // Preserve `<figure>` + `<figcaption>` blocks cleanly
  service.addRule("preservedFigure", {
    filter: "figure",
    replacement(_content, node) {
      const el = node as Element;
      const captionEl = el.querySelector("figcaption");
      const clone = el.cloneNode(true) as Element;
      clone.querySelector("figcaption")?.remove();
      const innerMd = service.turndown(clone as HTMLElement).trim();
      const captionMd = captionEl
        ? service.turndown(captionEl as HTMLElement).trim()
        : "";
      if (captionMd) {
        return `\n\n<figure>\n\n${innerMd}\n\n<figcaption>${captionMd}</figcaption>\n</figure>\n\n`;
      }
      return `\n\n${innerMd}\n\n`;
    },
  });

  // Preserve academic inline HTML semantics (`sub`, `sup`, `mark`, `kbd`, `u`, `small`, `ins`, `abbr`, `ruby`, `progress`, `meter`)
  service.addRule("academicInlineHtml", {
    filter(node) {
      if (node.nodeType !== 1) {
        return false;
      }
      const tag = (node as Element).tagName.toLowerCase();
      return (
        tag === "sub" ||
        tag === "sup" ||
        tag === "mark" ||
        tag === "kbd" ||
        tag === "u" ||
        tag === "small" ||
        tag === "ins" ||
        tag === "abbr" ||
        tag === "ruby" ||
        tag === "progress" ||
        tag === "meter"
      );
    },
    replacement(content, node) {
      const el = node as Element;
      const tag = el.tagName.toLowerCase();
      if (tag === "progress" || tag === "meter") {
        const attrs = ["value", "max", "min", "low", "high", "optimum"]
          .map((a) => {
            const v = el.getAttribute(a);
            return v !== null ? `${a}="${v.replace(/"/g, "&quot;")}"` : "";
          })
          .filter(Boolean)
          .join(" ");
        return attrs ? `<${tag} ${attrs}>${content}</${tag}>` : "";
      }
      if (tag === "ruby") {
        return el.outerHTML;
      }
      if (!content) {
        return "";
      }
      if (tag === "abbr") {
        const title = el.getAttribute("title");
        return title
          ? `<abbr title="${title.replace(/"/g, "&quot;")}">${content}</abbr>`
          : `<abbr>${content}</abbr>`;
      }
      return `<${tag}>${content}</${tag}>`;
    },
  });

  return service;
}

const turndownInstance = createTurndownService();

/**
 * Converts Zotero note HTML (either a legacy HTML note or an externally-edited
 * `.zotero-mdnote-body`) into clean, GFM-compliant Markdown.
 */
export function htmlToMarkdown(source: string | Element): string {
  if (typeof source === "string") {
    if (!source.trim()) {
      return "";
    }
    const parser = new DOMParser();
    const doc = parser.parseFromString(source, "text/html");
    const md = turndownInstance.turndown(doc.body);
    return md.replace(/\n{3,}/g, "\n\n").trim();
  }

  const md = turndownInstance.turndown(source as HTMLElement);
  return md.replace(/\n{3,}/g, "\n\n").trim();
}
