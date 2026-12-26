import fs from "node:fs";
import path from "node:path";

import { isPathWithin } from "../../../plugin/internal/source/isPathWithin";
import type { ITtscParsedProjectConfig } from "../../../structures/internal/ITtscParsedProjectConfig";
import { compilerIncludeDirectories } from "../input/compilerIncludeDirectories";
import { walkCompilerDirectories } from "../input/walkCompilerDirectories";
import { readJsoncFile } from "../project/readJsoncFile";

/**
 * The directory names a runtime build records, reduced to the names that can
 * change the compiler's root set.
 *
 * A raw listing treats `notes.md` beside a source as a new root. Only a name
 * the project's extensions can select is a root; every other file is omitted.
 * Directories stay, because the walk must still enter them. When the config
 * cannot be read, nothing is filtered (samchon/ttsc#2154).
 *
 * A referenced project whose `rootDir` and `composite` do not fix its source
 * root records that derived root. An unmatched file does not move it.
 *
 * @evidence contracts/common.md#principled-implementation Extensions come from the chain's effective `allowJs`, `checkJs` and `resolveJsonModule`. The source root is the common directory of the names those extensions select, and only when the config does not fix it.
 * @evidence contracts/common.md#clear-and-simple-design One namespace owns the filter and the derived root, and both the recording and the replay call it.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts An unreadable config is not filtered. A pattern the include walker cannot decide is left to that walker.
 * @evidence contracts/common.md#meaningful-documentation The prose states which names are roots and when the derived root is recorded.
 * @evidence contracts/portability.md#os-neutral-implementation Extensions are compared in lower case. Paths use the host's path API.
 * @evidence contracts/performance.md#efficient-algorithms One config read and one pass over the names of each listed directory.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each recording and replay reads the current config and directories.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The returned arrays and the root string are the caller's. No handle is kept.
 */
export namespace CompilerRootNames {
  const TYPESCRIPT = [".ts", ".tsx", ".mts", ".cts"];

  /** Gives the parsed config of a path, or throws when it cannot be read. */
  type ConfigReader = (file: string) => Readonly<Record<string, unknown>>;

  /**
   * Extensions that can be compilation roots under a config chain, or undefined
   * when the raw listing must be kept: a config cannot be read, or the command
   * line restates one of the options that decide.
   *
   * WARNING (samchon/ttsc#2460): the options are the inherited ones. A base
   * config that sets `allowJs`, or `checkJs` without it, makes a new JavaScript
   * file a root, and a listing without its name let a stored build answer for a
   * file nobody checked. A `jsconfig.json` allows JavaScript without saying so,
   * and hands that on to a config that extends it. A JSON file is a root when
   * an `include` pattern ends in `.json`, which a module resolution can allow
   * without `resolveJsonModule`.
   *
   * @param configPaths The project's config chain, base configs first.
   * @param compilerArgs The compiler arguments the project is compiled with.
   * @param read Gives the parsed config of a path; a caller that has just
   *   parsed the chain passes its own.
   * @param selection The project's resolved declarations for a branched graph.
   * @evidence contracts/common.md#principled-implementation The extensions follow the effective `allowJs`, `checkJs` and `resolveJsonModule` of the chain, as the compiler merges and defaults them.
   * @evidence contracts/common.md#clear-and-simple-design One merge of the chain decides the list.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An unreadable config or a restated option answers undefined, which keeps the raw listing.
   * @evidence contracts/common.md#meaningful-documentation The summary states both answers, and the warning why the chain is read.
   * @evidence contracts/portability.md#os-neutral-implementation The host's path API gives the file name that implies `allowJs`, compared exactly as the compiler compares it.
   * @evidence contracts/performance.md#efficient-algorithms One read per config of the chain.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each recording and replay reads the current configs.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The returned array is the caller's.
   */
  export function extensions(
    configPaths: readonly string[],
    compilerArgs: readonly string[] = [],
    read: ConfigReader = readJsoncFile,
    selection?: ITtscParsedProjectConfig["rootSelection"],
  ): readonly string[] | undefined {
    if (
      compilerArgs.some((arg) =>
        /^--?(?:allowJs|checkJs|resolveJsonModule)(?:=|$)/i.test(arg),
      )
    )
      return undefined;
    if (selection)
      return selectedExtensions(selection.options, selection.include?.entries);
    const declared = declaredOptions(configPaths, read);
    return declared && selectedExtensions(declared.options, declared.include);
  }

  /** Both the listing and the root walk use the merged project options. */
  function selectedExtensions(
    options: Record<string, unknown>,
    include: unknown,
  ): string[] {
    const names = [...TYPESCRIPT];
    if ((options.allowJs ?? options.checkJs) === true)
      names.push(".js", ".jsx", ".mjs", ".cjs");
    if (
      options.resolveJsonModule === true ||
      (options.resolveJsonModule !== false &&
        Array.isArray(include) &&
        include.some(
          (spec) => typeof spec === "string" && spec.endsWith(".json"),
        ))
    )
      names.push(".json");
    return names;
  }

