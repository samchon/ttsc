import path from "node:path";

import { isDeclarationFile } from "../../../compiler/internal/isDeclarationFile";
import { normalizeCompilerEnumValue } from "../../../flags/normalizeCompilerEnumValue";
import type { ProjectInputPathIdentityContext } from "../../../internal/pathIdentity/ProjectInputPathIdentityContext";
import type { ITtscParsedProjectConfig } from "../../../structures/internal/ITtscParsedProjectConfig";
import { ProjectInputWatchRules } from "./ProjectInputWatchRules";
import { WatchPaths } from "./WatchPaths";

/**
 * Pure compiler output-layout and emit-option calculators extracted from
 * `WatchTopology`.
 *
 * Computes effective emit options (`outDir`, `declarationDir`, `rootDir`,
 * `tsBuildInfoFile`, `jsx`, source/declaration maps), resolves output
 * directories/build-info paths, enumerates per-source output artifacts, and
 * tracks reference-counted output destinations when multiple source stems map
 * to one output path (#3187).
 *
 * @evidence contracts/common.md#principled-implementation Computes effective emit flags and output paths from tsconfig plus CLI passthrough options without mutating topology state, and tracks surviving producer spellings when multiple sources share one output path.
 * @evidence contracts/common.md#clear-and-simple-design Isolates pure emit layout calculations and output reference counting into one cohesive module reusable by watch and unit tests.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Mirrors TypeScript-Go 7 explicit-rootDir recovery layout rather than legacy common-source-directory guessing; JSON files never map onto themselves.
 * @evidence contracts/common.md#meaningful-documentation Native prose states output-layout rules, CLI overrides and shared-output reference counting.
 * @evidence contracts/portability.md#os-neutral-implementation Uses `node:path` and `WatchPaths` identity keys across case-sensitive and case-insensitive hosts.
 * @evidence contracts/performance.md#efficient-algorithms Linear in visited source files with O(1) map updates per output destination and zero filesystem I/O.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure layout calculations; `WatchTopology` owns cached product maps.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Allocates no handles; shared-producer sub-maps are deleted as soon as count drops to 1.
 */
export namespace CompilerOutputLayout {
  /**
   * Minimal watch options needed to resolve effective compiler emit settings.
   *
   * @evidence contracts/common.md#principled-implementation Captures only the emit-affecting option subset (`cwd`, `compilerArgsCwd`, `emit`, `outDir`).
   * @evidence contracts/common.md#clear-and-simple-design Narrow interface decouples layout computation from full `WatchTopologyOptions`.
   * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts Interface only.
   * @evidence contracts/common.md#meaningful-documentation Lists emit-affecting option fields.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Interface only.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Interface only.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Interface only.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Interface only.
   */
  export interface EmitOptions {
    readonly compilerArgsCwd?: string;
    readonly cwd: string;
    readonly emit?: boolean;
    readonly outDir?: string;
  }

  /**
   * Only a destination with multiple producers needs counts by spelling.
   *
   * @evidence contracts/common.md#principled-implementation Retains surviving physical spellings when multiple sources produce one destination.
   * @evidence contracts/common.md#clear-and-simple-design Two maps separate common single-producer paths from rare shared destinations.
   * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts Type alias only.
   * @evidence contracts/common.md#meaningful-documentation Names primary and shared producer maps.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Type alias only.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Type alias only.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Type alias only.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Caller owns map lifetime.
   */
  export type CompilerOutputFiles = {
    files: Map<string, string>;
    shared: Map<string, Map<string, number>>;
  };

  /**
   * Effective compiler emit settings resolved from tsconfig and CLI
   * passthrough.
   *
   * @evidence contracts/common.md#principled-implementation Normalizes boolean, path and enum emit options into one resolved shape.
   * @evidence contracts/common.md#clear-and-simple-design Flat record read by output resolution and per-source enumeration.
   * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts Type alias only.
   * @evidence contracts/common.md#meaningful-documentation Names every resolved emit option.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Type alias only.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Type alias only.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Type alias only.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Value object owned by caller.
   */
  export type EffectiveCompilerEmit = {
    declaration: boolean;
    declarationDir?: string;
    declarationMap: boolean;
    incremental: boolean;
    javascript: boolean;
    jsx?: unknown;
    outDir?: string;
    rootDir?: string;
    sourceMap: boolean;
    tsBuildInfoFile?: string;
  };

