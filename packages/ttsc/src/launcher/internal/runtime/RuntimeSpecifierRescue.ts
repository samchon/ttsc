import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { RuntimeFilesystem } from "./RuntimeFilesystem";

/**
 * Pure specifier-rescue and TypeScript-source classification helpers used by
 * `installRuntimeHooks` when Node's default resolver rejects a missing emitted
 * `.js`/extensionless relative or absolute specifier.
 *
 * @evidence contracts/common.md#principled-implementation Maps emitted JavaScript extensions back to TypeScript source extensions and probes extensionless / directory-index candidates only after Node's own resolution fails, preserving URL `?query` and `#hash` suffixes.
 * @evidence contracts/common.md#clear-and-simple-design Isolates pure specifier normalization, extension mapping and candidate probing from module-hook registration state.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Never perturbs successful Node resolutions or invents candidates for bare package specifiers; invalid `file:` URLs return `null` so Node's own error stands.
 * @evidence contracts/common.md#meaningful-documentation Native prose states the three rescued specifier shapes, URL suffix preservation and case-insensitive extension classification.
 * @evidence contracts/portability.md#os-neutral-implementation Uses Node `fileURLToPath`, `pathToFileURL`, `path.resolve` and case-normalized extension checks identically across POSIX and Windows.
 * @evidence contracts/performance.md#efficient-algorithms Constant-bounded probe lists (at most 2 JS->TS substitutions or 7 extension + 7 index probes) with O(1) map lookup.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure lookup over caller-supplied paths; hook callers own module caches.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains only static extension tables and allocates no handles.
 */
export namespace RuntimeSpecifierRescue {
  /** Source/JS extensions probed when an extensionless relative import fails. */
  export const RESOLVABLE_EXTENSIONS = [
    ".ts",
    ".tsx",
    ".mts",
    ".cts",
    ".js",
    ".mjs",
    ".cjs",
  ] as const;

  /** TypeScript source extensions runtime hooks compile. */
  export const TYPESCRIPT_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts"] as const;

  /**
   * Map the JavaScript extension a relative `specifier` carries to the
   * TypeScript source extensions tsgo would have emitted it from. Running from
   * source, a `"./x.js"` import (whether authored or rewritten from `"./x.ts"`
   * by `--rewriteRelativeImportExtensions`) has no `.js` on disk — only
   * `./x.ts`.
   */
  export const JS_TO_TS_EXTENSIONS: ReadonlyMap<string, readonly string[]> =
    new Map([
      [".js", [".ts", ".tsx"]],
      [".jsx", [".tsx"]],
      [".mjs", [".mts"]],
      [".cjs", [".cts"]],
    ]);

  /**
   * Candidate TypeScript sources that can satisfy one missing JavaScript
   * spelling.
   *
   * @evidence contracts/common.md#principled-implementation Maps `.js`/`.jsx`/`.mjs`/`.cjs` case-insensitively to their exact TypeScript source counterparts.
   * @evidence contracts/common.md#clear-and-simple-design One map lookup plus stem concatenation.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Returns an empty list for non-JavaScript extensions.
   * @evidence contracts/common.md#meaningful-documentation States candidate source mapping purpose.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure extension string manipulation.
   * @evidence contracts/performance.md#efficient-algorithms Constant-time map lookup producing at most 2 strings.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure string helper.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Allocates at most 2 strings.
   */
  export function typescriptSourcesForJavaScriptSpecifier(
    file: string,
  ): string[] {
    const extension = path.extname(file).toLowerCase();
    const substitutions = JS_TO_TS_EXTENSIONS.get(extension);
    if (substitutions === undefined) return [];
    const stem = file.slice(0, file.length - extension.length);
    return substitutions.map((candidate) => stem + candidate);
  }

