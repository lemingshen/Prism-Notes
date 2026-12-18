import { escapeHtml } from "./highlighter";

function shortSourceHash(source: string): string {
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
    // CJK / full-width characters take ~1.7x Latin character width
    units += cp > 0x2e7f ? 1.75 : 1;
  }
  return Math.ceil(units * (fontSize * 0.56));
}

// ---------------------------------------------------------------------------
// Flowchart DSL (` ```flow ` / ` ```flowchart `) -> Offline Pure SVG
// ---------------------------------------------------------------------------

type FlowNodeKind =
  | "start"
  | "end"
  | "operation"
  | "condition"
  | "inputoutput"
  | "subroutine"
  | "parallel";

interface FlowNode {
  id: string;
  kind: FlowNodeKind;
  label: string;
  width: number;
  height: number;
  x: number;
  y: number;
}

interface FlowEdge {
  from: string;
  to: string;
  label?: string;
}

function parseFlowchart(source: string): {
  nodes: FlowNode[];
  edges: FlowEdge[];
} {
  const nodeMap = new Map<string, FlowNode>();
  const nodeOrder: string[] = [];
  const edges: FlowEdge[] = [];

  const lines = source
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  for (const line of lines) {
    // Node definition: `id=>type: label`
    const defMatch = /^([A-Za-z0-9_-]+)\s*=>\s*([a-z]+)\s*:\s*(.*)$/i.exec(
      line,
    );
    if (defMatch) {
      const id = defMatch[1];
      const rawKind = defMatch[2].toLowerCase();
      const kind: FlowNodeKind = (
        [
          "start",
          "end",
          "operation",
          "condition",
          "inputoutput",
          "subroutine",
          "parallel",
        ] as const
      ).includes(rawKind as FlowNodeKind)
        ? (rawKind as FlowNodeKind)
        : "operation";
      // Strip optional `|flowstate` or `:>url` suffix cleanly
      const label = defMatch[3]
        .replace(/:>.*$/, "")
        .replace(/\|[A-Za-z0-9_-]+$/, "")
        .trim();

      const textWidth = measureTextWidth(label || id, 13);
      const isCond = kind === "condition";
      const width = Math.max(
        isCond ? 140 : 120,
        textWidth + (isCond ? 54 : 36),
      );
      const height = isCond ? 64 : 40;

      if (!nodeMap.has(id)) {
        nodeOrder.push(id);
      }
      nodeMap.set(id, {
        id,
        kind,
        label: label || id,
        width,
        height,
        x: 0,
        y: 0,
      });
      continue;
    }

    // Edge chain: `st->op->cond` or `cond(yes)->e`
    if (line.includes("->")) {
      const parts = line.split("->").map((p) => p.trim());
      for (let i = 0; i < parts.length - 1; i += 1) {
        const srcPart = parts[i];
        const dstPart = parts[i + 1];
        const srcMatch =
          /^([A-Za-z0-9_-]+)(?:\(([^)]*)\))?$/.exec(srcPart) ?? null;
        const dstMatch =
          /^([A-Za-z0-9_-]+)(?:\(([^)]*)\))?$/.exec(dstPart) ?? null;
        if (!srcMatch || !dstMatch) {
          continue;
        }
        const fromId = srcMatch[1];
        const toId = dstMatch[1];
        const branchRaw = srcMatch[2]?.split(",")[0]?.trim();
        const label =
          branchRaw &&
          !["left", "right", "top", "bottom"].includes(branchRaw.toLowerCase())
            ? branchRaw
            : undefined;

        for (const id of [fromId, toId]) {
          if (!nodeMap.has(id)) {
            nodeOrder.push(id);
            nodeMap.set(id, {
              id,
              kind: "operation",
              label: id,
              width: Math.max(110, measureTextWidth(id, 13) + 32),
              height: 40,
              x: 0,
              y: 0,
            });
          }
        }
        edges.push({ from: fromId, to: toId, label });
      }
    }
  }

  const nodes = nodeOrder
    .map((id) => nodeMap.get(id))
    .filter((n): n is FlowNode => Boolean(n));

  return { nodes, edges };
}

