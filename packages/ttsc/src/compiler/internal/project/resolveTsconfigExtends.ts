import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { readJsonFile } from "./readJsonFile";
import { resolveNativePackagePath } from "./resolveNativePackagePath";
import { resolvePhysicalProjectPath } from "./resolvePhysicalProjectPath";
import { selectPackageTsconfig } from "./selectPackageTsconfig";
import { tellSkippedPackage } from "./tellSkippedPackage";
import { tsconfigExtendsFileCandidates } from "./tsconfigExtendsFileCandidates";

/**
 * Resolve one `extends` specifier using ttsc's shared file-candidate rule and
 * package resolution from the declaring config.
 *
 * - A specifier naming a file (host-absolute, `./`, or `../`, after `\` is folded
 *   into `/`) resolves to the first candidate that is a regular file
 *   (`tsconfigExtendsFileCandidates`), under the spelling it was reached by.
 * - Any other specifier names a module, and the compiler's own rule selects its
 *   config where manifests and files decide alone (`selectPackageTsconfig`).
 * - Where they do not, a bare package root selects its preset through
 *   `package.json#tsconfig`, then Node's resolver is asked for the specifier
 *   and for the specifier with `.json` appended. Node's resolver does not
 *   reproduce every TypeScript-Go module condition or expose its full search
 *   topology, so such a selection is reported as unproven.
 *
 * Selected module paths use realpath when it succeeds and retain the selected
 * spelling when it fails. A config at a path that is no UTF-8 text is never
 * read. On POSIX a lexical Node resolution can detect such a discarded alias
 * while the caller's selected result remains authoritative: a file at the name
 * that Node reads instead is refused, and without one the package is told as
 * skipped and the search goes on.
 *
 * The one rule both of the workspace's config readers use: ttsc's project
 * reader canonicalizes the answer before it reads the chain further, and
 * `@ttsc/unplugin` keeps the spelling, since TypeScript anchors a relatively
 * extended config at the path it was reached by.
 *
 * @param tsconfig The declaring config, as the reader named it.
 * @param specifier The `extends` value as written.
 * @param onInput Optional observer of the paths the selection rests on. A kind
 *   comes with those of a package lookup by the compiler's rule: `absent`, a
 *   `scope` manifest of which only `name` and `exports` count, or `read`. When
 *   Node's resolver decides, only the selected paths are observed; when it
 *   finds nothing, the places an install would put the package.
 * @param onUnproven Optional observer called when Node's resolver decides, so
 *   the observed paths cannot prove the selection.
 * @param notice Receives the line about a skipped package.
 * @returns The extended config's path.
 * @throws When the specifier names nothing, or a preset's `package.json` does
 *   not parse, naming what failed in ttsc's voice.
 * @evidence contracts/common.md#principled-implementation File inheritance uses exact/.json candidates within the shared host-native classification; the compiler's package rule decides where files alone do, and Node's module resolver supplies the rest without claiming universal compiler module-condition parity.
 * @evidence contracts/common.md#clear-and-simple-design One shared config resolver owns file-versus-module selection; the compiler's package rule is a separate helper, and two optional observers report inputs and an unproven selection.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A selection by Node's resolver is reported as unproven. The .json fallback and manifest tsconfig field address supported compiler differences; selected malformed manifests are errors rather than swallowed faults or fixture-specific paths.
 * @evidence contracts/common.md#meaningful-documentation Native JSDoc distinguishes lexical file spelling, physical module identity, preset selection and observation limits; param and acknowledgment spacing follows the documentation skill.
 * @evidence contracts/portability.md#os-neutral-implementation Native createRequire owns package resolution from the declaring config. A POSIX worker with Node's preserve-symlinks option can witness a lossy result without selecting a different package or overriding live local hooks.
 * @evidence contracts/performance.md#efficient-algorithms File selection performs at most two native stats plus path text construction. A package the compiler's rule decides needs no Node resolution and no worker. Other package branches can resolve a manifest and entrypoint, parse manifest bytes and qualify native paths. POSIX shares one lazy worker and asks it once per attempted package resolution. Node owns search costs.
 *
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work This resolver owns no result cache; Node's internal module-resolution cache is outside its control and therefore cannot justify an owning freshness proof.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources All paths, require objects and parsed manifest data belong to this invocation; no cache registry or process handle is acquired here.
 */
