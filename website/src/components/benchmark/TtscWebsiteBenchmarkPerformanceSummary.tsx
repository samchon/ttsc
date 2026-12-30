"use client";

import type { ITtscWebsiteBenchmark } from "../../structures/ITtscWebsiteBenchmark";
import TtscWebsiteBenchmarkFormat from "./TtscWebsiteBenchmarkFormat";
import createTtscWebsiteBenchmarkHeadlines from "./createTtscWebsiteBenchmarkHeadlines";
import useTtscWebsiteBenchmarkPerformanceData from "./useTtscWebsiteBenchmarkPerformanceData";

const { formatDuration, formatMultiplier } = TtscWebsiteBenchmarkFormat;

// ---------------------------------------------------------------------------
// Style tokens, mirrored with the graph benchmark panels.
// ---------------------------------------------------------------------------

const ACCENT = "#3178c6";

const panelClass =
  "overflow-hidden rounded-xl border border-[#c7dff4] bg-white shadow-[0_18px_48px_rgba(49,120,198,0.11)]";

function Eyebrow({ label }: { label: string }) {
  return (
    <p className="font-mono text-[11px] uppercase tracking-[0.22em]">
      <span style={{ color: ACCENT }}>[</span>
      <span className="mx-2 text-slate-500">{label}</span>
      <span style={{ color: ACCENT }}>]</span>
    </p>
  );
}

// ---------------------------------------------------------------------------
// SpeedupRow — one operation as a full-width pair of duration bars
// ---------------------------------------------------------------------------

function Bar({
  label,
  ms,
  pct,
  accent,
}: {
  label: string;
  ms: number;
  pct: number;
  accent?: boolean;
}) {
  return (
    <div className="flex items-center gap-3">
      <code
        className={`w-24 shrink-0 truncate text-right font-mono text-[10px] ${
          accent ? "font-bold" : "text-slate-500"
        }`}
        style={accent ? { color: ACCENT } : undefined}
        title={label}
      >
        {label}
      </code>
      <div className="relative h-5 flex-1 overflow-hidden rounded bg-[#e7f0f8] ring-1 ring-inset ring-[#c7dff4]">
        <div
          className="h-full rounded"
          style={{
            width: `${pct}%`,
            background: accent
              ? `linear-gradient(90deg, ${ACCENT}, #6aa9e1)`
              : "#94a3b8",
            boxShadow: accent ? `0 0 8px ${ACCENT}44` : undefined,
          }}
        />
      </div>
      <span className="w-16 shrink-0 text-right font-mono text-[10px] tabular-nums text-slate-600">
        {formatDuration(ms)}
      </span>
    </div>
  );
}

function SpeedupRow({
  stat,
  files,
}: {
  stat: ITtscWebsiteBenchmark.Headline;
  files: number;
}) {
  const fastPct = Math.min(
    100,
    Math.max(3, (stat.fastMs / stat.baselineMs) * 100),
  );

  return (
    <div className="space-y-2.5 rounded-lg border border-[#d2e4f4] bg-[#f7fbff] px-3.5 py-3">
      <div className="flex items-baseline justify-between">
        <p className="font-mono text-[11px] font-medium uppercase tracking-wide text-slate-700">
          {stat.op}
        </p>
        <p
          className="font-mono text-[13px] font-bold"
          style={{ color: ACCENT }}
        >
          {formatMultiplier(stat.factor)} faster
        </p>
      </div>

      <div className="space-y-1.5">
        <Bar label={stat.baselineLabel} ms={stat.baselineMs} pct={100} />
        <Bar label={stat.fastLabel} ms={stat.fastMs} pct={fastPct} accent />
      </div>

      <p className="font-mono text-[10px] text-slate-500">
        {stat.note} · vscode · {files.toLocaleString()} files
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Main export
// ---------------------------------------------------------------------------

function Notice({ children }: { children: React.ReactNode }) {
  return (
    <p className="not-prose my-6 rounded-xl border border-[#c7dff4] bg-white px-4 py-3 font-mono text-[12px] text-slate-500">
      {children}
    </p>
  );
}

export default function TtscWebsiteBenchmarkPerformanceSummary() {
  const { report, error } = useTtscWebsiteBenchmarkPerformanceData();

  if (error)
    return (
      <Notice>Could not load performance benchmark data ({error}).</Notice>
    );

  if (!report) return <Notice>Loading performance benchmark results…</Notice>;

  const vscode = report.projects.find((p) => p.name === "vscode");
  if (!vscode)
    return <Notice>vscode project not found in benchmark data.</Notice>;

  const stats = createTtscWebsiteBenchmarkHeadlines(vscode);
  if (stats.length === 0)
    return <Notice>No comparable measurements found for vscode.</Notice>;

  const bestFactor = Math.max(...stats.map((s) => s.factor));

  return (
    <div className="not-prose my-6">
      <section className={panelClass}>
        {/* Header */}
        <div className="relative flex flex-wrap items-start justify-between gap-3 overflow-hidden border-b border-[#c7dff4] bg-gradient-to-b from-[#f7fbff] to-[#eef6ff] px-5 py-4">
          <div
            className="pointer-events-none absolute inset-x-0 top-0 h-px"
            style={{
              background: `linear-gradient(to right, transparent, ${ACCENT}66, transparent)`,
            }}
          />
          <div>
            <Eyebrow label="Compiler performance" />
            <h2 className="mt-2.5 text-[17px] font-semibold tracking-tight text-[#102a43]">
              vscode — {vscode.files.toLocaleString()} TypeScript files
            </h2>
            <p className="mt-1.5 max-w-2xl text-[13px] leading-relaxed text-slate-500">
              Build, type-check, lint and format wall-clock time: the legacy tsc
              / eslint / prettier toolchain versus ttsc backed by TypeScript-Go.
              Bars show the minimum
              {report.runs === undefined ? "" : ` across ${report.runs} runs`}.
            </p>
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1">
            <span
              className="font-mono text-[28px] font-black leading-none tabular-nums"
              style={{ color: ACCENT }}
            >
              {formatMultiplier(bestFactor)}
            </span>
            <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-slate-500">
              peak speedup
            </span>
          </div>
        </div>

        {/* Bars — one operation per row */}
        <div className="space-y-3 p-4">
          {stats.map((stat) => (
            <SpeedupRow key={stat.op} stat={stat} files={vscode.files} />
          ))}
        </div>
      </section>
    </div>
  );
}
