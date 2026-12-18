import { escapeHtml } from "./highlighter";

function shortHash(source: string): string {
  let hash = 2166136261;
  for (let i = 0; i < source.length; i += 1) {
    hash ^= source.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function measureTextWidth(text: string, fontSize = 13): number {
  let units = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    units += cp > 0x2e7f ? 1.75 : 1;
  }
  return Math.ceil(units * (fontSize * 0.56));
}

function unquote(raw: string): string {
  const t = raw.trim();
  if (
    (t.startsWith('"') && t.endsWith('"')) ||
    (t.startsWith("'") && t.endsWith("'"))
  ) {
    return t.slice(1, -1).trim();
  }
  return t;
}

function splitLabelLines(label: string): string[] {
  return label
    .split(/<br\s*\/?>|\\n/i)
    .map((s) => s.trim())
    .filter((s, idx, arr) => s.length > 0 || arr.length === 1);
}

function renderMultilineSvgText(
  x: number,
  centerY: number,
  label: string,
  cls: string,
  lineHeight = 16,
): string {
  const lines = splitLabelLines(label);
  if (lines.length <= 1) {
    return `<text x="${x}" y="${centerY + 4.5}" text-anchor="middle" class="${cls}">${escapeHtml(lines[0] ?? "")}</text>`;
  }
  const startY = centerY - ((lines.length - 1) * lineHeight) / 2 + 4.5;
  return lines
    .map(
      (line, idx) =>
        `<text x="${x}" y="${startY + idx * lineHeight}" text-anchor="middle" class="${cls}">${escapeHtml(line)}</text>`,
    )
    .join("");
}

// ---------------------------------------------------------------------------
// 1. Mermaid Flowchart (`graph TD/LR/TB/RL/BT` | `flowchart ...`)
// ---------------------------------------------------------------------------

type MermaidFlowShape =
  | "rect"
  | "round"
  | "stadium"
  | "diamond"
  | "circle"
  | "subroutine"
  | "cylinder"
  | "parallelogram";

interface MermaidFlowNode {
  id: string;
  label: string;
  shape: MermaidFlowShape;
  subgraph?: string;
  width: number;
  height: number;
  x: number;
  y: number;
}

interface MermaidFlowEdge {
  from: string;
  to: string;
  label?: string;
  style: "solid" | "dashed" | "thick";
  arrow: boolean;
}

interface MermaidSubgraph {
  id: string;
  title: string;
  nodeIds: string[];
}

function parseFlowNodeToken(rawToken: string): {
  id: string;
  label?: string;
  shape?: MermaidFlowShape;
} | null {
  const token = rawToken.trim();
  if (!token) {
    return null;
  }

  // Match shapes in descending delimiter specificity
  const patterns: Array<{ regex: RegExp; shape: MermaidFlowShape }> = [
    { regex: /^([A-Za-z0-9_.-]+)\(\[([\s\S]+)\]\)$/, shape: "stadium" },
    { regex: /^([A-Za-z0-9_.-]+)\(\(([\s\S]+)\)\)$/, shape: "circle" },
    { regex: /^([A-Za-z0-9_.-]+)\[\[([\s\S]+)\]\]$/, shape: "subroutine" },
    { regex: /^([A-Za-z0-9_.-]+)\[\(([\s\S]+)\)\]$/, shape: "cylinder" },
    { regex: /^([A-Za-z0-9_.-]+)\[\/([\s\S]+)\/\]$/, shape: "parallelogram" },
    { regex: /^([A-Za-z0-9_.-]+)\{([\s\S]+)\}$/, shape: "diamond" },
    { regex: /^([A-Za-z0-9_.-]+)\(([\s\S]+)\)$/, shape: "round" },
    { regex: /^([A-Za-z0-9_.-]+)\[([\s\S]+)\]$/, shape: "rect" },
    { regex: /^([A-Za-z0-9_.-]+)$/, shape: "rect" },
  ];

  for (const { regex, shape } of patterns) {
    const match = regex.exec(token);
    if (match) {
      return {
        id: match[1],
        label: match[2] !== undefined ? unquote(match[2]) : undefined,
        shape: match[2] !== undefined ? shape : undefined,
      };
    }
  }
  return null;
}

const FLOW_EDGE_REGEX =
  /(-->|--->|---|\.\.->|-\.->|-\.-|==>|===)(?:\|([^|]*)\|)?/;
const FLOW_INLINE_LABEL_EDGE_REGEX =
  /^(.+?)\s+(?:--\s+(.+?)\s+-->|-\.\s+(.+?)\s+\.->|==\s+(.+?)\s+==>)\s+(.+)$/;

function renderMermaidFlowchart(
  headerLine: string,
  bodyLines: string[],
  source: string,
): string {
  const dirMatch = /^(?:graph|flowchart)\s+(TD|TB|BT|LR|RL)\b/i.exec(
    headerLine,
  );
  const rawDir = (dirMatch?.[1] ?? "TD").toUpperCase();
  const isHorizontal = rawDir === "LR" || rawDir === "RL";
  const isReversed = rawDir === "RL" || rawDir === "BT";

  const nodeMap = new Map<string, MermaidFlowNode>();
  const nodeOrder: string[] = [];
  const edges: MermaidFlowEdge[] = [];
  const subgraphs: MermaidSubgraph[] = [];
  let activeSubgraph: MermaidSubgraph | null = null;

  const upsertNode = (
    id: string,
    label?: string,
    shape?: MermaidFlowShape,
  ): void => {
    const existing = nodeMap.get(id);
    const nextLabel = label ?? existing?.label ?? id;
    const nextShape = shape ?? existing?.shape ?? "rect";
    const lines = splitLabelLines(nextLabel);
    const maxLineW = Math.max(...lines.map((l) => measureTextWidth(l, 13)), 32);
    const isDiamond = nextShape === "diamond";
    const isCircle = nextShape === "circle";
    const width = isCircle
      ? Math.max(58, maxLineW + 24)
      : Math.max(isDiamond ? 128 : 104, maxLineW + (isDiamond ? 50 : 34));
    const height = isCircle
      ? width
      : Math.max(
          isDiamond ? 62 : 40,
          lines.length * 16 + (isDiamond ? 32 : 20),
        );

    if (!existing) {
      nodeOrder.push(id);
    }
    nodeMap.set(id, {
      id,
      label: nextLabel,
      shape: nextShape,
      subgraph: existing?.subgraph ?? activeSubgraph?.id,
      width,
      height,
      x: 0,
      y: 0,
    });
    if (activeSubgraph && !activeSubgraph.nodeIds.includes(id)) {
      activeSubgraph.nodeIds.push(id);
    }
  };

  for (const rawLine of bodyLines) {
    const line = rawLine.replace(/%%.*$/, "").trim().replace(/;$/, "").trim();
    if (!line) {
      continue;
    }

    // Ignore styling directives cleanly without failing
    if (/^(?:style|classDef|class|linkStyle|click|direction)\b/i.test(line)) {
      continue;
    }

    const subMatch =
      /^subgraph\s+(?:([A-Za-z0-9_.-]+)\s*\[([^\]]+)\]|(.+))$/i.exec(line);
    if (subMatch) {
      const id = (subMatch[1] ?? `sg-${subgraphs.length}`).trim();
      const title = unquote(subMatch[2] ?? subMatch[3] ?? id);
      activeSubgraph = { id, title, nodeIds: [] };
      subgraphs.push(activeSubgraph);
      continue;
    }
    if (/^end$/i.test(line)) {
      activeSubgraph = null;
      continue;
    }

    // Inline labeled edge (`A -- Yes --> B`, `A -. msg .-> B`, `A == fast ==> B`)
    const inlineMatch = FLOW_INLINE_LABEL_EDGE_REGEX.exec(line);
    if (inlineMatch) {
      const leftList = inlineMatch[1].split("&").map((s) => s.trim());
      const edgeLabel = (
        inlineMatch[2] ??
        inlineMatch[3] ??
        inlineMatch[4] ??
        ""
      ).trim();
      const rightList = inlineMatch[5].split("&").map((s) => s.trim());
      const style: MermaidFlowEdge["style"] = inlineMatch[3]
        ? "dashed"
        : inlineMatch[4]
          ? "thick"
          : "solid";
      for (const lTok of leftList) {
        const src = parseFlowNodeToken(lTok);
        if (!src) {
          continue;
        }
        upsertNode(src.id, src.label, src.shape);
        for (const rTok of rightList) {
          const dst = parseFlowNodeToken(rTok);
          if (!dst) {
            continue;
          }
          upsertNode(dst.id, dst.label, dst.shape);
          edges.push({
            from: src.id,
            to: dst.id,
            label: edgeLabel || undefined,
            style,
            arrow: true,
          });
        }
      }
      continue;
    }

    // Chained or standard edges (`A[Start] -->|Yes| B{Check} --> C[Done]`)
    if (FLOW_EDGE_REGEX.test(line)) {
      const segments: Array<{
        nodePart: string;
        op?: string;
        label?: string;
      }> = [];
      let remaining = line;
      while (remaining.length > 0) {
        const m = FLOW_EDGE_REGEX.exec(remaining);
        if (!m || m.index === undefined) {
          segments.push({ nodePart: remaining.trim() });
          break;
        }
        segments.push({
          nodePart: remaining.slice(0, m.index).trim(),
          op: m[1],
          label: m[2]?.trim(),
        });
        remaining = remaining.slice(m.index + m[0].length).trim();
      }

      for (let i = 0; i < segments.length - 1; i += 1) {
        const leftItems = segments[i].nodePart.split("&").map((s) => s.trim());
        const rightItems = segments[i + 1].nodePart
          .split("&")
          .map((s) => s.trim());
        const op = segments[i].op ?? "-->";
        const style: MermaidFlowEdge["style"] = op.includes(".")
          ? "dashed"
          : op.includes("=")
            ? "thick"
            : "solid";
        const arrow = op.endsWith(">");
        const label = segments[i].label || undefined;

        for (const lTok of leftItems) {
          const src = parseFlowNodeToken(lTok);
          if (!src) {
            continue;
          }
          upsertNode(src.id, src.label, src.shape);
          for (const rTok of rightItems) {
            const dst = parseFlowNodeToken(rTok);
            if (!dst) {
              continue;
            }
            upsertNode(dst.id, dst.label, dst.shape);
            edges.push({
              from: src.id,
              to: dst.id,
              label,
              style,
              arrow,
            });
          }
        }
      }
      continue;
    }

    // Standalone node declaration
    const single = parseFlowNodeToken(line);
    if (single) {
      upsertNode(single.id, single.label, single.shape);
    }
  }

  const nodes = nodeOrder
    .map((id) => nodeMap.get(id))
    .filter((n): n is MermaidFlowNode => Boolean(n));

  if (nodes.length === 0) {
    return `<div class="prism-diagram-error">Invalid or empty Mermaid flowchart diagram</div>`;
  }

  // BFS level assignment from root nodes (in-degree 0)
  const inDegree = new Map<string, number>();
  for (const n of nodes) {
    inDegree.set(n.id, 0);
  }
  for (const e of edges) {
    if (e.from !== e.to) {
      inDegree.set(e.to, (inDegree.get(e.to) ?? 0) + 1);
    }
  }

  const roots = nodes.filter((n) => (inDegree.get(n.id) ?? 0) === 0);
  const levels = new Map<string, number>();
  const queue: string[] = (roots.length > 0 ? roots : [nodes[0]]).map(
    (n) => n.id,
  );
  queue.forEach((id) => levels.set(id, 0));

  while (queue.length > 0) {
    const curr = queue.shift()!;
    const lvl = levels.get(curr) ?? 0;
    for (const e of edges) {
      if (e.from === curr && !levels.has(e.to)) {
        levels.set(e.to, lvl + 1);
        queue.push(e.to);
      }
    }
  }
  for (const n of nodes) {
    if (!levels.has(n.id)) {
      levels.set(n.id, levels.size);
    }
  }

  const groups = new Map<number, MermaidFlowNode[]>();
  for (const n of nodes) {
    const lvl = levels.get(n.id) ?? 0;
    const list = groups.get(lvl) ?? [];
    list.push(n);
    groups.set(lvl, list);
  }

  const sortedLevels = Array.from(groups.keys()).sort((a, b) =>
    isReversed ? b - a : a - b,
  );

  const padX = 44;
  const padY = 34;
  const gapCross = 38;
  const gapMain = 52;
  const hasBackEdge = edges.some((e) => {
    const sl = levels.get(e.from) ?? 0;
    const dl = levels.get(e.to) ?? 0;
    return isReversed ? dl >= sl : dl <= sl;
  });

  let svgWidth: number;
  let svgHeight: number;
  let backLaneBase: number;

  if (!isHorizontal) {
    let maxRowW = 0;
    for (const lvl of sortedLevels) {
      const row = groups.get(lvl) ?? [];
      const rowW =
        row.reduce((s, n) => s + n.width, 0) +
        Math.max(0, row.length - 1) * gapCross;
      maxRowW = Math.max(maxRowW, rowW);
    }
    const backMargin = hasBackEdge ? 64 : 0;
    svgWidth = Math.max(300, maxRowW + padX * 2 + backMargin);
    backLaneBase = padX + maxRowW + 26;
    const centerX = padX + maxRowW / 2;

    let currY = padY;
    for (const lvl of sortedLevels) {
      const row = groups.get(lvl) ?? [];
      const rowW =
        row.reduce((s, n) => s + n.width, 0) +
        Math.max(0, row.length - 1) * gapCross;
      const rowH = Math.max(...row.map((n) => n.height));
      let currX = centerX - rowW / 2;
      for (const n of row) {
        n.x = currX + n.width / 2;
        n.y = currY + rowH / 2;
        currX += n.width + gapCross;
      }
      currY += rowH + gapMain;
    }
    svgHeight = Math.max(120, currY - gapMain + padY);
  } else {
    let maxColH = 0;
    for (const lvl of sortedLevels) {
      const col = groups.get(lvl) ?? [];
      const colH =
        col.reduce((s, n) => s + n.height, 0) +
        Math.max(0, col.length - 1) * gapCross;
      maxColH = Math.max(maxColH, colH);
    }
    const backMargin = hasBackEdge ? 52 : 0;
    svgHeight = Math.max(150, maxColH + padY * 2 + backMargin);
    backLaneBase = padY + maxColH + 26;
    const centerY = padY + maxColH / 2;

    let currX = padX;
    for (const lvl of sortedLevels) {
      const col = groups.get(lvl) ?? [];
      const colH =
        col.reduce((s, n) => s + n.height, 0) +
        Math.max(0, col.length - 1) * gapCross;
      const colW = Math.max(...col.map((n) => n.width));
      let currY = centerY - colH / 2;
      for (const n of col) {
        n.x = currX + colW / 2;
        n.y = currY + n.height / 2;
        currY += n.height + gapCross;
      }
      currX += colW + gapMain;
    }
    svgWidth = Math.max(300, currX - gapMain + padX);
  }

  const arrowId = `prism-mmd-flow-${shortHash(source)}`;
  const parts: string[] = [];
  parts.push(
    `<svg class="prism-diagram-svg prism-mermaid-svg prism-mermaid-flow-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${svgWidth} ${svgHeight}" width="${svgWidth}" height="${svgHeight}" role="img" aria-label="Mermaid Flowchart">`,
  );
  parts.push(
    `<defs><marker id="${arrowId}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" class="prism-diag-arrow-head" /></marker></defs>`,
  );

  // Draw subgraphs behind edges & nodes
  for (const sg of subgraphs) {
    const members = sg.nodeIds
      .map((id) => nodeMap.get(id))
      .filter((n): n is MermaidFlowNode => Boolean(n));
    if (members.length === 0) {
      continue;
    }
    const minX = Math.min(...members.map((n) => n.x - n.width / 2)) - 14;
    const maxX = Math.max(...members.map((n) => n.x + n.width / 2)) + 14;
    const minY = Math.min(...members.map((n) => n.y - n.height / 2)) - 24;
    const maxY = Math.max(...members.map((n) => n.y + n.height / 2)) + 14;
    parts.push(
      `<rect x="${minX}" y="${minY}" width="${maxX - minX}" height="${maxY - minY}" rx="8" class="prism-diag-subgraph" />`,
    );
    parts.push(
      `<text x="${minX + 10}" y="${minY + 15}" class="prism-diag-subgraph-title">${escapeHtml(sg.title)}</text>`,
    );
  }

  // Draw edges
  let backSlot = 0;
  for (const edge of edges) {
    const src = nodeMap.get(edge.from);
    const dst = nodeMap.get(edge.to);
    if (!src || !dst) {
      continue;
    }
    const edgeCls =
      edge.style === "dashed"
        ? "prism-diag-edge prism-diag-edge-dashed"
        : edge.style === "thick"
          ? "prism-diag-edge prism-diag-edge-thick"
          : "prism-diag-edge";
    const markerAttr = edge.arrow ? ` marker-end="url(#${arrowId})"` : "";
    const sl = levels.get(src.id) ?? 0;
    const dl = levels.get(dst.id) ?? 0;
    const isForward = isReversed ? dl < sl : dl > sl;

    if (!isHorizontal) {
      if (isForward) {
        const x1 = src.x;
        const y1 = src.y + src.height / 2;
        const x2 = dst.x;
        const y2 = dst.y - dst.height / 2;
        const midY = (y1 + y2) / 2;
        const d =
          Math.abs(x1 - x2) < 1
            ? `M ${x1} ${y1} L ${x2} ${y2}`
            : `M ${x1} ${y1} L ${x1} ${midY} L ${x2} ${midY} L ${x2} ${y2}`;
        parts.push(`<path d="${d}" class="${edgeCls}"${markerAttr} />`);
        if (edge.label) {
          parts.push(
            `<text x="${(x1 + x2) / 2 + 8}" y="${midY - 4}" class="prism-diag-edge-label">${escapeHtml(edge.label)}</text>`,
          );
        }
      } else {
        const laneX = backLaneBase + backSlot * 22;
        backSlot += 1;
        const x1 = src.x + src.width / 2;
        const y1 = src.y;
        const x2 = dst.x + dst.width / 2;
        const y2 = dst.y;
        const d = `M ${x1} ${y1} L ${laneX} ${y1} L ${laneX} ${y2} L ${x2} ${y2}`;
        parts.push(`<path d="${d}" class="${edgeCls}"${markerAttr} />`);
        if (edge.label) {
          parts.push(
            `<text x="${x1 + 10}" y="${y1 - 6}" class="prism-diag-edge-label">${escapeHtml(edge.label)}</text>`,
          );
        }
      }
    } else if (isForward) {
      const x1 = src.x + src.width / 2;
      const y1 = src.y;
      const x2 = dst.x - dst.width / 2;
      const y2 = dst.y;
      const midX = (x1 + x2) / 2;
      const d =
        Math.abs(y1 - y2) < 1
          ? `M ${x1} ${y1} L ${x2} ${y2}`
          : `M ${x1} ${y1} L ${midX} ${y1} L ${midX} ${y2} L ${x2} ${y2}`;
      parts.push(`<path d="${d}" class="${edgeCls}"${markerAttr} />`);
      if (edge.label) {
        parts.push(
          `<text x="${midX}" y="${(y1 + y2) / 2 - 6}" text-anchor="middle" class="prism-diag-edge-label">${escapeHtml(edge.label)}</text>`,
        );
      }
    } else {
      const laneY = backLaneBase + backSlot * 20;
      backSlot += 1;
      const x1 = src.x;
      const y1 = src.y + src.height / 2;
      const x2 = dst.x;
      const y2 = dst.y + dst.height / 2;
      const d = `M ${x1} ${y1} L ${x1} ${laneY} L ${x2} ${laneY} L ${x2} ${y2}`;
      parts.push(`<path d="${d}" class="${edgeCls}"${markerAttr} />`);
      if (edge.label) {
        parts.push(
          `<text x="${(x1 + x2) / 2}" y="${laneY - 5}" text-anchor="middle" class="prism-diag-edge-label">${escapeHtml(edge.label)}</text>`,
        );
      }
    }
  }

  // Draw nodes
  for (const n of nodes) {
    const left = n.x - n.width / 2;
    const top = n.y - n.height / 2;
    switch (n.shape) {
      case "diamond": {
        const pts = `${n.x},${top} ${left + n.width},${n.y} ${n.x},${top + n.height} ${left},${n.y}`;
        parts.push(
          `<polygon points="${pts}" class="prism-diag-node prism-diag-condition" />`,
        );
        break;
      }
      case "stadium":
        parts.push(
          `<rect x="${left}" y="${top}" width="${n.width}" height="${n.height}" rx="${n.height / 2}" class="prism-diag-node prism-diag-terminal" />`,
        );
        break;
      case "round":
        parts.push(
          `<rect x="${left}" y="${top}" width="${n.width}" height="${n.height}" rx="12" class="prism-diag-node" />`,
        );
        break;
      case "circle":
        parts.push(
          `<circle cx="${n.x}" cy="${n.y}" r="${n.width / 2}" class="prism-diag-node prism-diag-terminal" />`,
        );
        break;
      case "subroutine":
        parts.push(
          `<rect x="${left}" y="${top}" width="${n.width}" height="${n.height}" rx="4" class="prism-diag-node" />`,
        );
        parts.push(
          `<line x1="${left + 8}" y1="${top}" x2="${left + 8}" y2="${top + n.height}" class="prism-diag-edge" />`,
        );
        parts.push(
          `<line x1="${left + n.width - 8}" y1="${top}" x2="${left + n.width - 8}" y2="${top + n.height}" class="prism-diag-edge" />`,
        );
        break;
      case "cylinder": {
        const rx = n.width / 2;
        const ry = 7;
        parts.push(
          `<path d="M ${left} ${top + ry} A ${rx} ${ry} 0 0 1 ${left + n.width} ${top + ry} L ${left + n.width} ${top + n.height - ry} A ${rx} ${ry} 0 0 1 ${left} ${top + n.height - ry} Z" class="prism-diag-node" />`,
        );
        parts.push(
          `<ellipse cx="${n.x}" cy="${top + ry}" rx="${rx}" ry="${ry}" class="prism-diag-node" />`,
        );
        break;
      }
      case "parallelogram": {
        const skew = 12;
        const pts = `${left + skew},${top} ${left + n.width},${top} ${left + n.width - skew},${top + n.height} ${left},${top + n.height}`;
        parts.push(`<polygon points="${pts}" class="prism-diag-node" />`);
        break;
      }
      default:
        parts.push(
          `<rect x="${left}" y="${top}" width="${n.width}" height="${n.height}" rx="6" class="prism-diag-node" />`,
        );
        break;
    }
    parts.push(renderMultilineSvgText(n.x, n.y, n.label, "prism-diag-text"));
  }

  parts.push("</svg>");
  return parts.join("");
}

