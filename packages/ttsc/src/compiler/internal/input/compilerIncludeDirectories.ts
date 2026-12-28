import path from "node:path";

import type { ITtscParsedProjectConfig } from "../../../structures/internal/ITtscParsedProjectConfig";
import { inheritRootDeclarations } from "../project/inheritRootDeclarations";
import { readJsoncFile } from "../project/readJsoncFile";
import { resolveCompilerOptionPath } from "../project/resolveCompilerOptionPath";

/**
 * The directories the compiler lists for a project, as its config chain
 * declares them, or undefined when the compiler arguments restate the type
 * options, whose values only a compiler query could tell.
 *
 * Each config can reset an inherited declaration. Only arrays pass on to
 * another branch in the compiler's `extends` merge. Their paths resolve against
 * the owning config's directory, or against the project's own one for a
 * `${configDir}` template, as the compiler resolves them. An include base is
 * listed, and below a wildcard, or below a directory an include names, every
 * directory the compiler's matcher could enter: it never enters a hidden or
 * package directory there unless a later literal names one, nor a directory a
 * literal `exclude` names. A default `exclude` is not applied: it consists of
 * the output directories, which the runtime build moves out of the project.
 * Type roots are listed only when `types` holds `"*"`, the only value that
 * makes the compiler list them. A wildcard in the last component alone never
 * requires walking an entire volume below its root (#3471).
 *
 * @param configPaths The project's config chain, base configs first.
 * @param compilerArgs The compiler arguments the project is compiled with.
 * @param read Gives the parsed config of a path; a caller that has just parsed
 *   the chain passes its own.
 * @param selection Effective declarations from the project reader. Omit only
 *   for a linear chain.
 * @returns The entries of `files`, the include bases with the descent below
 *   them, and the listed type roots.
 * @evidence contracts/common.md#principled-implementation Include, exclude, types and typeRoots are read from the config that owns each under the compiler's `extends` merge, resolved as the compiler resolves them; descent is refused only where the compiler's matcher provably never enters.
 * @evidence contracts/common.md#clear-and-simple-design One reader of the declarations behind the compiler's directory listing, shared by the build's recorded observations and the watch's registration inspection.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Restated type options and wildcard excludes are never guessed: the former returns undefined, and the latter refuse no descent.
 * @evidence contracts/common.md#meaningful-documentation The prose states which config owns each declaration, what the descent skips and when type roots are listed.
 * @evidence contracts/portability.md#os-neutral-implementation Both separators split wildcard segments. The prefix retains its last separator so native resolution preserves filesystem and drive roots. Package names compare case-insensitively.
 * @evidence contracts/performance.md#efficient-algorithms A manual chain reads each config once. Each include segment is scanned once. Literal excludes share their common ancestors in one set.
 * @evidence contracts/performance.md#reuse-equivalent-work Equal resolved bases share a walk. Recursive descent wins in either order and every pattern can admit hidden or package directories.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The result holds the include bases, the literal excludes and the type roots, and transfers to the caller.
 */
