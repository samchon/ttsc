const fs = require("fs");
const path = require("path");

const { renderPng } = require("./svg-to-png.cjs");

const ROOT = path.resolve(__dirname, "..");
const INPUT = path.join(ROOT, "public", "benchmark", "graph.json");
const OUT_DIR = path.join(ROOT, "public", "benchmark");
const SVG_DIR = path.join(OUT_DIR, "svg");
const PNG_DIR = path.join(OUT_DIR, "png");

const COLORS = {
  background: "#ffffff",
  panel: "#f7fbff",
  axis: "#94a3b8",
  grid: "#d8e7f4",
  label: "#526b82",
  title: "#102a43",
  legend: "#eef6ff",
  legendBorder: "#c7dff4",
  muted: "#64748b",
  worse: "#be123c",
  track: "#e7f0f8",
  // Winner treatment, mirroring the React chart: a blue crown glyph left of the
  // value label, plus a pale-blue border/halo the length of the winning bar.
  crown: "#3178c6",
  ring: "#72afe6",
};

// The same crown the React chart draws (CrownMark, viewBox 0 0 16 16), scaled
// to `size` px and translated so (x, y) is its top-left corner.
function crownMark(x, y, size, color) {
  const s = size / 16;
  return `<g transform="translate(${x.toFixed(2)} ${y.toFixed(2)}) scale(${s.toFixed(3)})" style="fill:none;stroke:${color};stroke-width:1.5">
    <path d="M2.5 5.5 5.4 8l2.6-4 2.6 4 2.9-2.5-.8 6H3.3l-.8-6Z" style="stroke-linejoin:round"/>
    <path d="M3.5 12.5 h9" style="stroke-linecap:round"/>
   </g>`;
}

const TOOLS = [
  { key: "baseline", sample: "baseline", label: "baseline", color: "#94a3b8" },
  {
    key: "ttsc-graph",
    sample: "graph",
    label: "@ttsc/graph",
    color: "#3178c6",
  },
  { key: "codegraph", sample: "graph", label: "codegraph", color: "#d97706" },
  {
    key: "codebase-memory",
    sample: "graph",
    label: "codebase-memory",
    color: "#15803d",
  },
  { key: "serena", sample: "graph", label: "serena", color: "#7e22ce" },
];

const REPO_LABELS = {
  excalidraw: "Excalidraw",
  nestjs: "NestJS",
  rxjs: "RxJS",
  "shopping-backend": "Shopping",
  typeorm: "TypeORM",
  vscode: "VS Code",
  vue: "Vue",
  zod: "Zod",
};

const HARNESS_LABELS = { codex: "Codex", "claude-code": "Claude Code" };
const MODEL_LABELS = {
  "gpt-5.6-terra": "GPT-5.6 terra",
  "gpt-5.6-sol": "GPT-5.6 sol",
  "claude-opus-4-8": "Opus 4.8",
  "claude-sonnet-4-6": "Sonnet 4.6",
  "claude-sonnet-5": "Sonnet 5",
};
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// Every chart is derived from graph.json so it never drifts from the published
// numbers. For each (harness, model, prompt family) present in the data we emit
// one grouped chart across every repo, plus one single-repo chart per repo.
// Each SVG (benchmark/svg/) also gets a 2x PNG sibling (benchmark/png/) for
// embeds that reject SVG (dev.to, most social cards). PNG export runs with
// --png (`pnpm build`); `pnpm prepare` emits SVGs only. File names:
//   grouped: graph-<family>-<harness>-<modelVersion>.<ext>
//   single:  graph-<repo>-<family>-<harness>-<modelVersion>.<ext>
function main() {
  const exportPng = process.argv.includes("--png");
  const charts = drawCharts(JSON.parse(fs.readFileSync(INPUT, "utf8")));
  const pngs = publishCharts(
    charts,
    { svg: SVG_DIR, png: PNG_DIR },
    exportPng ? renderPng : undefined,
  );
  console.log(
    `[build:graph-svg] wrote ${charts.size} chart(s)${exportPng ? ` and ${pngs} png(s)` : ""} to ${path.relative(ROOT, OUT_DIR)}`,
  );
}

