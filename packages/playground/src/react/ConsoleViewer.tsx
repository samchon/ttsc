"use client";

import type { IConsoleMessage } from "../structures/IConsoleMessage";
import {
  type IConsoleSegment,
  describeConsoleValue,
} from "./internal/describeConsoleValue";

interface ConsoleViewerProps {
  messages: IConsoleMessage[];
  empty?: string;
}

/**
 * Render captured console calls in order, with argument values formatted as
 * React text. Nested containers are truncated after four levels and a large
 * argument after a fixed number of parts.
 *
 * @evidence contracts/common.md#principled-implementation Console types choose display colors and argument values become escaped React text. Reading an object's members can invoke getters, so formatting is not a user-code isolation boundary.
 * @evidence contracts/common.md#clear-and-simple-design Row layout delegates color to local tables and value formatting to describeConsoleValue while the caller owns captured-message state.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Color choices are presentation constants and the limits are general rendering bounds, not source-specific output substitution.
 * @evidence contracts/common.md#meaningful-documentation Native prose states ordering, text rendering and truncation semantics, separated from tags under the documentation skill.
 */
export function ConsoleViewer({
  messages,
  empty = "No output yet. Click Execute to run the compiled JavaScript.",
}: ConsoleViewerProps) {
  if (messages.length === 0)
    return (
      <div className="flex h-full w-full items-center justify-center px-4 text-center font-mono text-[11px] text-slate-400">
        {empty}
      </div>
    );
  return (
    <div className="h-full w-full overflow-auto p-3 font-mono text-[12px] leading-snug">
      {messages.map((msg, i) => (
        <div
          key={i}
          className="flex gap-2 border-b border-[#d8e7f4] py-1 last:border-b-0"
        >
          <span
            className={`shrink-0 text-[10px] uppercase tracking-wider w-12 ${typeColor(
              msg.type,
            )}`}
          >
            {msg.type}
          </span>
          <span className="flex-1 whitespace-pre-wrap break-words text-slate-700">
            {(Array.isArray(msg.value) ? msg.value : [msg.value]).map(
              (arg, idx) => (
                <span key={idx}>
                  {idx > 0 ? " " : ""}
                  {describeConsoleValue(arg).map(({ text, tone }, part) => (
                    <span key={part} className={TONE_COLORS[tone]}>
                      {text}
                    </span>
                  ))}
                </span>
              ),
            )}
          </span>
        </div>
      ))}
    </div>
  );
}

const TONE_COLORS: Record<IConsoleSegment["tone"], string | undefined> = {
  text: undefined,
  string: "text-amber-700",
  number: "text-purple-700",
  boolean: "text-sky-700",
  muted: "text-slate-500",
  key: "text-[#3178c6]",
  error: "text-red-700",
};

function typeColor(type: IConsoleMessage["type"]): string {
  switch (type) {
    case "error":
      return "text-red-600";
    case "warn":
      return "text-amber-600";
    case "info":
      return "text-sky-700";
    case "debug":
      return "text-fuchsia-700";
    case "dir":
    case "table":
      return "text-cyan-700";
    default:
      return "text-emerald-700";
  }
}