  /**
   * Resolve output directories and `.tsbuildinfo` file paths produced by
   * `emit`.
   *
   * @evidence contracts/common.md#principled-implementation Collects `outDir`, `declarationDir`, and `tsBuildInfoFile` only when their corresponding emit lanes are active.
   * @evidence contracts/common.md#clear-and-simple-design Deduplicates directories and files with local sets.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Never includes inactive output directories.
   * @evidence contracts/common.md#meaningful-documentation States output directory and build-info collection.
   * @evidence contracts/portability.md#os-neutral-implementation Delegates path resolution to `defaultTsBuildInfoFile`.
   * @evidence contracts/performance.md#efficient-algorithms Constant-time flag checks.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure calculation.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Returns fresh small arrays.
   */
  export function resolveCompilerOutputs(
    project: ITtscParsedProjectConfig,
    emit: EffectiveCompilerEmit,
  ): { directories: string[]; files: string[] } {
    const directories = new Set<string>();
    const files = new Set<string>();
    if (
      emit.outDir !== undefined &&
      (emit.javascript ||
        (emit.declaration && emit.declarationDir === undefined))
    ) {
      directories.add(emit.outDir);
    }
    if (emit.declaration && emit.declarationDir !== undefined) {
      directories.add(emit.declarationDir);
    }
    if (emit.incremental) {
      files.add(defaultTsBuildInfoFile(project, emit));
    }
    return {
      directories: [...directories],
      files: [...files],
    };
  }

  /**
   * A fixed product and each distinct source in each project contribute once.
   * Different stems can map to the same destination (#3187). Keep an actual
   * surviving spelling for physical lookups after either producer leaves.
   *
   * @evidence contracts/common.md#principled-implementation Maintains exact per-spelling reference counts on colliding destinations and restores a surviving spelling when the active one is removed.
   * @evidence contracts/common.md#clear-and-simple-design Allocates a `shared` sub-map only when two producers actually map to the same key.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Never removes a shared destination while another producer still targets it.
   * @evidence contracts/common.md#meaningful-documentation Explains shared destination spelling preservation.
   * @evidence contracts/portability.md#os-neutral-implementation Keys destinations through `WatchPaths.pathKey`.
   * @evidence contracts/performance.md#efficient-algorithms O(1) map operations; collapses `shared` sub-map immediately when count returns to 1.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Stateful incremental counter update.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Removes emptied keys and sub-maps immediately.
   */
  export function updateCompilerOutput(
    products: CompilerOutputFiles,
    file: string,
    identities: ProjectInputPathIdentityContext,
    step: 1 | -1,
  ): void {
    const location = path.resolve(file);
    const key = WatchPaths.pathKey(location, identities);
    if (step === 1) {
      const held = products.files.get(key);
      if (held !== undefined) {
        let names = products.shared.get(key);
        if (names === undefined) {
          names = new Map([[held, 1]]);
          products.shared.set(key, names);
        }
        names.set(location, (names.get(location) ?? 0) + 1);
      }
      products.files.set(key, location);
      return;
    }
    const names = products.shared.get(key);
    if (names === undefined) {
      products.files.delete(key);
      return;
    }
    const count = names.get(location)!;
    if (count === 1) names.delete(location);
    else names.set(location, count - 1);
    if (count === 1 && products.files.get(key) === location)
      products.files.set(key, names.keys().next().value!);
    if (names.size === 1 && names.values().next().value === 1)
      products.shared.delete(key);
  }

