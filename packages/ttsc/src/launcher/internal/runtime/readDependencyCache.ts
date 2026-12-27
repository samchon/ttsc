import fs from "node:fs";
import path from "node:path";

import { RuntimeEmitBundle } from "../../../compiler/internal/build/RuntimeEmitBundle";
import { resolvePhysicalPath } from "../../../internal/pathIdentity/resolvePhysicalPath";
import { systemTempOutsideProject } from "../../../internal/systemTempOutsideProject";
import { isPathWithin } from "../../../plugin/internal/source/isPathWithin";
import { DependencyBuildGeneration } from "./DependencyBuildGeneration";
import { RuntimeEmitProvenance } from "./RuntimeEmitProvenance";
import { RuntimeFilesystem } from "./RuntimeFilesystem";
import { RuntimeProjectMarker } from "./RuntimeProjectMarker";
import { projectModuleOptions } from "./projectModuleOptions";

/**
 * Reuse a dependency another process (or an earlier import) already built.
 *
 * The marker selects one generation, then a native walk or an explicitly marked
 * bundle's validated inventory checks for JavaScript presence. With cooperative
 * publication, noncolliding ids and retained immutable generations, replacement
 * builds leave the previous marker's directory available until marker
 * replacement. These sequential reads do not pin an artifact snapshot or
 * authenticate its current bytes.
 *
 * The marker lists relative names and the compiler records absolute writes.
 * Check both against the selected generation before caching it (#3496). A
 * mismatch lets the builder repair the entry.
 *
 * Markers without the producer's emit-provenance record shape are historical
 * misses even when output filenames resemble the requested source. Shape
 * validation preserves supplied observations; it does not authenticate their
 * producer or establish current artifact integrity.
 *
 * @evidence contracts/common.md#principled-implementation Metadata and provenance shape checks select one JavaScript-bearing generation under cooperative publication/retention premises; malformed or legacy records are misses without reconstructing membership from filenames or authenticating supplied observations.
 * @evidence contracts/common.md#clear-and-simple-design Marker decoding, generation selection and the built-project result form one read boundary; module-option projection and physical identity use their shared owners.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Missing historical module, output or emitted-source fields trigger owning rebuild rather than guessing emit format or reconstructing source membership from a stem.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs distinguish sequential marker/presence reads and cooperative publication from artifact or producer authentication, and explain historical misses and root context.
 * @evidence contracts/portability.md#os-neutral-implementation Native fs and generation path construction preserve platform spelling; the source root uses the shared filesystem-identity resolver with its documented best-effort fallback.
 * @evidence contracts/performance.md#efficient-algorithms Parsing and indexing cost the uncapped marker bytes and native path text. Canonical writer paths need no separate probes. Aliases and the source root use native resolution. One physical walk stops at the last listed file. A bundle checks each name by range after whole admission, which streams up to 128 MiB on a miss.
 * @evidence contracts/performance.md#reuse-equivalent-work The caller supplies the computed cache directory; ensureProjectBuilt memoizes success/failure by that directory, including selected compiler identity, while a miss reaches build admission. This reader validates current marker shape and presence each invocation but does not independently authenticate producer records, immutable retention or the caller's cache-key equivalence.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The uncapped marker text, name set and directory entries along the current traversal are call-local. Returned metadata belongs to the caller. The bundle memo retains its verified index per root until release. No open descriptor passes to this reader.
 */