// ---------------------------------------------------------------------------
// 2. Mermaid Sequence Diagram (`sequenceDiagram`)
// ---------------------------------------------------------------------------

type MermaidSeqStep =
  | {
      kind: "message";
      from: string;
      to: string;
      dashed: boolean;
      openHead: boolean;
      text: string;
    }
  | {
      kind: "note";
      placement: "left" | "right" | "over";
      actors: string[];
      lines: string[];
    }
  | {
      kind: "frame_start";
      keyword: string;
      label: string;
    }
  | {
      kind: "frame_else";
      label: string;
    }
  | {
      kind: "frame_end";
    };

function renderMermaidSequence(bodyLines: string[], source: string): string {
  const actorMap = new Map<string, { label: string; isActor: boolean }>();
  const actorOrder: string[] = [];
  const steps: MermaidSeqStep[] = [];

  const ensureActor = (id: string, label?: string, isActor = false): void => {
    const clean = id.trim();
    if (!clean) {
      return;
    }
    const existing = actorMap.get(clean);
    if (!existing) {
      actorOrder.push(clean);
      actorMap.set(clean, { label: label?.trim() || clean, isActor });
    } else {
      actorMap.set(clean, {
        label: label?.trim() || existing.label,
        isActor: existing.isActor || isActor,
      });
    }
  };

  for (const rawLine of bodyLines) {
    const line = rawLine.replace(/%%.*$/, "").trim();
    if (!line || /^(?:autonumber|activate|deactivate)\b/i.test(line)) {
      continue;
    }

    const partMatch = /^(participant|actor)\s+(.+?)(?:\s+as\s+(.+))?$/i.exec(
      line,
    );
    if (partMatch) {
      ensureActor(
        partMatch[2],
        partMatch[3],
        partMatch[1].toLowerCase() === "actor",
      );
      continue;
    }

    const frameStart = /^(loop|alt|opt|par|critical|rect)\s*(.*)$/i.exec(line);
    if (frameStart) {
      steps.push({
        kind: "frame_start",
        keyword: frameStart[1].toLowerCase(),
        label: frameStart[2].trim(),
      });
      continue;
    }
    const frameElse = /^(?:else|and)\s*(.*)$/i.exec(line);
    if (frameElse) {
      steps.push({ kind: "frame_else", label: frameElse[1].trim() });
      continue;
    }
    if (/^end$/i.test(line)) {
      steps.push({ kind: "frame_end" });
      continue;
    }

    const noteMatch =
      /^Note\s+(left of|right of|over)\s+([^:]+)\s*:\s*(.*)$/i.exec(line);
    if (noteMatch) {
      const rawPlace = noteMatch[1].toLowerCase();
      const placement: "left" | "right" | "over" = rawPlace.startsWith("left")
        ? "left"
        : rawPlace.startsWith("right")
          ? "right"
          : "over";
      const targets = noteMatch[2]
        .split(",")
        .map((a) => a.trim())
        .filter(Boolean);
      targets.forEach((t) => ensureActor(t));
      steps.push({
        kind: "note",
        placement,
        actors: targets,
        lines: splitLabelLines(noteMatch[3]),
      });
      continue;
    }

    const msgMatch =
      /^([^->]+?)(--x|-x|-->>|->>|-->|->|--\)|-\))([+-]?)([^:]+?)\s*:\s*(.*)$/.exec(
        line,
      );
    if (msgMatch) {
      const from = msgMatch[1].trim();
      const arrow = msgMatch[2];
      const to = msgMatch[4].trim();
      const text = msgMatch[5].trim();
      ensureActor(from);
      ensureActor(to);
      steps.push({
        kind: "message",
        from,
        to,
        dashed: arrow.startsWith("--"),
        openHead: arrow.endsWith(")") || arrow === "->" || arrow === "-->",
        text,
      });
    }
  }

  if (actorOrder.length === 0) {
    return `<div class="prism-diagram-error">Invalid or empty Mermaid sequence diagram</div>`;
  }

  const actors = actorOrder.map((id) => ({
    id,
    label: actorMap.get(id)?.label ?? id,
    isActor: actorMap.get(id)?.isActor ?? false,
  }));

  const actorBoxH = 34;
  const actorWidths = actors.map((a) =>
    Math.max(88, measureTextWidth(a.label, 13) + 28),
  );

  let colSpacing = 172;
  for (const step of steps) {
    if (step.kind === "message") {
      colSpacing = Math.max(colSpacing, measureTextWidth(step.text, 12) + 44);
    }
  }

  let leftMargin = 48;
  let rightMargin = 48;
  for (const step of steps) {
    if (step.kind === "note") {
      const noteW =
        Math.max(...step.lines.map((l) => measureTextWidth(l, 12))) + 28;
      if (step.placement === "left" && step.actors[0] === actors[0].id) {
        leftMargin = Math.max(leftMargin, noteW + 32);
      }
      if (
        step.placement === "right" &&
        step.actors[0] === actors[actors.length - 1].id
      ) {
        rightMargin = Math.max(rightMargin, noteW + 32);
      }
    }
  }

  const actorX = new Map<string, number>();
  let currX = leftMargin + actorWidths[0] / 2;
  actors.forEach((actor, idx) => {
    actorX.set(actor.id, currX);
    const nextW = actorWidths[idx + 1] ?? 0;
    currX += Math.max(colSpacing, (actorWidths[idx] + nextW) / 2 + 32);
  });

  const lastCenter = actorX.get(actors[actors.length - 1].id) ?? 120;
  const svgWidth = Math.ceil(
    lastCenter + actorWidths[actors.length - 1] / 2 + rightMargin,
  );

  const topY = 20;
  let currY = topY + actorBoxH + 28;
  const seqHash = shortHash(source);
  const solidId = `prism-mmd-seq-solid-${seqHash}`;
  const openId = `prism-mmd-seq-open-${seqHash}`;

  const frameStack: Array<{ keyword: string; label: string; startY: number }> =
    [];
  const frameEls: string[] = [];
  const stepEls: string[] = [];

  for (const step of steps) {
    if (step.kind === "frame_start") {
      frameStack.push({
        keyword: step.keyword,
        label: step.label,
        startY: currY - 10,
      });
      currY += 24;
    } else if (step.kind === "frame_else") {
      frameEls.push(
        `<line x1="20" y1="${currY - 8}" x2="${svgWidth - 20}" y2="${currY - 8}" class="prism-diag-edge prism-diag-edge-dashed" />`,
      );
      if (step.label) {
        frameEls.push(
          `<text x="30" y="${currY + 8}" class="prism-diag-edge-label">[${escapeHtml(step.label)}]</text>`,
        );
      }
      currY += 22;
    } else if (step.kind === "frame_end") {
      const frame = frameStack.pop();
      if (frame) {
        const frameH = Math.max(32, currY - frame.startY);
        const pad = 16 + frameStack.length * 8;
        frameEls.push(
          `<rect x="${pad}" y="${frame.startY}" width="${svgWidth - pad * 2}" height="${frameH}" rx="6" class="prism-diag-subgraph" />`,
        );
        const tagText = frame.label
          ? `${frame.keyword} [${frame.label}]`
          : frame.keyword;
        frameEls.push(
          `<text x="${pad + 10}" y="${frame.startY + 15}" class="prism-diag-subgraph-title">${escapeHtml(tagText)}</text>`,
        );
        currY += 14;
      }
    } else if (step.kind === "message") {
      const x1 = actorX.get(step.from) ?? 0;
      const x2 = actorX.get(step.to) ?? 0;
      const cls = step.dashed
        ? "prism-diag-edge prism-diag-edge-dashed"
        : "prism-diag-edge";
      const marker = step.openHead ? `url(#${openId})` : `url(#${solidId})`;
      if (step.from === step.to) {
        const loopW = 36;
        const loopH = 22;
        stepEls.push(
          `<path d="M ${x1} ${currY} L ${x1 + loopW} ${currY} L ${x1 + loopW} ${currY + loopH} L ${x1} ${currY + loopH}" class="${cls}" marker-end="${marker}" />`,
        );
        stepEls.push(
          `<text x="${x1 + loopW + 8}" y="${currY + 14}" class="prism-diag-text-sm">${escapeHtml(step.text)}</text>`,
        );
        currY += loopH + 26;
      } else {
        stepEls.push(
          `<line x1="${x1}" y1="${currY}" x2="${x2}" y2="${currY}" class="${cls}" marker-end="${marker}" />`,
        );
        stepEls.push(
          `<text x="${(x1 + x2) / 2}" y="${currY - 7}" text-anchor="middle" class="prism-diag-text-sm">${escapeHtml(step.text)}</text>`,
        );
        currY += 42;
      }
    } else {
      const lineH = 17;
      const noteW = Math.max(
        96,
        Math.max(...step.lines.map((l) => measureTextWidth(l, 12))) + 24,
      );
      const noteH = step.lines.length * lineH + 14;
      const anchorX = actorX.get(step.actors[0]) ?? 0;
      let boxX = anchorX - noteW / 2;
      if (step.placement === "right") {
        boxX = anchorX + 14;
      } else if (step.placement === "left") {
        boxX = anchorX - noteW - 14;
      } else if (step.actors.length > 1) {
        const xA = actorX.get(step.actors[0]) ?? anchorX;
        const xB = actorX.get(step.actors[step.actors.length - 1]) ?? anchorX;
        boxX = (xA + xB) / 2 - noteW / 2;
      }
      const boxY = currY - 12;
      stepEls.push(
        `<rect x="${boxX}" y="${boxY}" width="${noteW}" height="${noteH}" rx="4" class="prism-diag-note" />`,
      );
      step.lines.forEach((lineText, li) => {
        stepEls.push(
          `<text x="${boxX + noteW / 2}" y="${boxY + 18 + li * lineH}" text-anchor="middle" class="prism-diag-text-sm">${escapeHtml(lineText)}</text>`,
        );
      });
      currY += noteH + 18;
    }
  }

  const bottomBoxY = currY + 4;
  const svgHeight = bottomBoxY + actorBoxH + 20;

  const parts: string[] = [];
  parts.push(
    `<svg class="prism-diagram-svg prism-mermaid-svg prism-mermaid-seq-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${svgWidth} ${svgHeight}" width="${svgWidth}" height="${svgHeight}" role="img" aria-label="Mermaid Sequence Diagram">`,
  );
  parts.push(
    `<defs>` +
      `<marker id="${solidId}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M 0 1 L 10 5 L 0 9 z" class="prism-diag-arrow-head" /></marker>` +
      `<marker id="${openId}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M 1 1 L 9 5 L 1 9" class="prism-diag-arrow-open" /></marker>` +
      `</defs>`,
  );

  parts.push(...frameEls);

  actors.forEach((actor) => {
    const cx = actorX.get(actor.id) ?? 0;
    parts.push(
      `<line x1="${cx}" y1="${topY + actorBoxH}" x2="${cx}" y2="${bottomBoxY}" class="prism-diag-lifeline" />`,
    );
  });

  actors.forEach((actor, idx) => {
    const cx = actorX.get(actor.id) ?? 0;
    const w = actorWidths[idx];
    for (const y of [topY, bottomBoxY]) {
      const rx = actor.isActor ? actorBoxH / 2 : 6;
      const cls = actor.isActor
        ? "prism-diag-node prism-diag-terminal"
        : "prism-diag-node";
      parts.push(
        `<rect x="${cx - w / 2}" y="${y}" width="${w}" height="${actorBoxH}" rx="${rx}" class="${cls}" />`,
      );
      parts.push(
        `<text x="${cx}" y="${y + 21}" text-anchor="middle" class="prism-diag-text">${escapeHtml(actor.label)}</text>`,
      );
    }
  });

  parts.push(...stepEls);
  parts.push("</svg>");
  return parts.join("");
}