export function resolveTsconfigExtends(
  tsconfig: string,
  specifier: string,
  onInput?: (file: string, kind?: "absent" | "scope" | "read") => void,
  onUnproven?: () => void,
  notice: (text: string) => void = (text) => void process.stderr.write(text),
): string {
  const files = tsconfigExtendsFileCandidates(tsconfig, specifier);
  if (files !== undefined) {
    for (const candidate of files) {
      onInput?.(candidate);
      if (isFile(candidate)) return candidate;
    }
    throw new Error(`ttsc: extended tsconfig not found: ${files[0]}`);
  }
  const normalized = specifier.replaceAll("\\", "/");
  const decided = selectPackageTsconfig(tsconfig, normalized);
  let unread: string | undefined;
  if (decided !== undefined) {
    for (const [input, kind] of decided.inputs) onInput?.(input, kind);
    try {
      return resolvePhysicalProjectPath(decided.file, "extended config");
    } catch {
      // The path is no text. Node's resolver below refuses the package or
      // passes over it, by what stands at the name it reads instead.
      unread = decided.file;
    }
  }
  onUnproven?.();
  const resolver = createRequire(tsconfig);
  // Presets shipped through `package.json#tsconfig` often have no
  // JavaScript/JSON entrypoint at all, so Node's entrypoint resolver and the
  // `<specifier>.json` fallback below both miss them. A field that names
  // nothing is reported here by its own path.
  const viaManifest = resolvePackageManifestTsconfig(
    resolver,
    tsconfig,
    normalized,
    onInput,
    notice,
  );
  if (viaManifest !== undefined) {
    for (const candidate of viaManifest.endsWith(".json")
      ? [viaManifest]
      : [viaManifest, `${viaManifest}.json`]) {
      onInput?.(candidate);
      if (isFile(candidate))
        return resolvePhysicalProjectPath(candidate, "extended config");
    }
    throw new Error(`ttsc: extended tsconfig not found: ${viaManifest}`);
  }
  let selected: string;
  try {
    selected = resolveNativePackagePath(
      resolver,
      tsconfig,
      normalized,
      "extended config",
      notice,
    );
  } catch (error) {
    if (unrepresentable(error)) throw error;
    try {
      selected = resolveNativePackagePath(
        resolver,
        tsconfig,
        `${normalized}.json`,
        "extended config",
        notice,
      );
    } catch (failure) {
      // Node has no lookup for some configs that the compiler's rule selects.
      if (unread !== undefined && !unrepresentable(failure))
        tellSkippedPackage(normalized, tsconfig, unread, notice);
      const name = /^(?:@[^/]+\/)?[^/]+/.exec(normalized)?.[0] ?? normalized;
      for (const directory of resolver.resolve.paths(normalized) ?? [])
        onInput?.(path.join(directory, name, "package.json"));
      throw failure;
    }
  }
  onInput?.(selected);
  return resolvePhysicalProjectPath(selected, "extended config");
}

/**
 * When `specifier` names a bare package root, resolve the config file its
 * `package.json#tsconfig` field selects (anchored at the package directory).
 * Returns `undefined` when the specifier is a subpath, the manifest cannot be
 * resolved at all, or it declares no `tsconfig` field, so the caller falls back
 * to Node entrypoint resolution. A manifest that resolves but does not parse
 * throws, naming the file.
 */
function resolvePackageManifestTsconfig(
  resolver: NodeRequire,
  tsconfig: string,
  specifier: string,
  onInput: ((file: string) => void) | undefined,
  notice: (text: string) => void,
): string | undefined {
  if (!isBarePackageRoot(specifier)) {
    return undefined;
  }
  let manifestPath: string;
  try {
    manifestPath = resolveNativePackagePath(
      resolver,
      tsconfig,
      `${specifier}/package.json`,
      "extended config",
      notice,
    );
  } catch (error) {
    if (unrepresentable(error)) throw error;
    // Node parses a package's manifest while resolving into it, so a malformed
    // preset manifest fails here rather than at the read below. Swallowing it
    // would turn a broken manifest into a confusing downstream
    // "Cannot find module 'example-preset.json'" from the `extends` fallback,
    // which names a file that was never the problem. Node's own message names
    // the real one, so report it in ttsc's voice instead of continuing.
    if (
      (error as NodeJS.ErrnoException | undefined)?.code ===
      "ERR_INVALID_PACKAGE_CONFIG"
    ) {
      throw new Error(
        `ttsc: failed to parse the package manifest of ${JSON.stringify(specifier)}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    return undefined;
  }
  // A manifest that exists but does not parse is a real configuration error:
  // falling back to Node entrypoint resolution would tell the user nothing
  // about the file that actually broke. A manifest that parses to something
  // other than an object carries no `tsconfig` field to read, so it falls back
  // rather than throwing on a property access.
  onInput?.(manifestPath);
  const manifest = readJsonFile(manifestPath);
  const field =
    typeof manifest === "object" && manifest !== null
      ? (manifest as { tsconfig?: unknown }).tsconfig
      : undefined;
  if (typeof field !== "string" || field.length === 0) {
    return undefined;
  }
  return path.resolve(path.dirname(manifestPath), field.replaceAll("\\", "/"));
}

/**
 * Return true when `specifier` is a bare package root (no subpath): a plain
 * package name (`preset`) or a scoped name (`@scope/preset`). Subpaths such as
 * `@scope/preset/base.json` resolve directly and keep their current meaning.
 */
function isBarePackageRoot(specifier: string): boolean {
  if (specifier.startsWith("@")) {
    return specifier.split("/").length === 2;
  }
  return !specifier.includes("/");
}

function unrepresentable(error: unknown): boolean {
  return (
    (error as NodeJS.ErrnoException | null)?.code ===
    "TTSC_UNREPRESENTABLE_PROJECT_PATH"
  );
}

/** Whether a path is a regular file; any failure to stat counts as not. */
function isFile(location: string): boolean {
  try {
    return fs.statSync(location).isFile();
  } catch {
    return false;
  }
}
