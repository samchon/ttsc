"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import type { IPlaygroundExample } from "../structures/IPlaygroundExample";
import {
  ExamplePickerMenu,
  createExamplePickerDismissHandlers,
} from "./internal/ExamplePickerMenu";
import { groupExamples } from "./internal/groupExamples";

interface ExamplePickerProps {
  examples: readonly IPlaygroundExample[];
  onPick: (id: string) => void;

  /** Display labels for groups. Maps `group` key → rendered heading. */
  groupLabels?: Record<string, string>;
}

/**
 * Group site examples and publish the selected id. Outside clicks and Escape
 * close the menu; DOM listeners exist only while it is open.
 *
 * @evidence contracts/common.md#principled-implementation groupExamples decides the groups, their order and headings; picking preserves each example's stable id.
 * @evidence contracts/common.md#clear-and-simple-design Grouping is memoized from examples and labels while local state owns only menu visibility; the parent owns source changes.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Site-provided examples and group labels drive presentation without reserved consumer names or foreign DOM mutation.
 * @evidence contracts/common.md#meaningful-documentation Native prose states id ownership and listener lifetime with tag separation under the documentation skill.
 */
export function ExamplePicker({
  examples,
  onPick,
  groupLabels,
}: ExamplePickerProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const { onMouseDown, onKeyDown } = createExamplePickerDismissHandlers(
      (target) => !ref.current || ref.current.contains(target as Node),
      () => setOpen(false),
    );
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const groups = useMemo(
    () => groupExamples(examples, groupLabels),
    [examples, groupLabels],
  );

  if (examples.length === 0) return null;

  return (
    <div ref={ref} className="relative">
      <button
        data-playground-examples-toggle
        onClick={() => setOpen((v) => !v)}
        className="rounded-md border border-[#b9d5ee] bg-white px-3 py-1.5 font-mono text-xs text-[#235a97] transition-colors hover:border-[#3178c6] hover:bg-[#eaf4ff]"
        title="Cmd/Ctrl+K"
      >
        Examples ▾
      </button>
      {open && (
        <ExamplePickerMenu
          groups={groups}
          onSelect={(id) => {
            onPick(id);
            setOpen(false);
          }}
        />
      )}
    </div>
  );
}
