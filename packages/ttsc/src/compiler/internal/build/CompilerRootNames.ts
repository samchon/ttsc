import path from "node:path";

import { compilerIncludeDirectories } from "../input/compilerIncludeDirectories";
import { listCompilerEntries } from "../input/listCompilerEntries";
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
 * @evidence contracts/common.md#principled-implementation Extensions come from the config's own `allowJs` and `resolveJsonModule`. The source root is the common directory of the names those extensions select, and only when the config does not fix it.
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

  /**
   * Extensions that can be compilation roots under `config`, or undefined when
   * the config cannot be read and the raw listing must be kept.
   *
   * @evidence contracts/common.md#principled-implementation The extensions follow the config's own `allowJs` and `resolveJsonModule`.
   * @evidence contracts/common.md#clear-and-simple-design One config read decides the list.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An unreadable config answers undefined, which keeps the raw listing.
   * @evidence contracts/common.md#meaningful-documentation The summary states both answers.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Only option values are read; no path is compared.
   * @evidence contracts/performance.md#efficient-algorithms One config read.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each recording and replay reads the current config.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The returned array is the caller's.
   */
  export function extensions(config: string): readonly string[] | undefined {
    let parsed: unknown;
    try {
      parsed = readJsoncFile(config);
    } catch {
      return undefined;
    }
    const options = (
      typeof parsed === "object" && parsed !== null
        ? (parsed as { compilerOptions?: unknown }).compilerOptions
        : undefined
    ) as { allowJs?: unknown; resolveJsonModule?: unknown } | undefined;
    const names = [...TYPESCRIPT];
    if (options?.allowJs === true) names.push(".js", ".jsx", ".mjs", ".cjs");
    if (options?.resolveJsonModule === true) names.push(".json");
    return names;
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
    const allowed = new Set(extensions);
    return files.filter((name) =>
      allowed.has(path.extname(name).toLowerCase()),
    );
  }

  /**
   * The source root a referenced project infers from its selected files, or
   * undefined when `rootDir` or `composite` already fixes it or the config
   * cannot be read.
   *
   * @evidence contracts/common.md#principled-implementation The root is the common directory of the files the config's own include patterns and extensions select.
   * @evidence contracts/common.md#clear-and-simple-design One walk of the include directories, then one common-ancestor pass.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A fixed `rootDir` or `composite`, or an unreadable config or include set, answers undefined instead of a guess.
   * @evidence contracts/common.md#meaningful-documentation The summary states when a root is answered.
   * @evidence contracts/portability.md#os-neutral-implementation Paths are joined and compared with the host's path API.
   * @evidence contracts/performance.md#efficient-algorithms Each include directory is listed once.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each recording and replay derives the current root.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The walk's lists are released when it returns.
   */
  export function sourceRoot(
    configPaths: readonly string[],
  ): string | undefined {
    const config = configPaths[configPaths.length - 1];
    if (config === undefined) return undefined;
    let parsed: unknown;
    try {
      parsed = readJsoncFile(config);
    } catch {
      return undefined;
    }
    const options = (
      typeof parsed === "object" && parsed !== null
        ? (parsed as { compilerOptions?: unknown }).compilerOptions
        : undefined
    ) as { rootDir?: unknown; composite?: unknown } | undefined;
    if (typeof options?.rootDir === "string" || options?.composite === true)
      return undefined;
    const groups = compilerIncludeDirectories(configPaths, []);
    if (groups === undefined) return undefined;
    const allowed = extensions(config);
    const files: string[] = [];
    const pending = groups.includes.map((include) => ({
      directory: include.base,
      recursive: include.recursive,
    }));
    const seen = new Set<string>();
    while (pending.length !== 0) {
      const current = pending.pop()!;
      if (seen.has(current.directory)) continue;
      seen.add(current.directory);
      const entries = listCompilerEntries(current.directory);
      if (entries === undefined) continue;
      for (const name of select(entries.files, allowed))
        files.push(path.join(current.directory, name));
      if (!current.recursive) continue;
      for (const name of entries.directories)
        if (groups.descends(current.directory, name))
          pending.push({
            directory: path.join(current.directory, name),
            recursive: true,
          });
    }
    if (files.length === 0) return path.dirname(path.resolve(config));
    let root = path.dirname(files[0]!);
    for (const file of files) {
      while (
        root !== path.dirname(root) &&
        path.relative(root, path.dirname(file)).startsWith("..")
      )
        root = path.dirname(root);
    }
    return root;
  }
}
