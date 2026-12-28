import fs from "node:fs";
import path from "node:path";

import { isMissingPathError } from "../../../system/path/isMissingPathError";
import { readJsonFile } from "./readJsonFile";

/**
 * Select the config an `extends` that names a package reads, by TypeScript-Go's
 * own rule (`resolveConfig` in its module resolver).
 *
 * Each `node_modules` above the declaring config is asked in turn. A package's
 * `exports` come first, then `package.json#tsconfig`, then `tsconfig.json`. No
 * entry point takes part, so a preset without a `tsconfig` field, such as
 * `@tsconfig/node20`, still names a config (samchon/ttsc#2602).
 *
 * Only what manifests and files decide alone is answered. A conditional export,
 * `typesVersions`, Plug'n'Play, a package that names itself, an import map, a
 * script extension and an unreadable manifest answer nothing, and the caller
 * asks Node instead.
 *
 * WARNING: `inputs` names every file whose presence, text or target the answer
 * rests on. Stored builds are proven by them, so a new step of the rule must
 * record what it asks (samchon/ttsc#2602).
 *
 * @param tsconfig The declaring config, by its physical path.
 * @param specifier The `extends` value with `/` separators.
 * @returns The selected file under its lexical path and the inputs of the
 *   selection in the order asked, or undefined when this rule cannot decide.
 * @evidence contracts/common.md#principled-implementation The order follows the compiler's resolver: exports, the tsconfig field with its file and directory forms, then tsconfig.json, one node_modules after another. A shape outside that order is left undecided.
 * @evidence contracts/common.md#clear-and-simple-design One walk over the directories and one ordered candidate list in each, with the inputs recorded where they are asked.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No package is named, and an uncertain manifest yields no answer rather than a guess.
 * @evidence contracts/common.md#meaningful-documentation The paragraphs give the order and what stays undecided, and the warning says what rests on the inputs.
 * @evidence contracts/portability.md#os-neutral-implementation Specifiers and manifest values use `/`; node:path joins and walks the native directories.
 * @evidence contracts/performance.md#efficient-algorithms One stat per ancestor for its node_modules, a fixed number of stats in each one that exists, and one parse of the scope and of the package manifest.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every call must observe the current files, because its repetition is a proof.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
 */