  /**
   * Rescue a `specifier` that Node's resolver rejected: map a JavaScript
   * extension back to its TypeScript source, or probe candidate extensions /
   * directory indexes for an extensionless form. Returns a `file:` URL for the
   * first match, or `null` when nothing matches.
   *
   * Handles three shapes:
   *
   * - A relative specifier (`./x`) resolved against a `file:` parent — a normal
   *   `import`/`require` inside a served module. An `import` names it as a URL,
   *   as it does an absolute path, so `%20` is a space there and `#` ends the
   *   path. In a `require` both are plain text;
   * - A `file:` URL, as `new URL("./x.js", import.meta.url)` gives to `import()`
   *   and to a `Worker` (samchon/ttsc#2547);
   * - An already-absolute specifier with no parent — the main entry of a
   *   `child_process.fork(__dirname + "/servant.js")`.
   *
   * @evidence contracts/common.md#principled-implementation Distinguishes URL-encoded ESM specifiers from plain-text CommonJS paths and preserves `?query`/`#hash` identity suffixes.
   * @evidence contracts/common.md#clear-and-simple-design One pure probe sequence with injectable `isFile` predicate for unit testing.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Returns `null` for bare specifiers, invalid `file:` URLs and concrete non-JS extensions so Node's original error stands.
   * @evidence contracts/common.md#meaningful-documentation Documents all three rescued specifier shapes and URL vs CJS semantics.
   * @evidence contracts/portability.md#os-neutral-implementation Uses Node URL and path APIs without platform branches.
   * @evidence contracts/performance.md#efficient-algorithms Bounded extension/index probe order stopping at the first existing regular file.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Resolution results are owned by Node and caller hooks.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains no state or handles.
   */
  export function probeRescuableSpecifier(
    specifier: string,
    parentURL: string | undefined,
    imported: boolean,
    isFile: (candidate: string) => boolean = RuntimeFilesystem.isFile,
  ): string | null {
    const relative = isRelativeSpecifier(specifier);
    const inFile = parentURL?.startsWith("file:") === true;
    if (relative && !inFile) return null;
    const url =
      imported &&
      (/^file:/i.test(specifier) ||
        (inFile && (relative || specifier.startsWith("/"))));
    const suffixStart = url ? specifier.search(/[?#]/) : -1;
    const suffix = suffixStart === -1 ? "" : specifier.slice(suffixStart);
    const pathname =
      suffixStart === -1 ? specifier : specifier.slice(0, suffixStart);
    let base: string;
    if (url) {
      const named = pathOfFileURL(pathname, parentURL);
      if (named === null) return null;
      base = named;
    } else if (relative) {
      base = path.resolve(path.dirname(fileURLToPath(parentURL!)), pathname);
    } else if (path.isAbsolute(pathname)) {
      base = pathname;
    } else {
      return null;
    }
    const withSuffix = (candidate: string): string =>
      pathToFileURL(candidate).href + suffix;

    const jsExtension = path.extname(base).toLowerCase();
    const tsExtensions = JS_TO_TS_EXTENSIONS.get(jsExtension);
    if (tsExtensions !== undefined) {
      const stem = base.slice(0, base.length - jsExtension.length);
      for (const extension of tsExtensions) {
        const candidate = stem + extension;
        if (isFile(candidate)) {
          return withSuffix(candidate);
        }
      }
      return null;
    }
    if (hasConcreteExtension(pathname)) {
      return null;
    }
    for (const extension of RESOLVABLE_EXTENSIONS) {
      const candidate = base + extension;
      if (isFile(candidate)) {
        return withSuffix(candidate);
      }
    }
    for (const extension of RESOLVABLE_EXTENSIONS) {
      const candidate = path.join(base, `index${extension}`);
      if (isFile(candidate)) {
        return withSuffix(candidate);
      }
    }
    return null;
  }

  /**
   * The path a file URL names, or `null` for one that names no path, such as an
   * encoded separator. Node's own error then stands.
   *
   * @evidence contracts/common.md#principled-implementation Converts `file:` URLs through Node's canonical `new URL` and `fileURLToPath`, rejecting malformed encodings cleanly.
   * @evidence contracts/common.md#clear-and-simple-design Single try/catch wrapper returning `string | null`.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Never strips `file://` manually.
   * @evidence contracts/common.md#meaningful-documentation States `null` return for unconvertible URLs.
   * @evidence contracts/portability.md#os-neutral-implementation `fileURLToPath` handles Windows drive letters and POSIX roots natively.
   * @evidence contracts/performance.md#efficient-algorithms Constant-time URL parse and path conversion.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure URL conversion.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
  export function pathOfFileURL(
    specifier: string,
    parentURL?: string,
  ): string | null {
    try {
      return path.resolve(fileURLToPath(new URL(specifier, parentURL)));
    } catch {
      return null;
    }
  }

  /**
   * True when `specifier` is a relative dot-segment module specifier.
   *
   * @evidence contracts/common.md#principled-implementation Matches exact Node relative-specifier syntax (`.`, `..`, `./*`, `../*`).
   * @evidence contracts/common.md#clear-and-simple-design Four literal prefix/equality checks.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Never confuses bare packages like `.hidden` with relative specifiers.
   * @evidence contracts/common.md#meaningful-documentation States relative dot-segment predicate.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure string check.
   * @evidence contracts/performance.md#efficient-algorithms Constant-time string checks.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure predicate.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
  export function isRelativeSpecifier(specifier: string): boolean {
    return (
      specifier === "." ||
      specifier === ".." ||
      specifier.startsWith("./") ||
      specifier.startsWith("../")
    );
  }

  /**
   * True when `specifier` already carries an extension Node can load directly.
   *
   * @evidence contracts/common.md#principled-implementation Case-insensitively recognizes concrete JS, TS, JSON and native addon extensions so rescue does not append extra extensions onto them.
   * @evidence contracts/common.md#clear-and-simple-design Single anchored regular expression.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No heuristic substring scans.
   * @evidence contracts/common.md#meaningful-documentation States concrete-extension predicate.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure string match.
   * @evidence contracts/performance.md#efficient-algorithms Constant-time suffix regex check.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure predicate.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
  export function hasConcreteExtension(specifier: string): boolean {
    return /\.(?:[cm]?jsx?|json|node|[cm]?tsx?)$/i.test(specifier);
  }

  /**
   * True when `filename` ends with a TypeScript source extension (`.ts`,
   * `.tsx`, `.mts`, `.cts`), matched case-insensitively to align with
   * `hasConcreteExtension` and `JS_TO_TS_EXTENSIONS`.
   *
   * @evidence contracts/common.md#principled-implementation Matches TypeScript source extensions case-insensitively, matching `hasConcreteExtension` and `JS_TO_TS_EXTENSIONS`.
   * @evidence contracts/common.md#clear-and-simple-design Lowercases once and checks against `TYPESCRIPT_EXTENSIONS`.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Only accepts the four TypeScript source extensions.
   * @evidence contracts/common.md#meaningful-documentation Names all four extensions and case-insensitive alignment.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure string check.
   * @evidence contracts/performance.md#efficient-algorithms Constant-time extension lookup via `path.extname`.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure predicate.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
  export function isTypeScriptSource(filename: string): boolean {
    const extension = path.extname(filename).toLowerCase();
    return (TYPESCRIPT_EXTENSIONS as readonly string[]).includes(extension);
  }
}