  /**
   * Visit each product once per source, skipping unchanged members.
   *
   * @evidence contracts/common.md#principled-implementation Projects JS, source-map, declaration, declaration-map and JSON copy destinations according to effective emit flags and TypeScript-Go 7 rootDir recovery layout.
   * @evidence contracts/common.md#clear-and-simple-design Single streaming pass over `inputs` invoking `visit` without intermediate arrays.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Skips declaration files and self-overwriting JSON paths cleanly.
   * @evidence contracts/common.md#meaningful-documentation States unchanged-member skipping and rootDir recovery behavior.
   * @evidence contracts/portability.md#os-neutral-implementation Uses `WatchPaths.isPathWithin` and `WatchPaths.pathKey` for case-aware containment and self-copy checks.
   * @evidence contracts/performance.md#efficient-algorithms O(N) streaming pass over changed inputs with zero intermediate result lists.
   * @evidence contracts/performance.md#reuse-equivalent-work Skips sources already present in `unchanged`.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains no state.
   */
  export function visitCompilerOutputs(
    project: ITtscParsedProjectConfig,
    emit: EffectiveCompilerEmit,
    inputs: Iterable<string>,
    identities: ProjectInputPathIdentityContext,
    visit: (file: string) => void,
    unchanged?: Pick<ReadonlySet<string>, "has">,
  ): void {
    // TypeScript-Go 7 requires an explicit rootDir when output layout would
    // otherwise need inference. While reporting TS5011 it still emits relative
    // to the config directory, so the watch model must use that same recovery
    // layout rather than the legacy common-source-directory rule.
    const sourceRoot = emit.rootDir ?? project.root;
    for (const input of inputs) {
      if (unchanged?.has(input)) continue;
      const extension = path.extname(input).toLowerCase();
      if (isDeclarationFile(input)) continue;
      const stem = input.slice(0, -extension.length);
      const mappedStem = (
        directory: string | undefined,
        adjacentWhenOutside: boolean,
      ): string | undefined => {
        if (directory === undefined) return stem;
        if (!WatchPaths.isPathWithin(sourceRoot, input, identities)) {
          return adjacentWhenOutside ? stem : undefined;
        }
        return path.resolve(directory, path.relative(sourceRoot, stem));
      };
      if (extension === ".json") {
        // The compiler copies every JSON member to `outDir`, whichever option
        // admitted it, but never onto itself, in whatever case `outDir` names it.
        if (emit.javascript && emit.outDir !== undefined) {
          const jsonStem = mappedStem(emit.outDir, false);
          if (
            jsonStem !== undefined &&
            WatchPaths.pathKey(`${jsonStem}.json`, identities) !==
              WatchPaths.pathKey(input, identities)
          )
            visit(`${jsonStem}.json`);
        }
        continue;
      }
      if (!ProjectInputWatchRules.isCompilerEmittableSourceExtension(extension))
        continue;
      if (
        emit.javascript &&
        (emit.outDir !== undefined ||
          !isJavaScriptSourceExtension(extension) ||
          (extension === ".jsx" && emit.jsx !== "preserve"))
      ) {
        const javascriptExtension =
          extension === ".mts" || extension === ".mjs"
            ? ".mjs"
            : extension === ".cts" || extension === ".cjs"
              ? ".cjs"
              : (extension === ".tsx" || extension === ".jsx") &&
                  emit.jsx === "preserve"
                ? ".jsx"
                : ".js";
        const javascriptStem = mappedStem(emit.outDir, true);
        if (javascriptStem !== undefined) {
          const javascript = javascriptStem + javascriptExtension;
          visit(javascript);
          if (emit.sourceMap) visit(`${javascript}.map`);
        }
      }
      if (emit.declaration) {
        const declarationExtension =
          extension === ".mts" || extension === ".mjs"
            ? ".d.mts"
            : extension === ".cts" || extension === ".cjs"
              ? ".d.cts"
              : ".d.ts";
        const declarationStem = mappedStem(
          emit.declarationDir ?? emit.outDir,
          true,
        );
        if (declarationStem !== undefined) {
          const declaration = declarationStem + declarationExtension;
          visit(declaration);
          if (emit.declarationMap) visit(`${declaration}.map`);
        }
      }
    }
  }