/** Draws every chart of a report, by the name of its file. */
function drawCharts(report) {
  const charts = new Map();
  const allCells = report.agent?.cells ?? [];
  const combos = groupBy(
    allCells,
    (cell) =>
      `${cell.harness}|${cell.model}|${cell.modelVersion}|${cell.promptFamily}`,
  );
  for (const cells of combos.values()) {
    const rows = buildRows(cells);
    if (rows.length === 0) continue;

    const { harness, modelVersion, promptFamily: family } = cells[0];
    const slug = `${harness}-${modelVersion}`;
    const harnessLabel = HARNESS_LABELS[harness] ?? harness;
    const modelLabel = MODEL_LABELS[modelVersion] ?? modelVersion;
    // Other sites embed these files, so a chart carries its own mark.
    const recountIssue = cells.find((cell) => cell.recountIssue)?.recountIssue;
    const note = recountIssue
      ? `Awaiting a new measurement: token counts are wrong (samchon/ttsc#${recountIssue})`
      : undefined;

    charts.set(
      `graph-${family}-${slug}.svg`,
      render(
        rows,
        `${cap(family)} prompt median token use, ${harnessLabel} ${modelLabel}`,
        note,
      ),
    );

    for (const row of rows)
      charts.set(
        `graph-${row.repo}-${family}-${slug}.svg`,
        renderSingle(row, {
          title: `${row.label} — median tokens (${family} prompt)`,
          subtitle: note
            ? `${harnessLabel} ${modelLabel}. ${note}`
            : `${harnessLabel} ${modelLabel}. Lower is better; percentage is versus the no-MCP baseline.`,
        }),
      );
  }
  // The index axis: what readiness costs before a tool can answer anything. It
  // is not a token chart, so it renders on its own scale (wall clock). Alongside
  // the grid across every repo, each indexed project gets a single-repo variant
  // (graph-time-to-answer-<repo>) — the same two-tone bar, its own scale — for
  // embeds that want one repository rather than the whole grid.
  if (report.index && (report.index.cells ?? []).length > 0) {
    charts.set("graph-time-to-answer.svg", renderTime(report.index, allCells));
    for (const project of new Set(
      report.index.cells.map((cell) => cell.project),
    )) {
      if (
        !TOOLS.some((tool) => medianAnswerMs(allCells, project, tool.key) > 0)
      )
        continue;
      const scoped = {
        ...report.index,
        cells: report.index.cells.filter((cell) => cell.project === project),
      };
      charts.set(
        `graph-time-to-answer-${project}.svg`,
        renderTime(scoped, allCells, {
          title: `${REPO_LABELS[project] ?? project} — cold time to a first answer (lower is better)`,
        }),
      );
    }
  }
  return charts;
}

/**
 * Writes the charts, and removes those that the data no longer names. A chart
 * left behind would go on showing a measurement that was withdrawn.
 *
 * A PNG goes away with the SVG it was drawn from, also when this run draws no
 * PNG, so the next run that does finds it missing.
 *
 * @param rasterize Draws the PNG of an SVG. Without it, none is drawn.
 * @returns How many PNG files were drawn.
 */
function publishCharts(charts, directories, rasterize) {
  const pngOf = (name) => name.replace(/\.svg$/, ".png");
  removeOthers(directories.svg, new Set(charts.keys()));
  removeOthers(directories.png, new Set([...charts.keys()].map(pngOf)));
  let pngs = 0;
  for (const [name, svg] of charts) {
    const file = path.join(directories.svg, name);
    const pngFile = path.join(directories.png, pngOf(name));
    const content = `${svg}\n`;
    if (!fs.existsSync(file) || fs.readFileSync(file, "utf8") !== content) {
      fs.rmSync(pngFile, { force: true });
      fs.writeFileSync(file, content);
    }
    if (rasterize === undefined || fs.existsSync(pngFile)) continue;
    rasterize(file, { outDir: directories.png });
    pngs += 1;
  }
  return pngs;
}