// ---------------------------------------------------------------------------
// 3. Mermaid State Diagram (`stateDiagram` | `stateDiagram-v2`)
// ---------------------------------------------------------------------------

interface StateNode {
  id: string;
  label: string;
  description?: string;
  kind: "start" | "end" | "state";
  width: number;
  height: number;
  x: number;
  y: number;
}

interface StateTransition {
  from: string;
  to: string;
  label?: string;
}

function renderMermaidState(bodyLines: string[], source: string): string {
  const stateMap = new Map<string, StateNode>();
  const stateOrder: string[] = [];
  const transitions: StateTransition[] = [];
  let isHorizontal = false;
  let hasEndPseudo = false;

  const ensureState = (
    rawId: string,
    kind: StateNode["kind"] = "state",
    label?: string,
    description?: string,
  ): string => {
    const id = rawId;
    const existing = stateMap.get(id);
    const nextLabel = label ?? existing?.label ?? id;
    const nextDesc = description ?? existing?.description;
    if (kind === "start" || kind === "end") {
      if (!existing) {
        stateOrder.push(id);
        stateMap.set(id, {
          id,
          label: "",
          kind,
          width: 24,
          height: 24,
          x: 0,
          y: 0,
        });
      }
      return id;
    }

    const labelW = measureTextWidth(nextLabel, 13);
    const descW = nextDesc ? measureTextWidth(nextDesc, 11.5) : 0;
    const width = Math.max(96, Math.max(labelW, descW) + 34);
    const height = nextDesc ? 56 : 38;
    if (!existing) {
      stateOrder.push(id);
    }
    stateMap.set(id, {
      id,
      label: nextLabel,
      description: nextDesc,
      kind: "state",
      width,
      height,
      x: 0,
      y: 0,
    });
    return id;
  };

  for (const rawLine of bodyLines) {
    const line = rawLine.replace(/%%.*$/, "").trim();
    if (!line || line === "{" || line === "}") {
      continue;
    }

    const dirMatch = /^direction\s+(LR|RL|TB|TD)\b/i.exec(line);
    if (dirMatch) {
      const dir = dirMatch[1].toUpperCase();
      isHorizontal = dir === "LR" || dir === "RL";
      continue;
    }

    // `state "Display Name" as StateId`
    const aliasMatch = /^state\s+"([^"]+)"\s+as\s+([A-Za-z0-9_.-]+)/i.exec(
      line,
    );
    if (aliasMatch) {
      ensureState(aliasMatch[2], "state", aliasMatch[1]);
      continue;
    }

    // `state CompositeState {`
    const compMatch = /^state\s+([A-Za-z0-9_.-]+)\s*\{$/i.exec(line);
    if (compMatch) {
      ensureState(compMatch[1], "state", compMatch[1]);
      continue;
    }

    // Ignore notes cleanly if standalone
    if (
      /^note\s+(?:left|right)\s+of\b/i.test(line) ||
      /^end note$/i.test(line)
    ) {
      continue;
    }

    // Transition: `A --> B : event` or `[*] --> Idle`
    const transMatch =
      /^(\[\*\]|[A-Za-z0-9_.-]+)\s*-->\s*(\[\*\]|[A-Za-z0-9_.-]+)(?:\s*:\s*(.*))?$/.exec(
        line,
      );
    if (transMatch) {
      const rawFrom = transMatch[1].trim();
      const rawTo = transMatch[2].trim();
      const label = transMatch[3]?.trim() || undefined;
      const fromId =
        rawFrom === "[*]"
          ? ensureState("__start__", "start")
          : ensureState(rawFrom, "state");
      const toId =
        rawTo === "[*]"
          ? ((hasEndPseudo = true), ensureState("__end__", "end"))
          : ensureState(rawTo, "state");
      transitions.push({ from: fromId, to: toId, label });
      continue;
    }

    // State description: `Idle : Waiting for request`
    const descMatch = /^([A-Za-z0-9_.-]+)\s*:\s*(.+)$/.exec(line);
    if (descMatch) {
      ensureState(descMatch[1], "state", undefined, descMatch[2].trim());
    }
  }

  const nodes = stateOrder
    .map((id) => stateMap.get(id))
    .filter((n): n is StateNode => Boolean(n));

  if (nodes.length === 0) {
    return `<div class="prism-diagram-error">Invalid or empty Mermaid state diagram</div>`;
  }

  // Level layout via BFS starting from `__start__` (or first root)
  const inDeg = new Map<string, number>();
  nodes.forEach((n) => inDeg.set(n.id, 0));
  transitions.forEach((t) => {
    if (t.from !== t.to) {
      inDeg.set(t.to, (inDeg.get(t.to) ?? 0) + 1);
    }
  });

  const startCandidates = stateMap.has("__start__")
    ? ["__start__"]
    : nodes.filter((n) => (inDeg.get(n.id) ?? 0) === 0).map((n) => n.id);
  const levels = new Map<string, number>();
  const queue =
    startCandidates.length > 0 ? [...startCandidates] : [nodes[0].id];
  queue.forEach((id) => levels.set(id, 0));

  while (queue.length > 0) {
    const curr = queue.shift()!;
    const lvl = levels.get(curr) ?? 0;
    for (const t of transitions) {
      if (t.from === curr && !levels.has(t.to)) {
        levels.set(t.to, lvl + 1);
        queue.push(t.to);
      }
    }
  }
  for (const n of nodes) {
    if (!levels.has(n.id)) {
      levels.set(n.id, levels.size);
    }
  }
  if (hasEndPseudo && stateMap.has("__end__")) {
    const maxNonEnd = Math.max(
      0,
      ...nodes
        .filter((n) => n.id !== "__end__")
        .map((n) => levels.get(n.id) ?? 0),
    );
    levels.set("__end__", Math.max(levels.get("__end__") ?? 0, maxNonEnd + 1));
  }

  const groups = new Map<number, StateNode[]>();
  for (const n of nodes) {
    const lvl = levels.get(n.id) ?? 0;
    const list = groups.get(lvl) ?? [];
    list.push(n);
    groups.set(lvl, list);
  }
  const sortedLevels = Array.from(groups.keys()).sort((a, b) => a - b);

  const padX = 48;
  const padY = 28;
  const gapCross = 42;
  const gapMain = 48;
  const hasBackEdge = transitions.some(
    (t) => (levels.get(t.to) ?? 0) <= (levels.get(t.from) ?? 0),
  );

  let svgWidth: number;
  let svgHeight: number;
  let backLaneBase: number;

  if (!isHorizontal) {
    let maxRowW = 0;
    for (const lvl of sortedLevels) {
      const row = groups.get(lvl) ?? [];
      const rowW =
        row.reduce((s, n) => s + n.width, 0) +
        Math.max(0, row.length - 1) * gapCross;
      maxRowW = Math.max(maxRowW, rowW);
    }
    svgWidth = Math.max(280, maxRowW + padX * 2 + (hasBackEdge ? 70 : 0));
    backLaneBase = padX + maxRowW + 28;
    const centerX = padX + maxRowW / 2;

    let currY = padY;
    for (const lvl of sortedLevels) {
      const row = groups.get(lvl) ?? [];
      const rowW =
        row.reduce((s, n) => s + n.width, 0) +
        Math.max(0, row.length - 1) * gapCross;
      const rowH = Math.max(...row.map((n) => n.height));
      let currX = centerX - rowW / 2;
      for (const n of row) {
        n.x = currX + n.width / 2;
        n.y = currY + rowH / 2;
        currX += n.width + gapCross;
      }
      currY += rowH + gapMain;
    }
    svgHeight = Math.max(120, currY - gapMain + padY);
  } else {
    let maxColH = 0;
    for (const lvl of sortedLevels) {
      const col = groups.get(lvl) ?? [];
      const colH =
        col.reduce((s, n) => s + n.height, 0) +
        Math.max(0, col.length - 1) * gapCross;
      maxColH = Math.max(maxColH, colH);
    }
    svgHeight = Math.max(140, maxColH + padY * 2 + (hasBackEdge ? 52 : 0));
    backLaneBase = padY + maxColH + 26;
    const centerY = padY + maxColH / 2;

    let currX = padX;
    for (const lvl of sortedLevels) {
      const col = groups.get(lvl) ?? [];
      const colH =
        col.reduce((s, n) => s + n.height, 0) +
        Math.max(0, col.length - 1) * gapCross;
      const colW = Math.max(...col.map((n) => n.width));
      let currY = centerY - colH / 2;
      for (const n of col) {
        n.x = currX + colW / 2;
        n.y = currY + n.height / 2;
        currY += n.height + gapCross;
      }
      currX += colW + gapMain;
    }
    svgWidth = Math.max(280, currX - gapMain + padX);
  }

  const arrowId = `prism-mmd-state-${shortHash(source)}`;
  const parts: string[] = [];
  parts.push(
    `<svg class="prism-diagram-svg prism-mermaid-svg prism-mermaid-state-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${svgWidth} ${svgHeight}" width="${svgWidth}" height="${svgHeight}" role="img" aria-label="Mermaid State Diagram">`,
  );
  parts.push(
    `<defs><marker id="${arrowId}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" class="prism-diag-arrow-head" /></marker></defs>`,
  );

  // Draw transitions
  let backSlot = 0;
  for (const t of transitions) {
    const src = stateMap.get(t.from);
    const dst = stateMap.get(t.to);
    if (!src || !dst) {
      continue;
    }
    const sl = levels.get(src.id) ?? 0;
    const dl = levels.get(dst.id) ?? 0;

    if (!isHorizontal) {
      if (dl > sl) {
        const x1 = src.x;
        const y1 = src.y + src.height / 2;
        const x2 = dst.x;
        const y2 = dst.y - dst.height / 2;
        const midY = (y1 + y2) / 2;
        const d =
          Math.abs(x1 - x2) < 1
            ? `M ${x1} ${y1} L ${x2} ${y2}`
            : `M ${x1} ${y1} L ${x1} ${midY} L ${x2} ${midY} L ${x2} ${y2}`;
        parts.push(
          `<path d="${d}" class="prism-diag-edge" marker-end="url(#${arrowId})" />`,
        );
        if (t.label) {
          parts.push(
            `<text x="${(x1 + x2) / 2 + 8}" y="${midY - 3}" class="prism-diag-edge-label">${escapeHtml(t.label)}</text>`,
          );
        }
      } else {
        const laneX = backLaneBase + backSlot * 22;
        backSlot += 1;
        const x1 = src.x + src.width / 2;
        const y1 = src.y;
        const x2 = dst.x + dst.width / 2;
        const y2 = dst.y;
        const d = `M ${x1} ${y1} L ${laneX} ${y1} L ${laneX} ${y2} L ${x2} ${y2}`;
        parts.push(
          `<path d="${d}" class="prism-diag-edge" marker-end="url(#${arrowId})" />`,
        );
        if (t.label) {
          parts.push(
            `<text x="${x1 + 10}" y="${y1 - 6}" class="prism-diag-edge-label">${escapeHtml(t.label)}</text>`,
          );
        }
      }
    } else if (dl > sl) {
      const x1 = src.x + src.width / 2;
      const y1 = src.y;
      const x2 = dst.x - dst.width / 2;
      const y2 = dst.y;
      const midX = (x1 + x2) / 2;
      const d =
        Math.abs(y1 - y2) < 1
          ? `M ${x1} ${y1} L ${x2} ${y2}`
          : `M ${x1} ${y1} L ${midX} ${y1} L ${midX} ${y2} L ${x2} ${y2}`;
      parts.push(
        `<path d="${d}" class="prism-diag-edge" marker-end="url(#${arrowId})" />`,
      );
      if (t.label) {
        parts.push(
          `<text x="${midX}" y="${(y1 + y2) / 2 - 6}" text-anchor="middle" class="prism-diag-edge-label">${escapeHtml(t.label)}</text>`,
        );
      }
    } else {
      const laneY = backLaneBase + backSlot * 20;
      backSlot += 1;
      const x1 = src.x;
      const y1 = src.y + src.height / 2;
      const x2 = dst.x;
      const y2 = dst.y + dst.height / 2;
      const d = `M ${x1} ${y1} L ${x1} ${laneY} L ${x2} ${laneY} L ${x2} ${y2}`;
      parts.push(
        `<path d="${d}" class="prism-diag-edge" marker-end="url(#${arrowId})" />`,
      );
      if (t.label) {
        parts.push(
          `<text x="${(x1 + x2) / 2}" y="${laneY - 5}" text-anchor="middle" class="prism-diag-edge-label">${escapeHtml(t.label)}</text>`,
        );
      }
    }
  }

  // Draw state nodes
  for (const n of nodes) {
    if (n.kind === "start") {
      parts.push(
        `<circle cx="${n.x}" cy="${n.y}" r="9" class="prism-diag-state-start" />`,
      );
    } else if (n.kind === "end") {
      parts.push(
        `<circle cx="${n.x}" cy="${n.y}" r="11" class="prism-diag-state-end-outer" />`,
      );
      parts.push(
        `<circle cx="${n.x}" cy="${n.y}" r="6" class="prism-diag-state-start" />`,
      );
    } else {
      const left = n.x - n.width / 2;
      const top = n.y - n.height / 2;
      parts.push(
        `<rect x="${left}" y="${top}" width="${n.width}" height="${n.height}" rx="10" class="prism-diag-node" />`,
      );
      if (n.description) {
        parts.push(
          `<text x="${n.x}" y="${top + 18}" text-anchor="middle" class="prism-diag-text">${escapeHtml(n.label)}</text>`,
        );
        parts.push(
          `<line x1="${left}" y1="${top + 26}" x2="${left + n.width}" y2="${top + 26}" class="prism-diag-lifeline" />`,
        );
        parts.push(
          `<text x="${n.x}" y="${top + 43}" text-anchor="middle" class="prism-diag-text-sm">${escapeHtml(n.description)}</text>`,
        );
      } else {
        parts.push(
          `<text x="${n.x}" y="${n.y + 4.5}" text-anchor="middle" class="prism-diag-text">${escapeHtml(n.label)}</text>`,
        );
      }
    }
  }

  parts.push("</svg>");
  return parts.join("");
}

/**
 * Offline pure-SVG Mermaid renderer for REQ-04:
 * Supports Mermaid flowcharts (`graph`/`flowchart`), sequence diagrams
 * (`sequenceDiagram`), and state diagrams (`stateDiagram`/`stateDiagram-v2`)
 * with zero network calls and strict DOMPurify SVG compatibility.
 */
export function renderMermaidSvg(source: string): string {
  const lines = source
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("%%"));

  if (lines.length === 0) {
    return `<div class="prism-diagram-error">Empty Mermaid diagram</div>`;
  }

  const header = lines[0];
  const body = lines.slice(1);

  if (/^(?:graph|flowchart)\b/i.test(header)) {
    return renderMermaidFlowchart(header, body, source);
  }
  if (/^sequenceDiagram\b/i.test(header)) {
    return renderMermaidSequence(body, source);
  }
  if (/^stateDiagram(?:-v2)?\b/i.test(header)) {
    return renderMermaidState(body, source);
  }

  return `<div class="prism-diagram-error">Unsupported Mermaid diagram header: <code>${escapeHtml(header)}</code> (supported: flowchart/graph, sequenceDiagram, stateDiagram-v2)</div>`;
}