  /**
   * Compute effective compiler emit settings by layering CLI passthrough
   * options and watch options over parsed `tsconfig` compiler options.
   *
   * @evidence contracts/common.md#principled-implementation Applies exact precedence (CLI passthrough > watch options > tsconfig), including null CLI resets and JSON-mode `jsx` enum normalization.
   * @evidence contracts/common.md#clear-and-simple-design Pure function transforming config, options and passthrough map into `EffectiveCompilerEmit`.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Preserves explicit `null` passthrough resets rather than falling back to tsconfig values.
   * @evidence contracts/common.md#meaningful-documentation States precedence and explicit reset handling.
   * @evidence contracts/portability.md#os-neutral-implementation Resolves path options with `path.resolve` against `compilerCwd` / `options.cwd`.
   * @evidence contracts/performance.md#efficient-algorithms Constant number of map lookups and path resolutions.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure calculation per topology refresh.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Returns one value record.
   */
  export function effectiveCompilerEmit(
    project: ITtscParsedProjectConfig,
    options: EmitOptions,
    passthrough: ReadonlyMap<string, unknown>,
  ): EffectiveCompilerEmit {
    const compilerOptions = project.compilerOptions;
    const noEmit =
      passthroughBooleanOption(passthrough, "--noEmit") ??
      (options.emit === false
        ? true
        : options.emit === true
          ? false
          : compilerOptions.noEmit === true);
    const composite =
      passthroughBooleanOption(passthrough, "--composite") ??
      compilerOptions.composite === true;
    const incremental =
      composite ||
      (passthroughBooleanOption(passthrough, "--incremental") ??
        compilerOptions.incremental === true);
    const emitDeclarationOnly =
      passthroughBooleanOption(passthrough, "--emitDeclarationOnly") ??
      (options.emit === true
        ? false
        : compilerOptions.emitDeclarationOnly === true);
    const declaration =
      !noEmit &&
      (composite ||
        (passthroughBooleanOption(passthrough, "--declaration") ??
          compilerOptions.declaration === true));
    const javascript = !noEmit && !emitDeclarationOnly;
    const sourceMap =
      javascript &&
      (passthroughBooleanOption(passthrough, "--sourceMap") ??
        compilerOptions.sourceMap === true) &&
      !(
        passthroughBooleanOption(passthrough, "--inlineSourceMap") ??
        compilerOptions.inlineSourceMap === true
      );
    const declarationMap =
      declaration &&
      (passthroughBooleanOption(passthrough, "--declarationMap") ??
        compilerOptions.declarationMap === true);
    const cliOutDir = passthroughPathOption(passthrough, "--outDir");
    const cliDeclarationDir = passthroughPathOption(
      passthrough,
      "--declarationDir",
    );
    const cliRootDir = passthroughPathOption(passthrough, "--rootDir");
    const cliTsBuildInfoFile = passthroughPathOption(
      passthrough,
      "--tsBuildInfoFile",
    );
    const rawJsx = passthrough.has("jsx")
      ? passthrough.get("jsx")
      : typeof compilerOptions.jsx === "string"
        ? normalizeCompilerEnumValue(compilerOptions.jsx, "json")
        : undefined;
    const jsx = typeof rawJsx === "string" ? rawJsx : undefined;
    const compilerCwd = options.compilerArgsCwd ?? project.root;
    return {
      declaration,
      declarationDir:
        cliDeclarationDir === null
          ? undefined
          : cliDeclarationDir !== undefined
            ? path.resolve(compilerCwd, cliDeclarationDir)
            : typeof compilerOptions.declarationDir === "string"
              ? path.resolve(compilerOptions.declarationDir)
              : undefined,
      declarationMap,
      incremental,
      javascript,
      outDir:
        cliOutDir === null
          ? undefined
          : cliOutDir !== undefined
            ? path.resolve(compilerCwd, cliOutDir)
            : options.outDir !== undefined
              ? path.resolve(options.cwd, options.outDir)
              : typeof compilerOptions.outDir === "string"
                ? path.resolve(compilerOptions.outDir)
                : undefined,
      rootDir:
        cliRootDir === null
          ? undefined
          : cliRootDir !== undefined
            ? path.resolve(compilerCwd, cliRootDir)
            : typeof compilerOptions.rootDir === "string"
              ? path.resolve(compilerOptions.rootDir)
              : undefined,
      sourceMap,
      tsBuildInfoFile:
        cliTsBuildInfoFile === null
          ? undefined
          : cliTsBuildInfoFile !== undefined
            ? path.resolve(compilerCwd, cliTsBuildInfoFile)
            : typeof compilerOptions.tsBuildInfoFile === "string"
              ? path.resolve(compilerOptions.tsBuildInfoFile)
              : undefined,
      jsx,
    };
  }