export function selectPackageTsconfig(
  tsconfig: string,
  specifier: string,
):
  | {
      file: string;
      /**
       * What each file was to the selection: `absent`, a `scope` manifest of
       * which only `name` and `exports` count, or `read`.
       */
      inputs: Map<string, "absent" | "scope" | "read">;
    }
  | undefined {
  const [, name, rest] =
    /^(@[^/:]+\/[^/:]+|[^@/.#:][^/:]*)(?:\/(.+))?$/.exec(specifier) ?? [];
  if (
    name === undefined ||
    process.versions.pnp !== undefined ||
    hasScriptExtension(rest ?? name) ||
    (rest === undefined && name.endsWith(".json")) ||
    rest?.split("/").some(isSpecialSegment)
  )
    return undefined;
  const inputs = new Map<string, "absent" | "scope" | "read">();
  try {
    const directories = ancestors(path.dirname(tsconfig));
    if (namesItself(directories, name, inputs)) return undefined;
    for (const directory of directories) {
      if (path.basename(directory) === "node_modules") continue;
      const modules = path.join(directory, "node_modules");
      const answer = selectBelow(
        path.join(modules, name),
        rest,
        inputs,
        fs.statSync(modules, { throwIfNoEntry: false }) === undefined
          ? () => false
          : isFile,
      );
      if (answer === "undecided") return undefined;
      if (answer !== undefined) return { file: answer, inputs };
    }
  } catch {
    // A manifest or directory that cannot be read decides nothing.
  }
  return undefined;
}

/**
 * The config the package at `root` gives, undefined when nothing there can be
 * one, so the next `node_modules` is asked.
 */
function selectBelow(
  root: string,
  rest: string | undefined,
  inputs: Map<string, "absent" | "scope" | "read">,
  exists: (file: string) => boolean,
): string | "undecided" | undefined {
  const ask = (file: string): boolean => {
    const found = exists(file);
    inputs.set(file, found ? "read" : "absent");
    return found;
  };
  // A file beside the packages can take the name of one, and a manifest below
  // the package can redirect its directory.
  const manifest = path.join(root, "package.json");
  let candidates = rest === undefined ? ["tsconfig.json"] : fileForms(rest);
  if (
    ask(
      rest === undefined
        ? `${root}.json`
        : path.join(root, rest, "package.json"),
    )
  )
    return "undecided";
  const declared = ask(manifest);
  if (declared) {
    const fields = readJsonFile(manifest);
    if (!isRecord(fields) || fields.typesVersions !== undefined)
      return "undecided";
    if (fields.exports !== undefined && fields.exports !== null) {
      const target = exportTarget(
        fields.exports,
        rest === undefined ? "." : `./${rest}`,
      );
      if (target === undefined) return "undecided";
      candidates = [target];
    } else if (
      rest === undefined &&
      typeof fields.tsconfig === "string" &&
      fields.tsconfig !== ""
    ) {
      const named = fields.tsconfig.replaceAll("\\", "/");
      if (/(?:^|\/)\.{0,2}$/.test(named) || hasScriptExtension(named))
        return "undecided";
      candidates.unshift(...fileForms(named));
    }
  }
  for (const candidate of candidates) {
    const file = path.resolve(root, candidate);
    if (ask(file)) return file;
  }
  return declared ? "undecided" : undefined;
}

/** The files a name can mean, in the compiler's order. */
function fileForms(name: string): string[] {
  return [
    ...(name.endsWith(".json") ? [name] : []),
    `${name}.json`,
    `${name}/tsconfig.json`,
  ];
}

/** The one JSON file `exports` gives `subpath`, when no condition is involved. */
function exportTarget(exports: unknown, subpath: string): string | undefined {
  if (!isRecord(exports)) return undefined;
  const keys = Object.keys(exports);
  if (
    subpath.includes("*") ||
    keys.some((key) => !key.startsWith(".") || key.endsWith("/"))
  )
    return undefined;
  let target: unknown;
  let matched = "";
  if (Object.hasOwn(exports, subpath)) target = exports[subpath];
  else {
    // The longest prefix wins, then the longest key.
    let best: [string, string] | undefined;
    for (const key of keys) {
      const [prefix, suffix, ...more] = key.split("*");
      if (
        suffix === undefined ||
        more.length !== 0 ||
        subpath.length < key.length ||
        !subpath.startsWith(prefix!) ||
        !subpath.endsWith(suffix)
      )
        continue;
      if (
        best === undefined ||
        prefix!.length > best[0].length ||
        (prefix!.length === best[0].length && suffix.length > best[1].length)
      )
        best = [prefix!, suffix];
    }
    if (best === undefined) return undefined;
    target = exports[best.join("*")];
    matched = subpath.slice(best[0].length, subpath.length - best[1].length);
  }
  if (typeof target !== "string" || !target.startsWith("./")) return undefined;
  const file = target.replaceAll("*", () => matched);
  return file.endsWith(".json") &&
    !file.slice(2).split("/").some(isSpecialSegment)
    ? file
    : undefined;
}

/** Whether the package around the config exports files under its own `name`. */
function namesItself(
  directories: readonly string[],
  name: string,
  inputs: Map<string, "absent" | "scope" | "read">,
): boolean {
  for (const directory of directories) {
    const manifest = path.join(directory, "package.json");
    if (!isFile(manifest)) {
      inputs.set(manifest, "absent");
      continue;
    }
    inputs.set(manifest, "scope");
    const fields = readJsonFile(manifest);
    return (
      isRecord(fields) &&
      fields.name === name &&
      fields.exports !== undefined &&
      fields.exports !== null
    );
  }
  return false;
}

/** `directory` and every directory above it, nearest first. */
function ancestors(directory: string): string[] {
  const out = [directory];
  for (;;) {
    const parent = path.dirname(out.at(-1)!);
    if (parent === out.at(-1)) return out;
    out.push(parent);
  }
}

/** A segment that leaves its place or enters another package. */
function isSpecialSegment(segment: string): boolean {
  return /^(?:\.{0,2}|node_modules)$/.test(segment);
}

/** An extension the compiler replaces, or `.json` in another letter case. */
function hasScriptExtension(name: string): boolean {
  return (
    /\.[cm]?[jt]sx?$/i.test(name) ||
    (/\.json$/i.test(name) && !name.endsWith(".json"))
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFile(location: string): boolean {
  try {
    return fs.statSync(location, { throwIfNoEntry: false })?.isFile() === true;
  } catch (error) {
    // A file stands where a directory of the path would.
    if (isMissingPathError(error)) return false;
    throw error;
  }
}