  /**
   * The compiler options and `include` a config chain declares, with the
   * `allowJs` that a `jsconfig.json` implies, the nearest one winning, or
   * undefined when a config cannot be read.
   */
  function declaredOptions(
    configPaths: readonly string[],
    read: ConfigReader,
  ): { options: Record<string, unknown>; include: unknown } | undefined {
    if (configPaths.length === 0) return undefined;
    const options: Record<string, unknown> = {};
    let include: unknown;
    for (const file of configPaths) {
      let config: Readonly<Record<string, unknown>>;
      try {
        config = read(file);
      } catch {
        return undefined;
      }
      const own = { ...(config.compilerOptions as object | undefined) } as {
        allowJs?: unknown;
      };
      // Every config of this name brings its own default, also as a base and
      // over one. A null resets what is inherited, but alone it is skipped.
      if (
        path.basename(file) === "jsconfig.json" &&
        (own.allowJs === undefined ||
          (own.allowJs === null && configPaths.length === 1))
      )
        own.allowJs = true;
      Object.assign(options, own);
      if ("include" in config) include = config.include;
    }
    return { options, include };
  }

  /**
   * `files` limited to `extensions`, or the original list when there is none.
   *
   * @evidence contracts/common.md#principled-implementation A name is kept only when its extension can make it a root.
   * @evidence contracts/common.md#clear-and-simple-design One filter.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Without extensions nothing is dropped.
   * @evidence contracts/common.md#meaningful-documentation The summary states both answers.
   * @evidence contracts/portability.md#os-neutral-implementation Extensions are compared in lower case through the host's path API.
   * @evidence contracts/performance.md#efficient-algorithms Linear in the names with a set lookup.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The filter shares no work.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The returned array is the caller's.
   */
  export function select(
    files: readonly string[],
    extensions: readonly string[] | undefined,
  ): string[] {
    if (extensions === undefined) return [...files];
    return files.filter(matches(extensions));
  }

  /** Prepare the extension set once for all names in a listing or walk. */
  function matches(extensions: readonly string[]): (name: string) => boolean {
    const allowed = new Set(extensions);
    return (name) => allowed.has(path.extname(name).toLowerCase());
  }

  /**
   * The source root a referenced project infers from its selected files, or
   * undefined when `rootDir` or `composite` already fixes it or the config
   * cannot be read.
   *
   * @param configPaths The referenced project's config chain, base configs
   *   first.
   * @param read Supplies parsed configs to the option and include readers.
   * @param selection The project's resolved declarations for a branched graph.
   * @evidence contracts/common.md#principled-implementation The root is the common directory of the files the config's own include patterns and extensions select.
   * @evidence contracts/common.md#clear-and-simple-design Each directory with a matching name contributes to the common ancestor during the walk.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A fixed `rootDir` or `composite`, or an unreadable config or include set, answers undefined instead of a guess.
   * @evidence contracts/common.md#meaningful-documentation The summary states when a root is answered.
   * @evidence contracts/portability.md#os-neutral-implementation Native dirname and isPathWithin compare the walked directories and stop at the volume root.
   * @evidence contracts/performance.md#efficient-algorithms Each named file takes one existence check. Each listed directory stops at its first eligible file. The common path only moves up.
   * @evidence contracts/performance.md#reuse-equivalent-work The fixed-root decision and extension filter share the merged options. One predicate serves every directory.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The reduction keeps one current root alongside the walk and its extension set. No per-file path population survives a directory.
   */
  export function sourceRoot(
    configPaths: readonly string[],
    read: ConfigReader,
    selection?: ITtscParsedProjectConfig["rootSelection"],
  ): string | undefined {
    const config = configPaths[configPaths.length - 1];
    if (config === undefined) return undefined;
    const declared = selection
      ? { options: selection.options, include: selection.include?.entries }
      : declaredOptions(configPaths, read);
    if (
      declared === undefined ||
      typeof declared.options.rootDir === "string" ||
      declared.options.composite === true
    )
      return undefined;
    const groups = compilerIncludeDirectories(configPaths, [], read, selection);
    if (groups === undefined) return undefined;
    // Files in one directory all contribute the same ancestor (#3059).
    const eligible = matches(
      selectedExtensions(declared.options, declared.include),
    );
    let root: string | undefined;
    const contribute = (directory: string): void => {
      if (root === undefined) {
        root = directory;
        return;
      }
      while (!isPathWithin(directory, root)) {
        const parent: string = path.dirname(root);
        if (parent === root) break;
        root = parent;
      }
    };
    // Literal files have no directory listing of their own. Their parent
    // still contributes to the common root of the selected sources.
    const named = (file: string): void => {
      if (
        eligible(file) &&
        fs.statSync(file, { throwIfNoEntry: false })?.isFile()
      )
        contribute(path.dirname(file));
    };
    for (const file of groups.files) named(file);
    for (const { base, recursive } of groups.includes)
      for (const { directory, entries } of walkCompilerDirectories(
        base,
        recursive ? groups.descends : undefined,
      )) {
        if (entries?.files.some(eligible)) contribute(directory);
        else if (
          directory === base &&
          entries === undefined &&
          (!recursive || groups.mixedLiterals?.has(base))
        )
          named(base);
      }
    return root ?? path.dirname(path.resolve(config));
  }
}