export function renderFlowchartSvg(source: string): string {
  const { nodes, edges } = parseFlowchart(source);
  if (nodes.length === 0) {
    return `<div class="prism-diagram-error">Empty flowchart diagram</div>`;
  }

  // Assign vertical levels via BFS from start node (or first defined node)
  const orderIndex = new Map<string, number>();
  nodes.forEach((n, idx) => orderIndex.set(n.id, idx));

  const levels = new Map<string, number>();
  const startNode = nodes.find((n) => n.kind === "start") ?? nodes[0];
  const queue: string[] = [startNode.id];
  levels.set(startNode.id, 0);

  while (queue.length > 0) {
    const curr = queue.shift()!;
    const currLvl = levels.get(curr) ?? 0;
    for (const edge of edges) {
      if (edge.from === curr && !levels.has(edge.to)) {
        levels.set(edge.to, currLvl + 1);
        queue.push(edge.to);
      }
    }
  }
  for (const n of nodes) {
    if (!levels.has(n.id)) {
      levels.set(n.id, levels.size);
    }
  }

  // Group nodes by level
  const rows = new Map<number, FlowNode[]>();
  for (const n of nodes) {
    const lvl = levels.get(n.id) ?? 0;
    const list = rows.get(lvl) ?? [];
    list.push(n);
    rows.set(lvl, list);
  }

  const sortedLevels = Array.from(rows.keys()).sort((a, b) => a - b);
  const padX = 48;
  const padY = 26;
  const gapX = 44;
  const gapY = 44;

  let maxRowWidth = 0;
  for (const lvl of sortedLevels) {
    const row = rows.get(lvl) ?? [];
    const rowWidth =
      row.reduce((acc, n) => acc + n.width, 0) +
      Math.max(0, row.length - 1) * gapX;
    if (rowWidth > maxRowWidth) {
      maxRowWidth = rowWidth;
    }
  }

  const hasBackEdge = edges.some(
    (e) => (levels.get(e.to) ?? 0) <= (levels.get(e.from) ?? 0),
  );
  const backEdgeMargin = hasBackEdge ? 72 : 0;
  const svgWidth = Math.max(300, maxRowWidth + padX * 2 + backEdgeMargin);

  let currY = padY;
  const nodeById = new Map<string, FlowNode>();
  const contentCenterX = padX + maxRowWidth / 2;

  for (const lvl of sortedLevels) {
    const row = rows.get(lvl) ?? [];
    const rowWidth =
      row.reduce((acc, n) => acc + n.width, 0) +
      Math.max(0, row.length - 1) * gapX;
    const rowHeight = Math.max(...row.map((n) => n.height));
    let currX = contentCenterX - rowWidth / 2;
    for (const n of row) {
      n.x = currX + n.width / 2;
      n.y = currY + rowHeight / 2;
      nodeById.set(n.id, n);
      currX += n.width + gapX;
    }
    currY += rowHeight + gapY;
  }

  const svgHeight = Math.max(120, currY - gapY + padY);
  const arrowId = `prism-flow-arrow-${shortSourceHash(source)}`;
  const parts: string[] = [];

  parts.push(
    `<svg class="prism-diagram-svg prism-flow-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${svgWidth} ${svgHeight}" width="${svgWidth}" height="${svgHeight}" role="img" aria-label="Flowchart Diagram">`,
  );
  parts.push(
    `<defs><marker id="${arrowId}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" class="prism-diag-arrow-head" /></marker></defs>`,
  );

  // Draw edges first (behind nodes)
  let backEdgeSlot = 0;
  for (const edge of edges) {
    const src = nodeById.get(edge.from);
    const dst = nodeById.get(edge.to);
    if (!src || !dst) {
      continue;
    }
    const srcLvl = levels.get(src.id) ?? 0;
    const dstLvl = levels.get(dst.id) ?? 0;

    if (dstLvl > srcLvl) {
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
      if (edge.label) {
        parts.push(
          `<text x="${(x1 + x2) / 2 + 8}" y="${midY + 4}" class="prism-diag-edge-label">${escapeHtml(edge.label)}</text>`,
        );
      }
    } else {
      // Loop / back-edge routed cleanly along the right margin
      const laneX = padX + maxRowWidth + 28 + backEdgeSlot * 24;
      backEdgeSlot += 1;
      const x1 = src.x + src.width / 2;
      const y1 = src.y;
      const x2 = dst.x + dst.width / 2;
      const y2 = dst.y;
      const d = `M ${x1} ${y1} L ${laneX} ${y1} L ${laneX} ${y2} L ${x2} ${y2}`;
      parts.push(
        `<path d="${d}" class="prism-diag-edge" marker-end="url(#${arrowId})" />`,
      );
      if (edge.label) {
        parts.push(
          `<text x="${x1 + 10}" y="${y1 - 6}" class="prism-diag-edge-label">${escapeHtml(edge.label)}</text>`,
        );
      }
    }
  }

  // Draw nodes
  for (const n of nodes) {
    const left = n.x - n.width / 2;
    const top = n.y - n.height / 2;
    if (n.kind === "condition") {
      const pts = `${n.x},${top} ${left + n.width},${n.y} ${n.x},${top + n.height} ${left},${n.y}`;
      parts.push(
        `<polygon points="${pts}" class="prism-diag-node prism-diag-condition" />`,
      );
    } else if (n.kind === "start" || n.kind === "end") {
      parts.push(
        `<rect x="${left}" y="${top}" width="${n.width}" height="${n.height}" rx="${n.height / 2}" class="prism-diag-node prism-diag-terminal" />`,
      );
    } else if (n.kind === "inputoutput") {
      const skew = 12;
      const pts = `${left + skew},${top} ${left + n.width},${top} ${left + n.width - skew},${top + n.height} ${left},${top + n.height}`;
      parts.push(`<polygon points="${pts}" class="prism-diag-node" />`);
    } else {
      parts.push(
        `<rect x="${left}" y="${top}" width="${n.width}" height="${n.height}" rx="6" class="prism-diag-node" />`,
      );
    }
    parts.push(
      `<text x="${n.x}" y="${n.y + 4.5}" text-anchor="middle" class="prism-diag-text">${escapeHtml(n.label)}</text>`,
    );
  }

  parts.push("</svg>");
  return parts.join("");
}