/** Other charts share the folders, and every name here starts with `graph-`. */
function removeOthers(directory, expected) {
  fs.mkdirSync(directory, { recursive: true });
  for (const name of fs.readdirSync(directory))
    if (name.startsWith("graph-") && !expected.has(name))
      fs.rmSync(path.join(directory, name));
}

function buildRows(input) {
  const byRepo = groupBy(input, (cell) => cell.repo);
  return [...byRepo.entries()]
    .map(([repo, repoCells]) => {
      const byTool = new Map(
        repoCells.map((cell) => [cell.tool ?? "ttsc-graph", cell]),
      );
      const values = TOOLS.map((tool) => ({
        ...tool,
        value: medianTokens(byTool.get(tool.key), tool.sample),
      }));
      return {
        repo,
        label: REPO_LABELS[repo] ?? repo,
        baseline: values.find((value) => value.key === "baseline")?.value ?? 0,
        values,
      };
    })
    .filter((row) => row.values.some((value) => value.value > 0))
    .sort((a, b) => a.label.localeCompare(b.label));
}

// Grouped chart, laid out like the website: one banded block per repo with the
// repo name as a header, then one row per series — tool name on the left, a
// full-width track with the coloured bar inside, and the value on the right
// (baseline in tokens, the rest as % vs baseline). Larger type throughout.
function render(rows, title, note = "Lower is better") {
  const width = 1240;
  const margin = 36;
  const nameX = 60; // tool-name column start (crown sits just left of it)
  const labelRight = margin + 224;
  const barLeft = labelRight + 10;
  const valueRight = width - margin;
  const barRight = valueRight - 176;
  const barFull = barRight - barLeft;
  const barHeight = 20;
  const rowStep = 30;
  const headerH = 44;
  const padBottom = 14;
  const groupGap = 12;
  const titleBlock = 100;

  const max = niceMax(
    Math.max(1, ...rows.flatMap((row) => row.values.map((v) => v.value))),
  );

  let cursor = titleBlock;
  const groups = rows.map((row, index) => {
    const height = headerH + row.values.length * rowStep + padBottom;
    const g = { row, index, y: cursor, height };
    cursor += height + groupGap;
    return g;
  });
  const height = Math.round(cursor - groupGap + margin);

  const groupsSvg = groups
    .map(({ row, index, y, height: gh }) => {
      const lowest = minTokens(row);
      const band = `<rect x="${margin - 8}" y="${y.toFixed(1)}" width="${(width - 2 * margin + 16).toFixed(1)}" height="${gh.toFixed(1)}" rx="10" style="fill:#e8f2fb;fill-opacity:${index % 2 === 0 ? 0.8 : 0.4}"/>`;
      const header = `<text x="${nameX}" y="${(y + 30).toFixed(1)}" style="fill:${COLORS.title};font-size:22px;font-weight:700">${escapeXml(row.label)}</text>`;
      const bars = row.values
        .map((value, vi) => {
          const rowTop = y + headerH + vi * rowStep;
          const cy = rowTop + barHeight / 2;
          const baseY = (cy + 6).toFixed(1);
          const isBaseline = value.key === "baseline";
          const hasData = value.value > 0;
          const isBest = hasData && value.value === lowest;
          const dataW = hasData
            ? Math.max(3, (value.value / max) * barFull)
            : 0;
          const rx = (barHeight / 2).toFixed(1);
          // Without a baseline there is nothing to save, so the tokens stand.
          const compared = !isBaseline && row.baseline > 0;
          const saved =
            hasData && compared ? pctSaved(row.baseline, value.value) : 0;
          const label = !hasData
            ? "no data"
            : !compared
              ? `${formatTick(value.value)} tokens`
              : saved >= 0
                ? `${saved}% saved`
                : `${-saved}% over`;
          const nameColor = isBaseline ? "#64748b" : value.color;
          const valueColor = isBaseline
            ? COLORS.label
            : !hasData
              ? COLORS.muted
              : isBest
                ? COLORS.crown
                : saved >= 0
                  ? COLORS.label
                  : COLORS.worse;
          const glow = isBest
            ? `<rect x="${(barLeft - 2).toFixed(1)}" y="${(rowTop - 2).toFixed(1)}" width="${(barFull + 4).toFixed(1)}" height="${(barHeight + 4).toFixed(1)}" rx="${((barHeight + 4) / 2).toFixed(1)}" style="fill:none;stroke:${COLORS.ring};stroke-opacity:0.18;stroke-width:3.5"/>\n    `
            : "";
          const trackStroke = isBest
            ? `stroke:${COLORS.ring};stroke-width:1.6`
            : `stroke:#c7dff4;stroke-width:1`;
          const track = `<rect x="${barLeft}" y="${rowTop.toFixed(1)}" width="${barFull.toFixed(1)}" height="${barHeight}" rx="${rx}" style="fill:${COLORS.track};${trackStroke}"/>`;
          const bar = hasData
            ? `<rect x="${barLeft}" y="${rowTop.toFixed(1)}" width="${dataW.toFixed(1)}" height="${barHeight}" rx="${rx}" style="fill:${value.color}"/>`
            : "";
          const crown = isBest
            ? crownMark(nameX - 22, cy - 8, 16, COLORS.crown)
            : "";
          return `${glow}${track}${bar}${crown}
    <text x="${nameX}" y="${baseY}" style="fill:${nameColor};font-size:17px${isBest ? ";font-weight:700" : ""}">${escapeXml(value.label)}</text>
    <text x="${valueRight}" y="${baseY}" style="fill:${valueColor};font-size:17px;font-weight:${isBest ? 700 : 500};text-anchor:end">${escapeXml(label)}</text>`;
        })
        .join("\n    ");
      return `${band}
   ${header}
   ${bars}`;
    })
    .join("\n  ");

  return `<?xml version="1.0" encoding="utf-8" standalone="no"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" version="1.1" role="img" aria-label="${escapeXml(title)}">
 <defs><style type="text/css">text{font-family:DejaVu Sans, Arial, sans-serif}</style></defs>
 <rect width="${width}" height="${height}" style="fill:${COLORS.background}"/>
 <text x="${margin}" y="48" style="fill:${COLORS.title};font-size:27px;font-weight:700">${escapeXml(title)}</text>
 <text x="${margin}" y="78" style="fill:${COLORS.muted};font-size:15px">${escapeXml(note)}</text>
 ${groupsSvg}
</svg>`;
}

