import type { ITtscLintFormat } from "./structures/format/ITtscLintFormat";

/**
 * Documented defaults for the `format` block's _always-on_ rules
 * (`format/semi`, `format/quotes`, `format/arrow-parens`,
 * `format/bracket-spacing`, `format/quote-props`, `format/trailing-comma`,
 * `format/print-width`).
 *
 * Exported so users can spread defaults next to overrides:
 *
 * ```ts
 * import { type ITtscLintConfig, defaultFormat } from "@ttsc/lint";
 *
 * export default {
 *   format: { ...defaultFormat, printWidth: 100 },
 * } satisfies ITtscLintConfig;
 * ```
 *
 * The values mirror Prettier 1:1 except for the documented `endOfLine`
 * narrowing (no `"cr"` / `"auto"`).
 *
 * Enable import or export sorting explicitly with `sortImports` or
 * `sortExports`. Set `jsDoc: false` to disable JSDoc normalization.
 */
export const defaultFormat = Object.freeze({
  severity: "off",
  semi: true,
  singleQuote: false,
  arrowParens: "always",
  bracketSpacing: true,
  quoteProps: "as-needed",
  trailingComma: "all",
  printWidth: 80,
  tabWidth: 2,
  useTabs: false,
  endOfLine: "lf",
} satisfies ITtscLintFormat);
