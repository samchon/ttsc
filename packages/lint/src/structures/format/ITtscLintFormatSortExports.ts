import type { ITtscLintFormatSortImports } from "./ITtscLintFormatSortImports";

/**
 * Options for `format.sortExports`. The formatter orders named export lists by
 * public name with inline type specifiers last. It sorts consecutive
 * re-exports, including star re-exports, by group and module specifier. Enable
 * this option where re-exported modules can evaluate in any order.
 *
 * @evidence contracts/common.md#principled-implementation Public names determine named specifier order and module specifiers determine re-export order. The caller opts in to dependency evaluation reordering, and declaration ordering preserves source order within each side.
 * @evidence contracts/common.md#clear-and-simple-design One options record controls export ordering and reuses the import group syntax. The exported-first partition can be disabled independently of sorting export statements.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Settings correspond to the native format block, with explicit defaults and no consumer-specific exceptions.
 * @evidence contracts/common.md#meaningful-documentation The comments explain sort keys, evaluation order, grouping, and default option behavior.
 */
export interface ITtscLintFormatSortExports {
  /**
   * Re-export groups. Uses the same syntax as `sortImports.order`. `<TYPES>`
   * matches declarations written as `export type`. The default places Node
   * built-ins first, then external specifiers, then relative specifiers.
   */
  order?: ITtscLintFormatSortImports["order"];

  /**
   * Use case-sensitive comparison for export names and module specifiers.
   *
   * @default false
   */
  caseSensitive?: boolean;

  /**
   * Move exported declarations above local declarations within each movable
   * run. Each side keeps its original order.
   *
   * @default true
   */
  exportedFirst?: boolean;
}