// One repo, thick horizontal bars, tool names as row labels, and a dashed
// baseline reference line so bars that cross it (spent more than no MCP at all)
// read at a glance.
function renderSingle(row, cfg) {
  const width = 1040;
  const height = 440;
  const left = 136;
  const right = 1016;
  const top = 72;
  const bottom = 372;
  const plotWidth = right - left;
  const values = row.values.filter((value) => value.value > 0);
  const max = niceMax(Math.max(1, ...values.map((value) => value.value)));
  const ticks = [0, max * 0.25, max * 0.5, max * 0.75, max];
  const rowStep = (bottom - top) / values.length;
  const barHeight = 30;
  const baselineX = left + (row.baseline / max) * plotWidth;

  const bars = values
    .map((value, index) => {
      const rowTop = top + index * rowStep;
      const barY = rowTop + (rowStep - barHeight) / 2;
      const center = barY + barHeight / 2;
      const barWidth = Math.max(2, (value.value / max) * plotWidth);
      const label = valueLabel(row, value);
      const best = value.value === minTokens(row);
      const labelWidth = estimateTextWidth(label, 14, 400);
      const crownSize = 16;
      const crownX = left + barWidth + 8;
      const textX = Math.min(
        crownX + (best ? crownSize + 6 : 0),
        width - labelWidth - 8,
      );
      const rx = (barHeight / 2).toFixed(3);
      // Winner: a near-white border the exact length of the bar, softly haloed,
      // with the crown just left of the value label.
      const ring = best
        ? `<rect x="${(left - 2).toFixed(3)}" y="${(barY - 2).toFixed(3)}" width="${(barWidth + 4).toFixed(3)}" height="${(barHeight + 4).toFixed(3)}" rx="${((barHeight + 4) / 2).toFixed(3)}" style="fill:none;stroke:${COLORS.ring};stroke-opacity:0.28;stroke-width:3"/>`
        : "";
      const crown = best
        ? crownMark(crownX, center - crownSize / 2, crownSize, COLORS.crown)
        : "";
      return `<g>
    <text x="${left - 8}" y="${(center + 4).toFixed(3)}" style="fill:${COLORS.title};font-size:15px;font-weight:${best ? 700 : 600};text-anchor:end">${escapeXml(value.label)}</text>
    ${ring}<rect x="${left}" y="${barY.toFixed(3)}" width="${barWidth.toFixed(3)}" height="${barHeight}"${best ? ` rx="${rx}"` : ""} style="fill:${value.color}${best ? `;stroke:${COLORS.ring};stroke-width:1.4` : ""}"/>${crown}
    <text x="${textX.toFixed(3)}" y="${(center + 4).toFixed(3)}" style="fill:${valueLabelColor(row, value)};font-size:14px${best ? ";font-weight:700" : ""}">${escapeXml(label)}</text>
   </g>`;
    })
    .join("\n   ");

  const baselineRef =
    row.baseline > 0
      ? `<line x1="${baselineX.toFixed(3)}" y1="${top}" x2="${baselineX.toFixed(3)}" y2="${bottom}" style="stroke:${COLORS.axis};stroke-width:1;stroke-dasharray:4 4"/>
   <text x="${(baselineX + 4).toFixed(3)}" y="${top + 14}" style="fill:${COLORS.muted};font-size:12.5px">no-MCP baseline</text>`
      : "";

  return `<?xml version="1.0" encoding="utf-8" standalone="no"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" version="1.1" role="img" aria-label="${escapeXml(`${cfg.title}. ${cfg.subtitle ?? ""}`)}">
 <defs>
  <style type="text/css">
   *{stroke-linejoin:round;stroke-linecap:butt}
   text{font-family:DejaVu Sans, Arial, sans-serif}
  </style>
 </defs>
 <g>
  <path d="M 0 ${height} L ${width} ${height} L ${width} 0 L 0 0 z" style="fill:${COLORS.background}"/>
  <text x="${left}" y="30" style="fill:${COLORS.title};font-size:19px;font-weight:600">${escapeXml(cfg.title)}</text>
  ${cfg.subtitle ? `<text x="${left}" y="52" style="fill:${COLORS.muted};font-size:13px">${escapeXml(cfg.subtitle)}</text>` : ""}
  <path d="M ${left} ${top} L ${right} ${top} L ${right} ${bottom} L ${left} ${bottom} z" style="fill:${COLORS.panel}"/>
  ${ticks
    .map((tick) => {
      const x = left + (tick / max) * plotWidth;
      return `<g>
   <path d="M ${x.toFixed(3)} ${top} L ${x.toFixed(3)} ${bottom}" style="fill:none;stroke:${COLORS.grid};stroke-width:0.7"/>
   <text x="${x.toFixed(3)}" y="${bottom + 18}" style="fill:${COLORS.label};font-size:13px;text-anchor:middle">${formatTick(tick)}</text>
  </g>`;
    })
    .join("\n  ")}
  <path d="M ${left} ${bottom} L ${right} ${bottom}" style="fill:none;stroke:${COLORS.axis};stroke-width:0.8"/>
  <path d="M ${left} ${top} L ${left} ${bottom}" style="fill:none;stroke:${COLORS.axis};stroke-width:0.8"/>
  <text x="${(left + plotWidth / 2).toFixed(3)}" y="${bottom + 44}" style="fill:${COLORS.label};font-size:14px;text-anchor:middle">Tokens</text>
  ${baselineRef}
  ${bars}
 </g>
</svg>`;
}

