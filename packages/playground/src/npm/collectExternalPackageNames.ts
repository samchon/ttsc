import { BUILT_IN_PLAYGROUND_PACKAGES } from "./BUILT_IN_PLAYGROUND_PACKAGES";
import type { ModuleToken } from "./internal/ModuleToken";
import { tokenizeModule } from "./internal/tokenizeModule";
import { packageNameFromSpecifier } from "./packageNameFromSpecifier";

/**
 * Scan `source` for `import` / `require` specifiers and return the unique
 * sorted list of bare npm package names that are not in `ignoredPackages`.
 *
 * This is a lexical discovery pass, not name binding: a locally shadowed direct
 * require call still looks like a dependency request. Computed strings are
 * omitted.
 *
 * Static arguments are quoted strings and substitution-free, escape-free
 * templates (`require(`x`)`, `import(`x`)`). Deliberate limits of the
 * TypeScript-source lane: JSX is not lexed (the playground entry is a `.ts`
 * file), so quote or `import` text in JSX children can be misread; a type
 * argument between the callee and its parenthesis (`require<T>("x")`) is not
 * recognized because `require` is not generic; and a source-phase import
 * (`import source x from "y"`) collects `y`, the package it loads.
 *
 * @evidence contracts/common.md#principled-implementation Tokenization distinguishes executable quoted and static-template specifiers from inert comments, strings and regex bodies; package-name normalization and a Set produce unique sorted install requests. Lexical discovery does not resolve shadowed require bindings.
 * @evidence contracts/common.md#clear-and-simple-design Lexer, module-construct recognition and package filtering are separate local responsibilities, without importing the full compiler into browser keystroke discovery.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Ignored package names are explicit caller policy; source matching does not fabricate dependency results for known examples.
 * @evidence contracts/common.md#meaningful-documentation Native prose states discovery domain and binding limitations; helper comments explain which literals count as a specifier.
 */
export function collectExternalPackageNames(
  source: string,
  ignoredPackages: Iterable<string> = BUILT_IN_PLAYGROUND_PACKAGES,
): string[] {
  const ignored = new Set(ignoredPackages);
  const found = new Set<string>();
  for (const specifier of collectModuleSpecifiers(source)) {
    const packageName = packageNameFromSpecifier(specifier);
    if (packageName && !ignored.has(packageName)) found.add(packageName);
  }
  return [...found].sort();
}

/**
 * Collect the string specifiers of every executable module-loading construct in
 * `source`: `import`/`export ... from`, side-effect `import "x"`, dynamic
 * `import("x")`, `require("x")`, and `require?.("x")` calls.
 *
 * The scan tokenizes `source` first so import/export/require lookalikes that
 * live inside comments, string or template contents, or regular-expression
 * literals never become package requests — only real code-level string
 * arguments are returned. Specifiers that cannot be resolved statically (a
 * template-literal or computed argument) are intentionally skipped so inert
 * text cannot drive a network install.
 */
function collectModuleSpecifiers(source: string): string[] {
  const tokens = tokenizeModule(source);
  const out: string[] = [];
  // A quoted literal only; `import "x"` and `from "x"` cannot take a template.
  const asQuoted = (token: ModuleToken | undefined): string | null =>
    token && token.kind === "string" && !token.template ? token.value : null;
  // A call argument may also be a static template: `require(`x`)`.
  const asString = (token: ModuleToken | undefined): string | null =>
    token && token.kind === "string" ? token.value : null;
  const isOpenParen = (token: ModuleToken | undefined): boolean =>
    token !== undefined && token.kind === "punct" && token.value === "(";

  const isOptionalChain = (token: ModuleToken | undefined): boolean =>
    token !== undefined && token.kind === "punct" && token.value === "?.";

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token || token.kind !== "word") continue;

    if (token.value === "require") {
      // `obj.require(...)` is an unrelated method call, not CommonJS require.
      if (token.member) continue;
      const optional =
        isOptionalChain(tokens[i + 1]) && isOpenParen(tokens[i + 2]);
      if (isOpenParen(tokens[i + 1]) || optional) {
        const spec = asString(tokens[i + (optional ? 3 : 2)]);
        if (spec !== null) out.push(spec);
      }
      continue;
    }

    if (token.value === "import" || token.value === "export") {
      // `foo.import(...)` / `import.meta` are not module-loading imports.
      if (token.value === "import" && token.member) continue;
      // Dynamic `import("x")`.
      if (token.value === "import" && isOpenParen(tokens[i + 1])) {
        const spec = asString(tokens[i + 2]);
        if (spec !== null) out.push(spec);
        continue;
      }
      // Side-effect `import "x"`.
      if (token.value === "import") {
        const bare = asQuoted(tokens[i + 1]);
        if (bare !== null) {
          out.push(bare);
          continue;
        }
      }
      // `import ... from "x"` / `export ... from "x"`.
      const spec = findFromSpecifier(tokens, i + 1);
      if (spec !== null) out.push(spec);
    }
  }
  return out;
}

/**
 * From token index `start`, find the specifier of a `... from "x"` clause,
 * bounded to the current statement. Stops at a `;` terminator or the start of
 * another `import`/`export` so a local `export const x = ...` never borrows a
 * later statement's `from`. A binding may be named `from` too, so only the one
 * before a string counts.
 */
function findFromSpecifier(
  tokens: readonly ModuleToken[],
  start: number,
): string | null {
  for (let i = start; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token) break;
    if (token.kind === "punct" && token.value === ";") return null;
    if (
      token.kind === "word" &&
      (token.value === "import" || token.value === "export")
    )
      return null;
    if (token.kind === "word" && token.value === "from") {
      const next = tokens[i + 1];
      if (next?.kind === "string" && !next.template) return next.value;
    }
  }
  return null;
}