  /**
   * Compute the default `.tsbuildinfo` location matching TypeScript's rule for
   * explicit `tsBuildInfoFile`, `outDir`, and `rootDir`.
   *
   * @evidence contracts/common.md#principled-implementation Follows TypeScript's exact `tsBuildInfoFile` fallback under `outDir` and `rootDir`.
   * @evidence contracts/common.md#clear-and-simple-design Three-branch path projection.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Respects explicit `emit.tsBuildInfoFile` unchanged.
   * @evidence contracts/common.md#meaningful-documentation States `.tsbuildinfo` default resolution.
   * @evidence contracts/portability.md#os-neutral-implementation Uses `path.extname`, `path.basename`, `path.relative` and `path.resolve`.
   * @evidence contracts/performance.md#efficient-algorithms Constant-time path arithmetic.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure path calculation.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Returns one string.
   */
  export function defaultTsBuildInfoFile(
    project: ITtscParsedProjectConfig,
    emit: EffectiveCompilerEmit,
  ): string {
    if (emit.tsBuildInfoFile !== undefined) return emit.tsBuildInfoFile;
    const configWithoutExtension = replaceOutputExtension(project.path, "");
    if (emit.outDir === undefined)
      return `${configWithoutExtension}.tsbuildinfo`;
    const relative =
      emit.rootDir === undefined
        ? path.basename(configWithoutExtension)
        : path.relative(emit.rootDir, configWithoutExtension);
    return path.resolve(emit.outDir, `${relative}.tsbuildinfo`);
  }
  /**
   * Read a boolean CLI passthrough option (`--noEmit`, `--declaration`, etc.),
   * mapping explicit `null` resets to `false`.
   *
   * @evidence contracts/common.md#principled-implementation Distinguishes explicit `true`/`false`/`null` resets from omitted options.
   * @evidence contracts/common.md#clear-and-simple-design Single map lookup on the option name without leading `--`.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Non-boolean, non-null values return `undefined`.
   * @evidence contracts/common.md#meaningful-documentation States null-reset semantics.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure map lookup.
   * @evidence contracts/performance.md#efficient-algorithms O(1) map lookup.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure lookup.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
  export function passthroughBooleanOption(
    values: ReadonlyMap<string, unknown>,
    name: string,
  ): boolean | undefined {
    const value = values.get(name.slice(2));
    return typeof value === "boolean"
      ? value
      : value === null
        ? false
        : undefined;
  }
}

function isJavaScriptSourceExtension(extension: string): boolean {
  return [".cjs", ".js", ".jsx", ".mjs"].includes(extension);
}

function replaceOutputExtension(location: string, extension: string): string {
  const current = path.extname(location);
  return current === ""
    ? `${location}${extension}`
    : `${location.slice(0, -current.length)}${extension}`;
}

function passthroughPathOption(
  values: ReadonlyMap<string, unknown>,
  name: string,
): string | null | undefined {
  const value = values.get(name.slice(2));
  return typeof value === "string" || value === null ? value : undefined;
}