export function readDependencyCache(
  cacheDir: string,
  metaPath: string,
  canChange?: (directory: string) => boolean,
): DependencyBuildGeneration.BuiltProject | null {
  let meta: DependencyBuildGeneration.DependencyCacheMeta;
  try {
    let text: string;
    if (canChange === undefined) text = fs.readFileSync(metaPath, "utf8");
    else {
      if (!canChange(cacheDir)) return null;
      const marker = fs.lstatSync(metaPath);
      if (!marker.isFile() || marker.nlink !== 1) return null;
      const bytes = RuntimeFilesystem.readObservedRegularFile(metaPath);
      if (bytes === undefined) return null;
      text = bytes.toString("utf8");
    }
    meta = JSON.parse(text) as DependencyBuildGeneration.DependencyCacheMeta;
  } catch {
    return null;
  }
  if (
    meta === null ||
    typeof meta !== "object" ||
    Array.isArray(meta) ||
    (meta.bundledOutputs !== undefined && meta.bundledOutputs !== true) ||
    !DependencyBuildGeneration.isDependencyGeneration(meta.generation) ||
    typeof meta.rootDir !== "string" ||
    !path.isAbsolute(meta.rootDir) ||
    meta.rootDir.includes("\0") ||
    // A marker with no `moduleOptions` object predates this field and cannot
    // say which format its emit carries. Treating the absence as "no options"
    // would classify a CommonJS emit as an ES module, so the generation is
    // rejected and rebuilt instead. Every marker this version writes carries
    // the object, empty or not.
    typeof meta.moduleOptions !== "object" ||
    meta.moduleOptions === null ||
    Array.isArray(meta.moduleOptions) ||
    (meta.moduleOptions.module !== undefined &&
      typeof meta.moduleOptions.module !== "string") ||
    !Array.isArray(meta.outputs) ||
    meta.outputs.length === 0 ||
    !RuntimeEmitProvenance.isRecord(meta.emittedSources)
  ) {
    return null;
  }
  const emitDir = DependencyBuildGeneration.dependencyGenerationDir(
    cacheDir,
    meta.generation,
  );
  const recorded = new Set<string>();
  for (const output of meta.outputs) {
    if (typeof output !== "string" || !RuntimeEmitBundle.isScript(output))
      return null;
    const name = path.sep === "/" ? output : output.replaceAll("/", path.sep);
    if (!RuntimeEmitBundle.safeRelative(name) || recorded.has(name))
      return null;
    recorded.add(name);
  }
  try {
    if (
      canChange !== undefined &&
      (!readDependencyCache.canUseEmit(
        emitDir,
        emitDir,
        meta.emittedSources,
        canChange,
        meta.emittedProjectMarkers,
      ) ||
        (meta.bundledOutputs === true &&
          !fs
            .lstatSync(path.join(emitDir, RuntimeEmitBundle.filename))
            .isFile()))
    )
      return null;
    if (
      !DependencyBuildGeneration.emittedAnything(
        emitDir,
        meta.bundledOutputs === true,
        { names: recorded, writers: meta.emittedSources },
      )
    )
      return null;
  } catch {
    return null;
  }
  return {
    emitDir,
    ...(meta.bundledOutputs === true
      ? { bundledOutputs: meta.bundledOutputs }
      : {}),
    outputs: meta.outputs,
    emittedSources: meta.emittedSources,
    emittedProjectMarkers: meta.emittedProjectMarkers,
    emittedSourceProofFailures: meta.emittedSourceProofFailures,
    moduleOptions: projectModuleOptions(
      meta.moduleOptions as Record<string, unknown>,
    ),
    // Resolve source-root context through the shared native identity owner.
    // Exact source ownership comes from captured emittedSources, not this
    // root's spelling or a reconstruction of the output layout.
    rootDir: resolvePhysicalPath(meta.rootDir),
  };
}

/**
 * The managed generation check shared by dependency cache reads and runtime
 * publication.
 *
 * @evidence contracts/common.md#meaningful-documentation The reader explains historical cache misses and cooperative publication; the generation check identifies the copied marker exception.
 * @evidence contracts/common.md#principled-implementation Managed reads and publication share the generation's directory ownership and copied-marker checks.
 * @evidence contracts/common.md#clear-and-simple-design The check groups native path qualification and copied-marker validation with the cache reader that needs them.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A project marker in managed output needs an observed compiler source and matching byte observations; a filename is insufficient.
 * @evidence contracts/portability.md#os-neutral-implementation Directory containment and native identity use platform paths and the shared filesystem witness.
 * @evidence contracts/performance.md#efficient-algorithms Clean managed directories take the shared guard's fast path; copied markers require walking the affected ancestors and comparing observed JSON files.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Observations are current at each call because the caller can publish, move or discard a generation between reads.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Path and marker observations are synchronous and call-local; the namespace holds no handles or build generations.
 */
export namespace readDependencyCache {
  /**
   * Qualify a selected generation, including any JSON markers copied by its
   * compiler.
   */
  export function canUseEmit(
    emitDir: string,
    directory: string,
    emittedSources: Readonly<Record<string, readonly string[]>>,
    canChange?: (directory: string) => boolean,
    emittedProjectMarkers?: RuntimeProjectMarker.Proofs,
  ): boolean {
    if (canChange === undefined) return true;
    if (
      !isPathWithin(directory, emitDir) ||
      path.join(emitDir, path.relative(emitDir, directory)) !== directory
    )
      return false;
    if (canChange(directory)) return true;
    if (!canChange(path.dirname(emitDir))) return false;
    try {
      for (let current = directory; ; current = path.dirname(current)) {
        if (
          !fs.lstatSync(current).isDirectory() ||
          RuntimeFilesystem.realpathWitness(current) !== current
        )
          return false;
        for (const name of fs.readdirSync(current)) {
          if (!systemTempOutsideProject.isProjectMarker(name)) continue;
          const marker = path.join(current, name);
          if (
            !RuntimeProjectMarker.matches(
              marker,
              emittedSources[marker],
              emittedProjectMarkers?.[marker],
            )
          )
            return false;
        }
        if (current === emitDir) return true;
      }
    } catch {
      return false;
    }
  }
}
