import type { IPlaygroundExample } from "../../structures/IPlaygroundExample";

/**
 * One grouped section rendered inside {@link ExamplePickerMenu}.
 *
 * @evidence contracts/common.md#principled-implementation Mirrors groupExamples output with stable group key, heading label and ordered example items.
 * @evidence contracts/common.md#clear-and-simple-design Pure data record separating grouping logic from dropdown markup.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Preserves caller-authored example metadata unchanged.
 * @evidence contracts/common.md#meaningful-documentation Native prose identifies group fields under the documentation skill.
 */
export interface IExamplePickerGroup {
  readonly key: string;
  readonly label: string;
  readonly items: readonly IPlaygroundExample[];
}

/**
 * Props for {@link ExamplePickerMenu}.
 *
 * @evidence contracts/common.md#principled-implementation Supplies grouped examples and the selection callback without owning menu visibility state.
 * @evidence contracts/common.md#clear-and-simple-design Keeps dropdown markup purely presentational and SSR-testable.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Passes each selected item's authored id directly to onSelect.
 * @evidence contracts/common.md#meaningful-documentation Native prose states menu props under the documentation skill.
 */
export interface IExamplePickerMenuProps {
  readonly groups: readonly IExamplePickerGroup[];

  /**
   * Handle selection of one example by its stable id.
   *
   * @evidence contracts/common.md#principled-implementation Receives the clicked example's exact id so the parent updates source and closes the menu.
   * @evidence contracts/common.md#clear-and-simple-design Keeps menu open/close state in ExamplePicker.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Passes real item ids without mutating example lists.
   * @evidence contracts/common.md#meaningful-documentation Native prose states selection role under the documentation skill.
   */
  onSelect: (id: string) => void;
}

/**
 * Render the open dropdown menu listing grouped playground examples.
 *
 * @evidence contracts/common.md#principled-implementation Renders each group heading and example button in the exact order produced by groupExamples.
 * @evidence contracts/common.md#clear-and-simple-design Pure presentational view extracted from ExamplePicker so dropdown markup is independently SSR-testable.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Renders only caller-provided groups and items with no hardcoded examples.
 * @evidence contracts/common.md#meaningful-documentation Native prose states dropdown rendering role under the documentation skill.
 */
export function ExamplePickerMenu({
  groups,
  onSelect,
}: IExamplePickerMenuProps) {
  return (
    <div className="absolute right-0 top-full z-10 mt-2 w-80 overflow-hidden rounded-xl border border-[#b9d5ee] bg-white shadow-[0_14px_42px_rgba(49,120,198,0.18)]">
      {groups.map(({ key, label, items }) => (
        <div key={key} className="border-b border-[#d8e7f4] last:border-b-0">
          <div className="bg-[#f7fbff] px-3 py-1.5 font-mono text-[10px] uppercase tracking-wider text-slate-500">
            {label}
          </div>
          {items.map((item) => (
            <button
              key={item.id}
              onClick={() => onSelect(item.id)}
              className="w-full px-3 py-2 text-left transition-colors hover:bg-[#eaf4ff]"
            >
              <div className="font-mono text-[12px] text-[#102a43]">
                {item.title}
              </div>
              <div className="mt-0.5 text-[10px] leading-snug text-slate-500">
                {item.description}
              </div>
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

/**
 * Build the outside-mousedown and Escape-key dismissal listeners for an open
 * `ExamplePicker` menu.
 *
 * @evidence contracts/common.md#principled-implementation Closes on Escape or on mousedown targets outside the picker container while leaving inside clicks open.
 * @evidence contracts/common.md#clear-and-simple-design Pure listener factory testable without document or DOM Node instances.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Checks real containment predicate rather than relying on global click hacks.
 * @evidence contracts/common.md#meaningful-documentation Native prose states dismissal rules under the documentation skill.
 */
export function createExamplePickerDismissHandlers(
  containsTarget: (target: EventTarget | null) => boolean,
  onClose: () => void,
): {
  onMouseDown: (event: { readonly target: EventTarget | null }) => void;
  onKeyDown: (event: { readonly key: string }) => void;
} {
  return {
    onMouseDown: (event) => {
      if (!containsTarget(event.target)) onClose();
    },
    onKeyDown: (event) => {
      if (event.key === "Escape") onClose();
    },
  };
}
