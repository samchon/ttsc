"use client";

import Editor from "@monaco-editor/react";
import { useEffect, useRef, useState } from "react";

import {
  PlaygroundClipboardFeedback,
  type PlaygroundClipboardStatus,
} from "./internal/PlaygroundClipboardFeedback";

interface ResultViewerProps {
  language: "typescript" | "javascript" | "json";
  value: string;
}

/**
 * Read-only Monaco pane used to render the compiled / transformed output with a
 * copy button. Wraps `<Editor readOnly>` and adds the toast UI.
 *
 * @evidence contracts/common.md#principled-implementation Controlled text and language select a read-only model; copy feedback delegates epoch fencing and timed reset to PlaygroundClipboardFeedback.
 * @evidence contracts/common.md#clear-and-simple-design Output viewing stays in React while copy-epoch and timer ownership live in the shared DOM-free feedback controller.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The read-only editor uses supported Monaco options rather than replacing editor methods.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains viewing and copy presentation; copied and failed labels distinguish actual clipboard outcomes under the documentation skill.
 */
export function ResultViewer({ language, value }: ResultViewerProps) {
  const [status, setStatus] = useState<PlaygroundClipboardStatus>("idle");
  const feedback = useRef<PlaygroundClipboardFeedback | null>(null);
  if (feedback.current === null) {
    feedback.current = new PlaygroundClipboardFeedback({
      onStatus: setStatus,
      resetMs: 1500,
      clearOnStart: true,
    });
  }

  useEffect(() => {
    const controller = feedback.current!;
    return () => controller.dispose();
  }, []);

  const onCopy = () => {
    void feedback.current!.copy(value, navigator.clipboard);
  };

  return (
    <div className="relative h-full w-full">
      {value && (
        <button
          onClick={onCopy}
          className="absolute right-3 top-2 z-10 rounded-md border border-[#b9d5ee] bg-white/90 px-2 py-1 font-mono text-[10px] text-[#235a97] shadow-sm transition-colors hover:bg-[#eaf4ff]"
        >
          {status === "copied"
            ? "Copied ✓"
            : status === "failed"
              ? "Copy failed"
              : "Copy"}
        </button>
      )}
      <Editor
        height="100%"
        language={language}
        theme="vs"
        value={value}
        path={`output.${
          language === "typescript"
            ? "ts"
            : language === "javascript"
              ? "js"
              : "json"
        }`}
        options={{
          readOnly: true,
          tabSize: 2,
          minimap: { enabled: false },
          padding: { top: 12, bottom: 12 },
          fontSize: 13,
          fontFamily:
            "ui-monospace, SFMono-Regular, 'JetBrains Mono', 'Fira Code', Consolas, monospace",
          smoothScrolling: true,
          scrollBeyondLastLine: false,
          renderLineHighlight: "none",
          wordWrap: "on",
        }}
      />
    </div>
  );
}