// ---------------------------------------------------------------------------
// Sequence Diagram DSL (` ```seq ` / ` ```sequence `) -> Offline Pure SVG
// ---------------------------------------------------------------------------

type SeqStep =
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
    };

function parseSequence(source: string): {
  title?: string;
  actors: Array<{ id: string; label: string }>;
  steps: SeqStep[];
} {
  let title: string | undefined;
  const actorMap = new Map<string, string>();
  const actorOrder: string[] = [];
  const steps: SeqStep[] = [];

  const ensureActor = (id: string, label?: string): void => {
    const clean = id.trim();
    if (!clean) {
      return;
    }
    if (!actorMap.has(clean)) {
      actorOrder.push(clean);
      actorMap.set(clean, label?.trim() || clean);
    } else if (label?.trim()) {
      actorMap.set(clean, label.trim());
    }
  };

  const lines = source
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#") && !l.startsWith("//"));

  for (const line of lines) {
    const titleMatch = /^Title\s*:\s*(.+)$/i.exec(line);
    if (titleMatch) {
      title = titleMatch[1].trim();
      continue;
    }

    const partMatch = /^participant\s+(.+?)(?:\s+as\s+(.+))?$/i.exec(line);
    if (partMatch) {
      ensureActor(partMatch[1], partMatch[2]);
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
      const targetActors = noteMatch[2]
        .split(",")
        .map((a) => a.trim())
        .filter(Boolean);
      targetActors.forEach((a) => ensureActor(a));
      const noteLines = noteMatch[3].split(/\\n/);
      steps.push({
        kind: "note",
        placement,
        actors: targetActors,
        lines: noteLines,
      });
      continue;
    }

    const msgMatch = /^([^->]+?)(-->>|->>|-->|->)([^:]+?)\s*:\s*(.*)$/.exec(
      line,
    );
    if (msgMatch) {
      const from = msgMatch[1].trim();
      const arrow = msgMatch[2];
      const to = msgMatch[3].trim();
      const text = msgMatch[4].trim();
      ensureActor(from);
      ensureActor(to);
      steps.push({
        kind: "message",
        from,
        to,
        dashed: arrow.startsWith("--"),
        openHead: arrow.endsWith(">>"),
        text,
      });
    }
  }

  return {
    title,
    actors: actorOrder.map((id) => ({ id, label: actorMap.get(id) ?? id })),
    steps,
  };
}