function minTokens(row) {
  return Math.min(
    ...row.values
      .map((value) => value.value)
      .filter((value) => Number.isFinite(value) && value > 0),
  );
}

function valueLabel(row, value) {
  if (value.key === "baseline" || row.baseline <= 0)
    return formatTick(value.value);
  const saved = pctSaved(row.baseline, value.value);
  return `${formatTick(value.value)} (${saved >= 0 ? "-" : "+"}${Math.abs(saved)}%)`;
}

function valueLabelColor(row, value) {
  if (value.key === "baseline" || row.baseline <= 0) return COLORS.label;
  return pctSaved(row.baseline, value.value) >= 0 ? value.color : COLORS.worse;
}

function pctSaved(baseline, value) {
  return Math.round((1 - value / baseline) * 100);
}

function estimateTextWidth(text, fontSize, weight) {
  const factor = weight >= 700 ? 0.62 : 0.56;
  return text.length * fontSize * factor;
}

function medianTokens(cell, sampleKind) {
  const values = (cell?.samples?.[sampleKind] ?? [])
    .map((sample) => Number(sample.tokens))
    .filter((value) => Number.isFinite(value) && value > 0);
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

function groupBy(items, key) {
  const out = new Map();
  for (const item of items) {
    const k = key(item);
    const bucket = out.get(k);
    if (bucket) bucket.push(item);
    else out.set(k, [item]);
  }
  return out;
}

function niceMax(value) {
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const scaled = value / magnitude;
  const nice =
    scaled <= 1 ? 1 : scaled <= 2 ? 2 : scaled <= 3 ? 3 : scaled <= 5 ? 5 : 10;
  return nice * magnitude;
}

function formatTick(value) {
  if (value >= 1_000_000) return `${trim(value / 1_000_000)}M`;
  if (value >= 1_000) return `${trim(value / 1_000)}k`;
  return String(Math.round(value));
}

function trim(value) {
  return value.toFixed(value >= 10 || Number.isInteger(value) ? 0 : 1);
}

function escapeXml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

// The wall clock a first answer costs from a cold checkout: build the tool's
// index once, then ask. The faded head of each bar is the index build; the
// solid tail is the median time the LLM spent answering, over every model and
// both prompt families, so each tool faces the same mix.
//
// It is the other half of the trade a context-saving tool is making. A tool that
// cuts an agent's token bill and then spends four minutes indexing and three
// more re-searching what it indexed has moved the cost, not removed it.
function renderTime(index, cells, opts = {}) {
  const rows = [...new Set(index.cells.map((cell) => cell.project))]
    .map((project) => ({
      project,
      label: REPO_LABELS[project] ?? project,
      scale: index.scale?.[project] ?? { files: 0, lines: 0 },
      values: TOOLS.map((tool) => {
        const build = index.cells.find(
          (item) => item.project === project && item.tool === tool.key,
        );
        return {
          ...tool,
          buildMs: build?.buildMs ?? 0,
          answerMs: medianAnswerMs(cells, project, tool.key),
        };
      }).filter((value) => value.answerMs > 0),
    }))
    .filter((row) => row.values.length > 0)
    .sort((a, b) => a.label.localeCompare(b.label));

  // Banded blocks like the grouped chart: repo header + one row per tool, the
  // two-tone bar (faded index build + solid LLM answer) inside a full-width
  // track. A report with one project gets thicker bars.
  const single = rows.length === 1;
  const width = 1240;
  const margin = 36;
  const nameX = 60;
  const labelRight = margin + 224;
  const barLeft = labelRight + 10;
  const valueRight = width - margin;
  const barRight = valueRight - 176;
  const barFull = barRight - barLeft;
  const barHeight = single ? 28 : 20;
  const rowStep = single ? 40 : 30;
  const headerH = 46;
  const padBottom = 16;
  const groupGap = 12;
  const titleBlock = 132;
  const fontSize = single ? 18 : 17;
  const crownSize = single ? 18 : 16;
  const title = opts.title ?? "Cold time to a first answer (lower is better)";

  const max = niceMax(
    Math.max(
      1,
      ...rows.flatMap((row) =>
        row.values.map((value) => value.buildMs + value.answerMs),
      ),
    ),
  );

  let cursor = titleBlock;
  const groups = rows.map((row, gi) => {
    const gHeight = headerH + row.values.length * rowStep + padBottom;
    const g = { row, index: gi, y: cursor, height: gHeight };
    cursor += gHeight + groupGap;
    return g;
  });
  const height = Math.round(cursor - groupGap + margin);

  const groupsSvg = groups
    .map(({ row, index: gi, y, height: gh }) => {
      const bestTotal = Math.min(
        ...row.values.map((value) => value.buildMs + value.answerMs),
      );
      const band = `<rect x="${margin - 8}" y="${y.toFixed(1)}" width="${(width - 2 * margin + 16).toFixed(1)}" height="${gh.toFixed(1)}" rx="10" style="fill:#e8f2fb;fill-opacity:${gi % 2 === 0 ? 0.8 : 0.4}"/>`;
      const header = `<text x="${nameX}" y="${(y + 30).toFixed(1)}" style="fill:${COLORS.title};font-size:22px;font-weight:700">${escapeXml(row.label)}</text>
   <text x="${valueRight}" y="${(y + 29).toFixed(1)}" style="fill:#94a3b8;font-size:15px;text-anchor:end">${row.scale.lines.toLocaleString()} lines</text>`;
      const bars = row.values
        .map((value, vi) => {
          const rowTop = y + headerH + vi * rowStep;
          const cy = rowTop + barHeight / 2;
          const baseY = (cy + 6).toFixed(1);
          const buildW = (value.buildMs / max) * barFull;
          const answerW = (value.answerMs / max) * barFull;
          const isBest = value.buildMs + value.answerMs === bestTotal;
          const timeLabel = `${fmtCompact(value.buildMs)} / ${fmtCompact(value.answerMs)}`;
          const nameColor = value.key === "baseline" ? "#64748b" : value.color;
          // Rectangular track + segments: cold time bars stay square so the
          // faded index / solid LLM split reads as a clean vertical seam. Pill
          // rounding would round short segments into blobs and blur the divide.
          const glow = isBest
            ? `<rect x="${(barLeft - 2).toFixed(1)}" y="${(rowTop - 2).toFixed(1)}" width="${(barFull + 4).toFixed(1)}" height="${(barHeight + 4).toFixed(1)}" rx="4" style="fill:none;stroke:${COLORS.ring};stroke-opacity:0.18;stroke-width:3.5"/>\n    `
            : "";
          const trackStroke = isBest
            ? `stroke:${COLORS.ring};stroke-width:1.6`
            : `stroke:#c7dff4;stroke-width:1`;
          const track = `<rect x="${barLeft}" y="${rowTop.toFixed(1)}" width="${barFull.toFixed(1)}" height="${barHeight}" rx="2" style="fill:${COLORS.track};${trackStroke}"/>`;
          const buildSeg =
            value.buildMs > 0
              ? `<rect x="${barLeft}" y="${rowTop.toFixed(1)}" width="${buildW.toFixed(1)}" height="${barHeight}" style="fill:${value.color};fill-opacity:0.5"/>`
              : "";
          const answerSeg = `<rect x="${(barLeft + buildW).toFixed(1)}" y="${rowTop.toFixed(1)}" width="${answerW.toFixed(1)}" height="${barHeight}" style="fill:${value.color}"/>`;
          const crown = isBest
            ? crownMark(nameX - 22, cy - crownSize / 2, crownSize, COLORS.crown)
            : "";
          return `${glow}${track}${buildSeg}${answerSeg}${crown}
    <text x="${nameX}" y="${baseY}" style="fill:${nameColor};font-size:${fontSize}px${isBest ? ";font-weight:700" : ""}">${escapeXml(value.label)}</text>
    <text x="${valueRight}" y="${baseY}" style="fill:#526b82;font-size:${fontSize}px;font-weight:${isBest ? 700 : 500};text-anchor:end">${escapeXml(timeLabel)}</text>`;
        })
        .join("\n    ");
      return `${band}
   ${header}
   ${bars}`;
    })
    .join("\n  ");

  // Worked-example key: the same two-tone bar the chart draws, so the reader
  // learns which shade is which wait by seeing it once.
  const shade = `<rect x="${margin}" y="70" width="62" height="24" rx="4" style="fill:#3178c6;fill-opacity:0.35"/>
 <text x="${margin + 31}" y="87" style="fill:#102a43;font-size:13px;font-weight:700;text-anchor:middle">index</text>
 <rect x="${margin + 62}" y="70" width="52" height="24" rx="4" style="fill:#3178c6"/>
 <text x="${margin + 88}" y="87" style="fill:#ffffff;font-size:13px;font-weight:700;text-anchor:middle">LLM</text>
 <text x="${margin + 128}" y="88" style="fill:${COLORS.muted};font-size:15px">faded = index build, solid = LLM answering — each bar is labelled index / LLM</text>`;

  return `<?xml version="1.0" encoding="utf-8" standalone="no"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" version="1.1" role="img" aria-label="${escapeXml(title)}">
 <defs><style type="text/css">text{font-family:DejaVu Sans, Arial, sans-serif}</style></defs>
 <rect width="${width}" height="${height}" style="fill:${COLORS.background}"/>
 <text x="${margin}" y="48" style="fill:${COLORS.title};font-size:27px;font-weight:700">${escapeXml(title)}</text>
 ${shade}
 ${groupsSvg}
</svg>`;
}

/**
 * Compact seconds for the in-chart labels: "30s", "5s", "0.4s", "732s".
 *
 * One unit, no space, because the label carries two of these plus punctuation
 * and sits beside a bar; "(732s / 41s)" reads in a glance where "12.2 min / 41
 * s" makes the reader convert units before comparing.
 */
function fmtCompact(ms) {
  const seconds = ms / 1000;
  if (seconds === 0) return "0s";
  if (seconds >= 10) return `${Math.round(seconds).toLocaleString("en-US")}s`;
  return `${seconds.toFixed(1)}s`;
}

function medianAnswerMs(cells, project, tool) {
  const durations = cells
    .filter(
      (cell) => cell.repo === project && (cell.tool ?? "ttsc-graph") === tool,
    )
    .flatMap((cell) => [
      ...(cell.samples?.baseline ?? []),
      ...(cell.samples?.graph ?? []),
    ])
    .filter((sample) => Number(sample.tokens) > 0 && Number(sample.durMs) > 0)
    .map((sample) => Number(sample.durMs))
    .sort((a, b) => a - b);
  if (durations.length === 0) return 0;
  const mid = Math.floor(durations.length / 2);
  return durations.length % 2 === 0
    ? (durations[mid - 1] + durations[mid]) / 2
    : durations[mid];
}

module.exports = { drawCharts, publishCharts };

if (require.main === module) main();