export function compilerIncludeDirectories(
  configPaths: readonly string[],
  compilerArgs: readonly string[],
  read: (file: string) => unknown = readJsoncFile,
  selection?: ITtscParsedProjectConfig["rootSelection"],
):
  | {
      files: string[];
      includes: { base: string; recursive: boolean }[];
      /**
       * Bases below which no pattern enters a directory, as `src` of
       * `src/*.ts`. Another base above one can still reach what lies below.
       */
      flat: ReadonlySet<string>;
      /**
       * Whether a pattern from this base enters a directory below it. For a
       * `flat` base it does not, although `recursive` is set there: builds
       * record their inputs by that mark.
       */
      enters: (base: string) => boolean;
      /** Recursive bases that also have a literal file pattern (#3287). */
      mixedLiterals?: ReadonlySet<string>;
      descends: {
        (directory: string, name: string): boolean;
        /** Lexical ancestors of exclusions and roots with flat patterns. */
        readonly restricted: ReadonlySet<string>;
      };
      typeRoots: string[];
    }
  | undefined {
  if (
    configPaths.length === 0 ||
    compilerArgs.some((arg) => /^--?(?:types|typeRoots)(?:=|$)/i.test(arg))
  )
    return undefined;
  const configDir = path.dirname(path.resolve(configPaths.at(-1)!));
  const { include, exclude, files, options, typeRootsDirectory } =
    selection ?? linearSelection(configPaths, read);
  const resolve = (spec: string, directory: string): string =>
    resolveCompilerOptionPath(directory, configDir, spec);
  const strings = (value: unknown): string[] =>
    Array.isArray(value)
      ? value.filter((entry): entry is string => typeof entry === "string")
      : [];

  const specs =
    include !== undefined
      ? strings(include.entries)
      : files !== undefined
        ? []
        : ["**/*"];
  // All callers walk the same bases. Merge their depth here, after accounting
  // for the literal segments of every pattern (samchon/ttsc#3058).
  const bases = new Map<string, boolean>();
  const flat = new Set<string>();
  let mixedLiterals: Set<string> | undefined;
  const includeDir = include?.directory ?? configDir;
  let allowHidden = false;
  let allowPackages = false;
  for (const spec of specs) {
    const segments = spec.split(/[\\/]/);
    const wildcard = segments.findIndex((segment) => /[*?]/.test(segment));
    if (wildcard === -1) {
      const base = resolve(spec, includeDir);
      // A final name without an extension implies a recursive glob.
      const recursive = !path.basename(base).includes(".");
      const prior = bases.get(base);
      if (prior === undefined) bases.set(base, recursive);
      else if (prior && !recursive) (mixedLiterals ??= new Set()).add(base);
      if (recursive) flat.delete(base);
      continue;
    }
    // The separator distinguishes / from an empty relative prefix, and C:/
    // from the current directory on drive C (#3471).
    const prefix =
      wildcard === 0 ? "." : segments.slice(0, wildcard).join("/") + "/";
    const base = resolve(prefix, includeDir);
    const prior = bases.get(base);
    if (prior === false) (mixedLiterals ??= new Set()).add(base);
    if (wildcard + 1 !== segments.length) flat.delete(base);
    else if (prior !== true) flat.add(base);
    bases.set(base, true);
    for (let i = wildcard; i < segments.length; i++) {
      const segment = segments[i]!;
      allowHidden ||= segment.startsWith(".");
      allowPackages ||= PACKAGE_FOLDERS.has(segment.toLowerCase());
    }
  }
  const excluded = new Set(
    exclude === undefined
      ? []
      : strings(exclude.entries)
          .map((spec) => spec.replace(/(?:[\\/]\*\*)+[\\/]?$/, ""))
          .filter((spec) => !/[*?]/.test(spec))
          .map((spec) => resolve(spec, exclude.directory)),
  );
  // A recursive walk from another base can pass through an ordinary flat base.
  // A volume root has no such ancestor.
  const flatRoots = new Set(
    [...flat].filter((base) => path.dirname(base) === base),
  );
  // Everywhere else, descending depends on the child name alone. Aliases
  // there can share the traversal of the same physical subtree (#3551).
  const restricted = new Set<string>();
  for (const entry of excluded)
    for (
      let parent = path.dirname(entry);
      !restricted.has(parent);
      parent = path.dirname(parent)
    )
      restricted.add(parent);
  for (const root of flatRoots) restricted.add(root);

  const typeRoots: string[] = [];
  if (strings(options.types).includes("*"))
    if (Array.isArray(options.typeRoots))
      for (const root of strings(options.typeRoots))
        typeRoots.push(resolve(root, typeRootsDirectory!));
    else
      for (let directory = configDir; ; ) {
        typeRoots.push(path.join(directory, "node_modules", "@types"));
        const parent = path.dirname(directory);
        if (parent === directory) break;
        directory = parent;
      }

  return {
    files:
      files === undefined
        ? []
        : strings(files.entries).map((spec) => resolve(spec, files.directory)),
    includes: Array.from(bases, ([base, recursive]) => ({ base, recursive })),
    flat,
    enters: (base) => bases.get(base) === true && !flat.has(base),
    mixedLiterals,
    descends: Object.assign(
      (directory: string, name: string) =>
        !flatRoots.has(directory) &&
        (allowHidden || !name.startsWith(".")) &&
        (allowPackages || !PACKAGE_FOLDERS.has(name.toLowerCase())) &&
        !excluded.has(path.join(directory, name)),
      { restricted },
    ),
    typeRoots,
  };
}

/** Read a linear chain where a local reset always drops the previous value. */
function linearSelection(
  files: readonly string[],
  read: (file: string) => unknown,
): NonNullable<ITtscParsedProjectConfig["rootSelection"]> {
  const options: Record<string, unknown> = {};
  let roots: ReturnType<typeof inheritRootDeclarations> = {};
  let typeRootsDirectory: string | undefined;
  for (const file of files) {
    let config: unknown;
    try {
      config = read(file);
    } catch {
      continue;
    }
    if (typeof config !== "object" || config === null) continue;
    const directory = path.dirname(path.resolve(file));
    const declared = config as Record<string, unknown>;
    roots = inheritRootDeclarations(declared, directory, [roots]);
    const own = declared.compilerOptions as Record<string, unknown> | null;
    if (own?.types !== undefined) options.types = own.types;
    if (own?.typeRoots !== undefined) {
      options.typeRoots = own.typeRoots;
      typeRootsDirectory = directory;
    }
  }
  return { ...roots, options, typeRootsDirectory };
}

/** The package directories no include wildcard enters. */
const PACKAGE_FOLDERS = new Set([
  "node_modules",
  "bower_components",
  "jspm_packages",
]);