export function renderSequenceSvg(source: string): string {
  const { title, actors, steps } = parseSequence(source);
  if (actors.length === 0) {
    return `<div class="prism-diagram-error">Empty sequence diagram</div>`;
  }

  const actorBoxH = 34;
  const actorWidths = actors.map((a) =>
    Math.max(88, measureTextWidth(a.label, 13) + 28),
  );

  // Ensure enough horizontal spacing for message labels
  let colSpacing = 176;
  for (const step of steps) {
    if (step.kind === "message") {
      const w = measureTextWidth(step.text, 12) + 44;
      if (w > colSpacing) {
        colSpacing = w;
      }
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
    const minStep = Math.max(colSpacing, (actorWidths[idx] + nextW) / 2 + 32);
    currX += minStep;
  });

  const lastCenter = actorX.get(actors[actors.length - 1].id) ?? 120;
  const svgWidth = Math.ceil(
    lastCenter + actorWidths[actors.length - 1] / 2 + rightMargin,
  );

  const topY = title ? 46 : 20;
  let currY = topY + actorBoxH + 28;
  const seqHash = shortSourceHash(source);
  const solidArrowId = `prism-seq-solid-${seqHash}`;
  const openArrowId = `prism-seq-open-${seqHash}`;

  const stepEls: string[] = [];
  for (const step of steps) {
    if (step.kind === "message") {
      const x1 = actorX.get(step.from) ?? 0;
      const x2 = actorX.get(step.to) ?? 0;
      const cls = step.dashed
        ? "prism-diag-edge prism-diag-edge-dashed"
        : "prism-diag-edge";
      const marker = step.openHead
        ? `url(#${openArrowId})`
        : `url(#${solidArrowId})`;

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
    `<svg class="prism-diagram-svg prism-seq-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${svgWidth} ${svgHeight}" width="${svgWidth}" height="${svgHeight}" role="img" aria-label="Sequence Diagram">`,
  );
  parts.push(
    `<defs>` +
      `<marker id="${solidArrowId}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M 0 1 L 10 5 L 0 9 z" class="prism-diag-arrow-head" /></marker>` +
      `<marker id="${openArrowId}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M 1 1 L 9 5 L 1 9" class="prism-diag-arrow-open" /></marker>` +
      `</defs>`,
  );

  if (title) {
    parts.push(
      `<text x="${svgWidth / 2}" y="26" text-anchor="middle" class="prism-diag-title">${escapeHtml(title)}</text>`,
    );
  }

  // Lifelines behind everything
  actors.forEach((actor) => {
    const cx = actorX.get(actor.id) ?? 0;
    parts.push(
      `<line x1="${cx}" y1="${topY + actorBoxH}" x2="${cx}" y2="${bottomBoxY}" class="prism-diag-lifeline" />`,
    );
  });

  // Top & bottom actor boxes
  actors.forEach((actor, idx) => {
    const cx = actorX.get(actor.id) ?? 0;
    const w = actorWidths[idx];
    for (const y of [topY, bottomBoxY]) {
      parts.push(
        `<rect x="${cx - w / 2}" y="${y}" width="${w}" height="${actorBoxH}" rx="6" class="prism-diag-node" />`,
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
