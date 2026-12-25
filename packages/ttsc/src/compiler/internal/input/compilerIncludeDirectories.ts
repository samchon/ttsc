import path from "node:path";

import { readJsoncFile } from "../project/readJsoncFile";
import { resolveCompilerOptionPath } from "../project/resolveCompilerOptionPath";

/**
 * The directories the compiler lists for a project, as its config chain
 * declares them, or undefined when the compiler arguments restate the type
 * options, whose values only a compiler query could tell.
 *
 * Each declaration is taken from the config nearest the project that has it,
 * whatever its value, and `include`, `exclude` and `files` take effect only as
 * arrays, as the compiler merges them through `extends`. Their paths resolve
 * against the owning config's directory, or against the project's own one for a
 * `${configDir}` template, as the compiler resolves them. An include base is
 * listed, and below a wildcard, or below a directory an include names, every
 * directory the compiler's matcher could enter: it never enters a hidden or
 * package directory there unless a later literal names one, nor a directory a
 * literal `exclude` names. A default `exclude` is not applied: it consists of
 * the output directories, which the runtime build moves out of the project.
 * Type roots are listed only when `types` holds `"*"`, the only value that
 * makes the compiler list them.
 *
 * @param configPaths The project's config chain, base configs first.
 * @param compilerArgs The compiler arguments the project is compiled with.
 * @param read Gives the parsed config of a path; a caller that has just parsed
 *   the chain passes its own.
 * @returns The entries of `files`, the include bases with the descent below
 *   them, and the listed type roots.
 * @evidence contracts/common.md#principled-implementation Include, exclude, types and typeRoots are read from the config that owns each under the compiler's `extends` merge, resolved as the compiler resolves them; descent is refused only where the compiler's matcher provably never enters.
 * @evidence contracts/common.md#clear-and-simple-design One reader of the declarations behind the compiler's directory listing, shared by the build's recorded observations and the watch's registration inspection.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Restated type options and wildcard excludes are never guessed: the former returns undefined, and the latter refuse no descent.
 * @evidence contracts/common.md#meaningful-documentation The prose states which config owns each declaration, what the descent skips and when type roots are listed.
 * @evidence contracts/portability.md#os-neutral-implementation Both separators split wildcard segments and resolve literal config paths through resolveCompilerOptionPath. Package names compare case-insensitively.
 * @evidence contracts/performance.md#efficient-algorithms Read each config once and scan its include segments once. Map and set lookups are expected constant time apart from the path text.
 * @evidence contracts/performance.md#reuse-equivalent-work Equal resolved bases share a walk. Recursive descent wins in either order and every pattern can admit hidden or package directories.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The result holds the include bases, the literal excludes and the type roots, and transfers to the caller.
 */
export function compilerIncludeDirectories(
  configPaths: readonly string[],
  compilerArgs: readonly string[],
  read: (file: string) => unknown = readJsoncFile,
):
  | {
      files: string[];
      includes: { base: string; recursive: boolean }[];
      descends: (directory: string, name: string) => boolean;
      typeRoots: string[];
    }
  | undefined {
  if (
    configPaths.length === 0 ||
    compilerArgs.some((arg) => /^--?(?:types|typeRoots)(?:=|$)/i.test(arg))
  )
    return undefined;
  const chain = [...configPaths].reverse().map((file) => {
    let config: unknown;
    try {
      config = read(file);
    } catch {
      config = undefined;
    }
    const declared = (
      typeof config === "object" && config !== null ? config : {}
    ) as {
      include?: unknown;
      exclude?: unknown;
      files?: unknown;
      compilerOptions?: unknown;
    };
    const options = (
      typeof declared.compilerOptions === "object" &&
      declared.compilerOptions !== null
        ? declared.compilerOptions
        : {}
    ) as { types?: unknown; typeRoots?: unknown };
    return { directory: path.dirname(path.resolve(file)), declared, options };
  });
  const configDir = chain[0]!.directory;
  const resolve = (spec: string, directory: string): string =>
    resolveCompilerOptionPath(directory, configDir, spec);
  const strings = (value: unknown): string[] =>
    Array.isArray(value)
      ? value.filter((entry): entry is string => typeof entry === "string")
      : [];

  // The nearest config that has a member owns it, whatever its value, and
  // only an array value takes effect.
  const owner = (member: "include" | "exclude" | "files") => {
    const found = chain.find(({ declared }) => member in declared);
    return found !== undefined && Array.isArray(found.declared[member])
      ? found
      : undefined;
  };
  const includeOwner = owner("include");
  const specs =
    includeOwner !== undefined
      ? strings(includeOwner.declared.include)
      : owner("files") !== undefined
        ? []
        : ["**/*"];
  // All callers walk the same bases. Merge their depth here, after accounting
  // for the literal segments of every pattern (samchon/ttsc#3058).
  const bases = new Map<string, boolean>();
  const includeDir = (includeOwner ?? chain[0]!).directory;
  let allowHidden = false;
  let allowPackages = false;
  for (const spec of specs) {
    const segments = spec.split(/[\\/]/);
    const wildcard = segments.findIndex((segment) => /[*?]/.test(segment));
    if (wildcard === -1) {
      const base = resolve(spec, includeDir);
      // A final name without an extension implies a recursive glob.
      if (!bases.has(base)) bases.set(base, !path.basename(base).includes("."));
      continue;
    }
    const prefix = segments.slice(0, wildcard).join("/") || ".";
    bases.set(resolve(prefix, includeDir), true);
    for (let i = wildcard; i < segments.length; i++) {
      const segment = segments[i]!;
      allowHidden ||= segment.startsWith(".");
      allowPackages ||= PACKAGE_FOLDERS.has(segment.toLowerCase());
    }
  }
  const excludeOwner = owner("exclude");
  const excluded = new Set(
    excludeOwner === undefined
      ? []
      : strings(excludeOwner.declared.exclude)
          .map((spec) => spec.replace(/(?:[\\/]\*\*)+[\\/]?$/, ""))
          .filter((spec) => !/[*?]/.test(spec))
          .map((spec) => resolve(spec, excludeOwner.directory)),
  );

  const typesOwner = chain.find(({ options }) => options.types !== undefined);
  const rootsOwner = chain.find(
    ({ options }) => options.typeRoots !== undefined,
  );
  const typeRoots: string[] = [];
  if (strings(typesOwner?.options.types).includes("*"))
    if (Array.isArray(rootsOwner?.options.typeRoots))
      for (const root of strings(rootsOwner.options.typeRoots))
        typeRoots.push(resolve(root, rootsOwner.directory));
    else
      for (let directory = configDir; ; ) {
        typeRoots.push(path.join(directory, "node_modules", "@types"));
        const parent = path.dirname(directory);
        if (parent === directory) break;
        directory = parent;
      }

  const filesOwner = owner("files");
  return {
    files:
      filesOwner === undefined
        ? []
        : strings(filesOwner.declared.files).map((spec) =>
            resolve(spec, filesOwner.directory),
          ),
    includes: Array.from(bases, ([base, recursive]) => ({ base, recursive })),
    descends: (directory, name) =>
      (allowHidden || !name.startsWith(".")) &&
      (allowPackages || !PACKAGE_FOLDERS.has(name.toLowerCase())) &&
      !excluded.has(path.join(directory, name)),
    typeRoots,
  };
}

/** The package directories no include wildcard enters. */
const PACKAGE_FOLDERS = new Set([
  "node_modules",
  "bower_components",
  "jspm_packages",
]);
