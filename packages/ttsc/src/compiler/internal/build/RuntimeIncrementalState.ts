import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { OwnedTempDirectory } from "../../../internal/OwnedTempDirectory";
import { createProjectTempDirectory } from "../../../internal/createProjectTempDirectory";
import { nativeRealpath } from "../../../internal/pathIdentity/nativeRealpath";
import { recordCacheFileUse } from "../../../plugin/internal/source/recordCacheFileUse";
import { RuntimeEmitBundle } from "./RuntimeEmitBundle";
import { RuntimeOutputDelivery } from "./RuntimeOutputDelivery";

/**
 * Persisted cross-process incremental state for private `ttsx` runtime builds.
 *
 * Keeps two independent kinds of state cleanly separated:
 *
 * - Check-phase incremental state (`<key>.incremental-check.json`): holds
 *   upstream check-only `.tsbuildinfo` and `@ttsc/lint`'s per-file lint cache.
 *   Each build copies it into its own run-private directory, passes that
 *   private directory to the check host, and atomically publishes the updated
 *   state back via temp-and-rename so two concurrent runs never write one
 *   file.
 * - Emit-phase seed (`EmitSeed`): extracted strictly from one verified stored
 *   build (whose record checksum and bundle annex matched) or verified parked
 *   build that already contains `.ttsc.tsbuildinfo`. Carried-over outputs from
 *   the seed are admitted only after the emitting run writes a fresh valid
 *   `.ttsc.tsbuildinfo` proving every retained source is current and not
 *   pending emit. The verifier removes stale outputs and superseded maps.
 *
 * @evidence contracts/common.md#principled-implementation Check-only state stays isolated in per-run temporary directories published atomically, while emit seeding pairs verified outputs with the exact build-info written alongside them and admits carried-over outputs only under fresh upstream build-info proof.
 * @evidence contracts/common.md#clear-and-simple-design One internal namespace owns build-info path relocation, atomic check-state persistence, emit seeding and carried-output verification for both direct compiler and snapshot emit lanes.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Corrupt, missing or foreign build information triggers fallback rather than partial admission; stale seeded outputs for removed sources are deleted, and two generations are never combined without fresh proof.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains check-state concurrency safety, emit-seed provenance pairing and fresh build-info admission.
 * @evidence contracts/portability.md#os-neutral-implementation Native node:path resolution, directory-cached realpath identity and atomic temp-file rename operate across Windows and POSIX without shell commands or platform case assumptions.
 * @evidence contracts/performance.md#efficient-algorithms Check-state I/O reads and writes one checksummed envelope per miss; emit seeding extracts verified outputs once and carried-output verification performs one pass over listed sources and build-info entries. Both lists share source resolutions, native file IDs and misses without listing siblings.
 * @evidence contracts/performance.md#reuse-equivalent-work Preserves upstream incremental build information and lint state across invocations so private edits check, lint and emit only affected files.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Run-private check directories are removed in cleanup, check-state documents are size-capped and join the collected cache root, and temporary files are unlinked on publication failure.
 */
export namespace RuntimeIncrementalState {
  const CHECK_FORMAT = "ttsx-runtime-incremental-check-v1";
  const CHECK_SUFFIX = ".incremental-check.json";
  const TSGO_CHECK_SUFFIX = ".incremental-tsgo-check.json";
  const MAX_CHECK_BYTES = 64 * 1024 * 1024;
  export const BUILD_INFO_FILENAME = ".ttsc.tsbuildinfo";

  /**
   * Verified previous generation outputs seeded into the current emitDir.
   *
   * @evidence contracts/common.md#principled-implementation The record names a verified prior private emit directory, its relocated output ownership map, copied file names and the build-info path inside the current emit directory.
   * @evidence contracts/common.md#clear-and-simple-design One value type carries every fact carried-output verification needs for both direct and snapshot emit lanes.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The type records paths only and makes no admission decision; consumers must verify fresh build information before treating any output as carried.
   * @evidence contracts/common.md#meaningful-documentation Field comments explain the previous directory, ownership map, seeded files and build-info path.
   * @evidence contracts/portability.md#os-neutral-implementation Paths are native strings resolved by consumers with node:path; relative seeded names stay relative to the native emit directory.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The type declares fields only and performs no traversal or hashing.
   * @evidence contracts/performance.md#reuse-equivalent-work The record carries prior verified outputs and ownership for incremental emit reuse; callers accept them only under fresh build-info proof.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The value holds only caller-owned path strings and arrays and retains no handles.
   */
  export interface EmitSeed {
    /** Original emitDir the seeded outputs and build info were produced in. */
    previousEmitDir: string;
    /** Relocated map of seeded JS/marker output path -> [physicalSourcePath]. */
    emittedSources: Record<string, readonly string[]>;
    /** Relative paths of every file extracted/copied into the current emitDir. */
    seededFiles: readonly string[];
    /**
     * Absolute path of the seeded `.ttsc.tsbuildinfo` inside the current
     * emitDir.
     */
    buildInfoFile: string;
  }

  /**
   * Run-private check-phase incremental state handle.
   *
   * @evidence contracts/common.md#principled-implementation Each handle owns a private temporary directory and exposes atomic persistence and cleanup callbacks; concurrent runs never share a writable file.
   * @evidence contracts/common.md#clear-and-simple-design One handle groups the private directory path, state persistence and cleanup responsibility.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Persistence writes only validated state through the owner callback; callers cannot bypass it to a shared store file.
   * @evidence contracts/common.md#meaningful-documentation Member comments state the private directory, atomic publication and cleanup meaning.
   * @evidence contracts/portability.md#os-neutral-implementation The directory is a native path string; publication uses native temporary files and rename inside that directory.
   * @evidence contracts/performance.md#efficient-algorithms The handle adds constant field access; persistence and cleanup perform only their own bounded I/O.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The handle itself is per-run state and makes no reuse decision; its stored contents are validated by prepareCheckSession.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The handle exposes cleanup to remove the run-private directory and retains no state outside its callback closures.
   */
  export interface CheckSession {
    /**
     * Run-private directory containing `check.tsbuildinfo` and/or
     * `lint-state.json`.
     */
    dir: string;
    /**
     * Atomically publish updated state back to the store under `targetKey` (or
     * initial key). Return true only after installing the file, so the store
     * can register its environment even if the build produced no emit.
     *
     * @evidence contracts/common.md#principled-implementation Publishes checksummed state atomically through a temporary file rename inside the native store directory and never writes a shared file in place.
     * @evidence contracts/common.md#clear-and-simple-design One callback serializes the run-private state and renames it under the chosen target key.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts Change-refused, missing or oversized state returns without writing, and serialization failures never alter a build result.
     * @evidence contracts/common.md#meaningful-documentation The doc comment states the target-key default and atomic publication semantics.
     * @evidence contracts/portability.md#os-neutral-implementation node:path resolves the native directory and fs rename publishes atomically without shell commands.
     * @evidence contracts/performance.md#efficient-algorithms Reads two bounded state files and writes one checksummed envelope per publication.
     * @evidence contracts/performance.md#reuse-equivalent-work Stores validated check build-info and lint state under the key later invocations reuse.
     * @evidence contracts/performance.md#bound-retention-and-release-resources The document size is capped, the temporary file is unlinked after rename or failure and no handles are retained.
     */
    persist: (targetKey?: string) => boolean;
    /**
     * Remove the run-private temporary directory.
     *
     * @evidence contracts/common.md#principled-implementation Removes only the run-private temporary directory in a best-effort recursive delete.
     * @evidence contracts/common.md#clear-and-simple-design One callback owns removal of the directory created by prepareCheckSession.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts Never touches store files outside the private directory; removal failure is swallowed as best-effort.
     * @evidence contracts/common.md#meaningful-documentation The doc comment states that the run-private temporary directory is removed.
     * @evidence contracts/portability.md#os-neutral-implementation node:fs recursive force removal uses native paths across platforms.
     * @evidence contracts/performance.md#efficient-algorithms One directory-tree removal is proportional to files created for this run.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work Cleanup makes no reuse decision.
     * @evidence contracts/performance.md#bound-retention-and-release-resources Releases the run-private directory and retains nothing.
     */
    cleanup: () => void;
  }

  /**
   * Prepare a run-private directory seeded with the latest stored check-phase
   * incremental state for `(directory, candidateKeys, identity)`. Never shares
   * a writable file between concurrent runs. The directory lies inside `runDir`
   * when given, so whoever collects a killed run collects it too.
   *
   * @evidence contracts/common.md#principled-implementation Copies validated check build-info and lint state into a fresh run-private directory and publishes updates atomically without sharing writable files between concurrent runs.
   * @evidence contracts/common.md#clear-and-simple-design One constructor resolves candidate keys, validates checksum and identity, seeds the private files and returns persistence and cleanup callbacks.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Oversized, linked, malformed, checksum-mismatched or foreign-identity documents are skipped; failed publication never changes the build result.
   * @evidence contracts/common.md#meaningful-documentation The doc comment states private-directory isolation, candidate order and non-sharing across concurrent runs.
   * @evidence contracts/portability.md#os-neutral-implementation OwnedTempDirectory inside the run, or createProjectTempDirectory without one, selects a private directory, and node:path plus native rename place files atomically across platforms.
   * @evidence contracts/performance.md#efficient-algorithms Each candidate read verifies one checksummed envelope; persistence reads two bounded files and writes one envelope.
   * @evidence contracts/performance.md#reuse-equivalent-work Reuses verified cross-process check build-info and lint state under matching identity and checksum.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Run-private directories are removed by cleanup, or with their run when the process is killed first; document sizes are capped and failed publication unlinks its temporary file.
   */
  export function prepareCheckSession(props: {
    directory: string;
    key: string;
    candidateKeys?: readonly string[];
    identity: string;
    projectRoot: string;
    additionalProjectRoots?: readonly string[];
    /** Run that owns the directory; a system temp directory without one. */
    runDir?: string;
    canChange?: (directory: string) => boolean;
  }): CheckSession | undefined {
    let dir: string;
    try {
      dir =
        props.runDir !== undefined && props.canChange?.(props.runDir) !== false
          ? OwnedTempDirectory.create("ttsx-check-", props.runDir)
          : createProjectTempDirectory(
              "ttsc-check-incremental-",
              props.projectRoot,
              props.additionalProjectRoots,
            );
    } catch {
      return undefined;
    }
    const buildInfoTarget = path.join(dir, "check.tsbuildinfo");
    const lintStateTarget = path.join(dir, "lint-state.json");
    const keysToTry =
      props.candidateKeys !== undefined && props.candidateKeys.length > 0
        ? props.candidateKeys
        : [props.key];
    for (const candidateKey of keysToTry) {
      const storeFile = path.join(props.directory, candidateKey + CHECK_SUFFIX);
      try {
        if (props.canChange?.(props.directory) === false) break;
        const stat = fs.lstatSync(storeFile);
        if (
          !stat.isFile() ||
          stat.isSymbolicLink() ||
          stat.size > MAX_CHECK_BYTES
        )
          continue;
        const text = fs.readFileSync(storeFile, "utf8");
        const nl = text.indexOf("\n");
        if (nl === -1) continue;
        const header = JSON.parse(text.slice(0, nl)) as {
          format?: unknown;
          hash?: unknown;
        };
        const payload = text.slice(nl + 1);
        if (header?.format !== CHECK_FORMAT || header.hash !== digest(payload))
          continue;
        const entry = JSON.parse(payload) as {
          identity?: unknown;
          buildInfo?: unknown;
          lintState?: unknown;
        };
        if (entry?.identity !== props.identity) continue;
        recordCacheFileUse(storeFile);
        if (typeof entry.buildInfo === "string")
          fs.writeFileSync(buildInfoTarget, entry.buildInfo, "utf8");
        if (typeof entry.lintState === "string")
          fs.writeFileSync(lintStateTarget, entry.lintState, "utf8");
        break;
      } catch {
        /* Missing or damaged check state tries next candidate or falls back cleanly. */
      }
    }
    return {
      dir,
      persist: (targetKey?: string) => {
        try {
          if (props.canChange?.(props.directory) === false) return false;
          const publishKey = targetKey ?? props.key;
          const storeFile = path.join(
            props.directory,
            publishKey + CHECK_SUFFIX,
          );
          const buildInfo = readOptionalText(buildInfoTarget, MAX_CHECK_BYTES);
          const lintState = readOptionalText(lintStateTarget, MAX_CHECK_BYTES);
          if (buildInfo === undefined && lintState === undefined) return false;
          const payload = JSON.stringify({
            identity: props.identity,
            ...(buildInfo === undefined ? {} : { buildInfo }),
            ...(lintState === undefined ? {} : { lintState }),
          });
          const text = `${JSON.stringify({
            format: CHECK_FORMAT,
            hash: digest(payload),
          })}\n${payload}`;
          if (Buffer.byteLength(text) > MAX_CHECK_BYTES) return false;
          fs.mkdirSync(props.directory, { recursive: true });
          const temp = path.join(
            props.directory,
            `${publishKey}.${crypto.randomUUID()}.inc.tmp`,
          );
          try {
            fs.writeFileSync(temp, text, { encoding: "utf8", flag: "wx" });
            fs.renameSync(temp, storeFile);
            return true;
          } finally {
            try {
              fs.unlinkSync(temp);
            } catch {
              /* Already renamed or never created. */
            }
          }
        } catch {
          /* Incremental-state persistence failure never alters a build result. */
          return false;
        }
      },
      cleanup: () => {
        try {
          fs.rmSync(dir, { recursive: true, force: true });
        } catch {
          /* Best-effort private temp cleanup. */
        }
      },
    };
  }

  /**
   * Persist a standalone check `.tsbuildinfo` written by a failed plain-tsgo
   * build into `<directory>/<key>.incremental-tsgo-check.json` so a later run
   * can reuse upstream check diagnostics without combining any outputs. Return
   * true only after installing the file.
   *
   * @evidence contracts/common.md#principled-implementation Reads one standalone check build-info file and persists a checksummed identity-bound envelope for later check reuse without claiming that any outputs travel.
   * @evidence contracts/common.md#clear-and-simple-design One function serializes the source build-info and its directory into one bounded checksummed document.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Missing, oversized or change-refused state is skipped and persistence failure never changes a build result.
   * @evidence contracts/common.md#meaningful-documentation The doc comment states the source build-info, destination store and output-free reuse purpose.
   * @evidence contracts/portability.md#os-neutral-implementation Uses node:path and native atomic temporary-file rename inside the state directory without shell commands.
   * @evidence contracts/performance.md#efficient-algorithms Performs one optional size-bounded read and writes one checksummed envelope.
   * @evidence contracts/performance.md#reuse-equivalent-work Preserves the standalone check build-info so a later invocation can reuse upstream diagnostics.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The envelope is capped at the maximum check-state size and its temporary file is unlinked after rename or failure.
   */
  export function persistCheckBuildInfo(props: {
    directory: string;
    key: string;
    identity: string;
    sourceBuildInfoFile: string;
    sourceDir: string;
    canChange?: (directory: string) => boolean;
  }): boolean {
    try {
      if (props.canChange?.(props.directory) === false) return false;
      const raw = readOptionalText(props.sourceBuildInfoFile, MAX_CHECK_BYTES);
      if (raw === undefined) return false;
      const storeFile = path.join(
        props.directory,
        props.key + TSGO_CHECK_SUFFIX,
      );
      const payload = JSON.stringify({
        identity: props.identity,
        buildInfo: raw,
        buildInfoDir: props.sourceDir,
      });
      const text = `${JSON.stringify({
        format: CHECK_FORMAT,
        hash: digest(payload),
      })}\n${payload}`;
      if (Buffer.byteLength(text) > MAX_CHECK_BYTES) return false;
      fs.mkdirSync(props.directory, { recursive: true });
      const temp = path.join(
        props.directory,
        `${props.key}.${crypto.randomUUID()}.inc.tmp`,
      );
      try {
        fs.writeFileSync(temp, text, { encoding: "utf8", flag: "wx" });
        fs.renameSync(temp, storeFile);
        return true;
      } finally {
        try {
          fs.unlinkSync(temp);
        } catch {
          /* Already renamed or never created. */
        }
      }
    } catch {
      /* Persistence failure never alters a build result. */
      return false;
    }
  }

  /**
   * Seed a standalone check-only `.tsbuildinfo` (without any JS outputs) into
   * `targetDir/.ttsc.tsbuildinfo` when no verified emitted generation exists
   * yet. State that was written in `targetDir` itself is refused, since only
   * another directory makes upstream emit every file again. An occupied
   * build-info path belongs to its existing writer.
   *
   * @evidence contracts/common.md#principled-implementation Validates a checksummed identity-matched standalone build-info envelope and relocates it with outputsTravel false so upstream re-emits while reusing unchanged diagnostics.
   * @evidence contracts/common.md#clear-and-simple-design One function searches candidate keys, validates the envelope and writes one relocated target build-info file.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Corrupt, foreign, missing, oversized or same-directory state returns false and no output is claimed to travel with the check-only state.
   * @evidence contracts/common.md#meaningful-documentation The doc comment and inline note explain the output-free seeding and why the emit location still changes.
   * @evidence contracts/portability.md#os-neutral-implementation Validates native directories, relocates dot-relative paths and uses exclusive open to preserve existing names and their aliases.
   * @evidence contracts/performance.md#efficient-algorithms Reads one checksummed candidate envelope per attempt and writes one relocated build-info file.
   * @evidence contracts/performance.md#reuse-equivalent-work Reuses upstream check diagnostics across invocations when no verified emitted generation exists yet.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The envelope size is capped, the store file joins cache tracking and failed writes withdraw only their own partial file.
   */
  export function seedCheckOnlyBuildInfo(props: {
    directory: string;
    key: string;
    candidateKeys?: readonly string[];
    identity: string;
    targetDir: string;
    canChange?: (directory: string) => boolean;
  }): boolean {
    if (props.canChange?.(props.directory) === false) return false;
    const keysToTry =
      props.candidateKeys !== undefined && props.candidateKeys.length > 0
        ? props.candidateKeys
        : [props.key];
    for (const candidateKey of keysToTry) {
      let delivery: RuntimeOutputDelivery | undefined;
      try {
        const storeFile = path.join(
          props.directory,
          candidateKey + TSGO_CHECK_SUFFIX,
        );
        const stat = fs.lstatSync(storeFile);
        if (
          !stat.isFile() ||
          stat.isSymbolicLink() ||
          stat.size > MAX_CHECK_BYTES
        )
          continue;
        const text = fs.readFileSync(storeFile, "utf8");
        const nl = text.indexOf("\n");
        if (nl === -1) continue;
        const header = JSON.parse(text.slice(0, nl)) as {
          format?: unknown;
          hash?: unknown;
        };
        const payload = text.slice(nl + 1);
        if (header?.format !== CHECK_FORMAT || header.hash !== digest(payload))
          continue;
        const entry = JSON.parse(payload) as {
          identity?: unknown;
          buildInfo?: unknown;
          buildInfoDir?: unknown;
        };
        if (
          entry?.identity !== props.identity ||
          typeof entry.buildInfo !== "string" ||
          typeof entry.buildInfoDir !== "string" ||
          !path.isAbsolute(entry.buildInfoDir) ||
          // State of this same directory would claim the outputs that went
          // with its build, and nothing would be emitted (samchon/ttsc#2879).
          path.resolve(entry.buildInfoDir) === path.resolve(props.targetDir)
        )
          continue;
        recordCacheFileUse(storeFile);
        // No output of that build travels with this state. Its output
        // directories keep naming where those outputs were written, so upstream
        // sees a changed emit location and emits every file again while still
        // reusing the unchanged files' semantic diagnostics.
        const relocated = relocateBuildInfo(
          entry.buildInfo,
          entry.buildInfoDir,
          props.targetDir,
          { outputsTravel: false },
        );
        delivery = new RuntimeOutputDelivery(props.targetDir);
        delivery.write(
          path.join(props.targetDir, BUILD_INFO_FILENAME),
          relocated,
        );
        return true;
      } catch (error) {
        delivery?.rollback();
        // All candidates would compete for this same occupied path.
        if (delivery && (error as NodeJS.ErrnoException).code === "EEXIST")
          return false;
      }
    }
    return false;
  }

  /**
   * Extract verified outputs and `.ttsc.tsbuildinfo` from a stored bundle or
   * verified parked directory into `targetEmitDir` for incremental emit.
   * Returns undefined if the source carries no `.ttsc.tsbuildinfo` or fails
   * extraction, leaving `targetEmitDir` clean.
   *
   * @evidence contracts/common.md#principled-implementation Extracts or copies one verified stored or parked generation with its build-info into a private emit directory and rolls back partial extraction on failure.
   * @evidence contracts/common.md#clear-and-simple-design One function accepts bundle or directory sources, validates build-info presence, relocates relative paths and returns the seed record.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Sources without build-info, aliased entries or failed extraction return undefined and leave the target clean.
   * @evidence contracts/common.md#meaningful-documentation The doc comment states source expectations, relocation and clean failure.
   * @evidence contracts/portability.md#os-neutral-implementation Uses node:path, RuntimeEmitBundle inspection/extraction or native file copies and rejects symbolic-link entries.
   * @evidence contracts/performance.md#efficient-algorithms One inspect/extract or copy pass visits each seeded file once; relocation parses one build-info document.
   * @evidence contracts/performance.md#reuse-equivalent-work Restores one verified previous generation's outputs and build-info so incremental emit can reuse unaffected outputs.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Delivery tracks its files and created directories through build-info relocation. A failed seed withdraws both, subject to native removal errors.
   */
  export function seedEmitDir(props: {
    targetEmitDir: string;
    sourceEmitDir: string;
    relocatedEmittedSources: Record<string, readonly string[]>;
    fromBundle?: { file: string; annex: string };
    fromDirectory?: string;
  }): EmitSeed | undefined {
    let delivery: RuntimeOutputDelivery | undefined;
    const relativeNames: string[] = [];
    try {
      if (props.fromBundle !== undefined) {
        delivery = RuntimeEmitBundle.extract(
          props.fromBundle.file,
          props.targetEmitDir,
          [],
          props.fromBundle.annex,
          { required: BUILD_INFO_FILENAME, relativeNames },
        );
      } else if (props.fromDirectory !== undefined) {
        const bi = path.join(props.fromDirectory, BUILD_INFO_FILENAME);
        if (!fs.existsSync(bi)) return undefined;
        delivery = new RuntimeOutputDelivery(props.targetEmitDir);
        copyTree(
          props.fromDirectory,
          props.targetEmitDir,
          "",
          delivery,
          relativeNames,
        );
      } else {
        return undefined;
      }
      const buildInfoFile = path.join(props.targetEmitDir, BUILD_INFO_FILENAME);
      if (!fs.existsSync(buildInfoFile)) {
        delivery.rollback();
        return undefined;
      }
      if (
        path.resolve(props.sourceEmitDir) !== path.resolve(props.targetEmitDir)
      ) {
        const raw = fs.readFileSync(buildInfoFile, "utf8");
        const relocated = relocateBuildInfo(
          raw,
          props.sourceEmitDir,
          props.targetEmitDir,
        );
        if (relocated !== raw)
          fs.writeFileSync(buildInfoFile, relocated, "utf8");
      }
      return {
        previousEmitDir: props.sourceEmitDir,
        emittedSources: props.relocatedEmittedSources,
        seededFiles: relativeNames,
        buildInfoFile,
      };
    } catch {
      delivery?.rollback();
      return undefined;
    }
  }

  /**
   * Relocate source-side relative paths in an upstream `.tsbuildinfo` JSON
   * document from `fromDir` to `toDir`.
   *
   * Output-relative fields (`outDir`, `declarationDir`) stay anchored inside
   * `toDir` when the outputs they describe travel with the build info. When
   * they do not, those fields keep naming the original directory, so upstream
   * reads a changed emit location and marks every file pending emit.
   *
   * Corrupt or non-object JSON is returned untouched so upstream rejects it and
   * performs a complete check and emit.
   *
   * @evidence contracts/common.md#principled-implementation Relocates only dot-relative source entries in a parsed build-info document and keeps output anchors when outputs do not travel with the state.
   * @evidence contracts/common.md#clear-and-simple-design One path mover applies the same from/to anchor to source lists and option paths.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Corrupt or non-object JSON returns untouched, and library names or absolute entries are never rewritten.
   * @evidence contracts/common.md#meaningful-documentation The doc comment states dot-relative grammar, output travel behavior and corrupt-input fallback.
   * @evidence contracts/portability.md#os-neutral-implementation node:path resolves native roots and converts relative entries to forward-slash build-info spelling.
   * @evidence contracts/performance.md#efficient-algorithms Parses, walks listed entries once and serializes one JSON pass.
   * @evidence contracts/performance.md#reuse-equivalent-work Relocates verified build-info source paths so reused state describes the current private emit layout.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Works on and returns strings with no retained state.
   */
  export function relocateBuildInfo(
    text: string,
    fromDir: string,
    toDir: string,
    layout: { outputsTravel: boolean } = { outputsTravel: true },
  ): string {
    const from = path.resolve(fromDir);
    const to = path.resolve(toDir);
    const outputsTravel = layout.outputsTravel;
    if (from === to) return text;
    let parsed: Record<string, unknown>;
    try {
      const value: unknown = JSON.parse(text);
      if (typeof value !== "object" || value === null || Array.isArray(value))
        return text;
      parsed = value as Record<string, unknown>;
    } catch {
      return text;
    }
    const move = (entry: string): string => {
      // Upstream's build-info grammar reserves bare non-relative names such as
      // `lib.es5.d.ts` for default-library files resolved against the compiler's
      // own library directory. Only dot-relative entries are anchored at the
      // build-info directory and may move with it.
      if (!isBuildInfoDotRelative(entry)) return entry;
      const abs = path.resolve(from, entry);
      const rel = path.relative(to, abs).split(path.sep).join("/");
      if (rel === "") return ".";
      if (
        rel === "." ||
        rel === ".." ||
        rel.startsWith("./") ||
        rel.startsWith("../") ||
        path.isAbsolute(rel) ||
        /^[A-Za-z]:\//.test(rel)
      )
        return rel;
      return "./" + rel;
    };
    for (const key of ["fileNames", "packageJsons", "missingPackageJsons"]) {
      const list = parsed[key];
      if (Array.isArray(list))
        parsed[key] = list.map((item) =>
          typeof item === "string" ? move(item) : item,
        );
    }
    const opts = parsed.options;
    if (typeof opts === "object" && opts !== null && !Array.isArray(opts)) {
      const options = opts as Record<string, unknown>;
      for (const key of ["rootDir", "baseUrl", "pathsBasePath"])
        if (typeof options[key] === "string")
          options[key] = move(options[key] as string);
      if (!outputsTravel)
        for (const key of ["outDir", "declarationDir"])
          if (typeof options[key] === "string")
            options[key] = move(options[key] as string);
      for (const key of ["typeRoots", "rootDirs"])
        if (Array.isArray(options[key]))
          options[key] = (options[key] as unknown[]).map((item) =>
            typeof item === "string" ? move(item) : item,
          );
    }
    return JSON.stringify(parsed);
  }

  /**
   * Verify carried-over seeded outputs against the fresh `.ttsc.tsbuildinfo`
   * written by the emitting run and the current Program's listed sources.
   *
   * - A rewritten script keeps an external map only if the compiler wrote it.
   * - Stale seeded outputs whose owning source left the Program are deleted. A
   *   removal error stops verification before cache admission.
   * - Unwritten seeded outputs whose owning source is still unique, retains its
   *   physical identity and is marked up-to-date (not pending emit and not in
   *   `changeFileSet`) by the fresh build info are admitted with proof.
   * - Any unproven retained output returns `{ ok: false }` so the caller falls
   *   back to a clean unseeded emit rather than combining two generations.
   *
   * @evidence contracts/common.md#principled-implementation Fresh build information must prove the unique physical owner of each carried script. Only those scripts carry maps. A still-listed owner whose output moved without a write requires a fresh emit.
   * @evidence contracts/common.md#clear-and-simple-design One pass indexes predicted output owners, reads up-to-date build-info sources and returns carried ownership or a failure reason.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Unproven, ambiguous, missing or nonordinary outputs return ok false or are removed; generations are never combined without proof.
   * @evidence contracts/common.md#meaningful-documentation The doc comment states stale deletion, admission proof and clean fallback.
   * @evidence contracts/portability.md#os-neutral-implementation node:path and cached native realpath plus device and inode comparisons exclude blocked aliases without OS-specific case assumptions.
   * @evidence contracts/performance.md#efficient-algorithms One realpath per parent spelling and one lstat per physical candidate serve both lists. Only stale seed entries need an index of retained file IDs, prepared once.
   * @evidence contracts/performance.md#reuse-equivalent-work Enables carried-over output reuse only under fresh upstream build-info proof.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Returns only the carried path map. Resolved parents, source hits and misses live for one verification.
   */
  export function verifyCarriedOutputs(props: {
    emitDir: string;
    seed: EmitSeed;
    listed: readonly string[];
    /** Absolute output paths written in this emit, including source maps. */
    written: ReadonlySet<string>;
    predictOutputs: (source: string) => string[];
    status: number;
    skipDiagnosticsCheck: boolean;
  }):
    | { ok: true; carriedSources: Record<string, readonly string[]> }
    | { ok: false; reason: string } {
    if (props.status !== 0 && !props.skipDiagnosticsCheck) {
      // Failed checked build (e.g. noEmitOnError): remove all seeded outputs
      // except `.ttsc.tsbuildinfo` (which the caller may persist for check reuse).
      clearSeededOutputsKeepingBuildInfo(props.emitDir, props.seed.seededFiles);
      return { ok: true, carriedSources: Object.create(null) };
    }
    const resolvePhysical = createCachedPhysicalResolver();
    const isUpToDate = buildInfoSourceProof(
      props.seed.buildInfoFile,
      props.emitDir,
      resolvePhysical,
    );
    if (isUpToDate === undefined)
      return { ok: false, reason: "fresh incremental build-info unavailable" };

    // Index current Program sources that predict each output path.
    const predictedOwners = new Map<string, Set<PhysicalSource>>();
    const unwritten = new Set<string>();
    for (const source of props.listed) {
      const outputs = props.predictOutputs(source);
      if (outputs.length === 0) continue;
      const physical = resolvePhysical(source);
      if (physical === undefined)
        return { ok: false, reason: `unreadable listed source: ${source}` };
      if (!outputs.some((output) => props.written.has(output)))
        unwritten.add(physical.id);
      for (const output of outputs) {
        let set = predictedOwners.get(output);
        if (set === undefined) {
          set = new Set<PhysicalSource>();
          predictedOwners.set(output, set);
        }
        set.add(physical);
      }
    }

    const carriedSources: Record<string, readonly string[]> =
      Object.create(null);
    const keepFiles = new Set<string>([path.resolve(props.seed.buildInfoFile)]);
    for (const [output, seededOwners] of Object.entries(
      props.seed.emittedSources,
    )) {
      const resolvedOutput = path.resolve(output);
      if (props.written.has(resolvedOutput)) continue;
      const currentOwners = predictedOwners.get(resolvedOutput);
      if (currentOwners === undefined) {
        // A changed layout or spelling does not mean the source left the
        // Program. Never drop its only script without a replacement (#3543).
        for (const owner of seededOwners) {
          const source = resolvePhysical(owner);
          if (source !== undefined && unwritten.has(source.id))
            return {
              ok: false,
              reason: `carried output moved without a write: ${resolvedOutput}`,
            };
        }
        continue;
      }
      if (currentOwners.size !== 1 || seededOwners.length !== 1)
        return {
          ok: false,
          reason: `ambiguous carried output ownership: ${resolvedOutput}`,
        };
      const [currentPhysical] = currentOwners;
      const owner = seededOwners[0]!;
      if (!matchesOwner(currentPhysical!, owner))
        return {
          ok: false,
          reason: `carried output owner identity moved: ${resolvedOutput}`,
        };
      if (!isUpToDate(currentPhysical!, owner))
        return {
          ok: false,
          reason: `carried output source not proved up-to-date by build info: ${owner}`,
        };
      try {
        const stat = fs.lstatSync(resolvedOutput);
        if (!stat.isFile() || stat.isSymbolicLink())
          return {
            ok: false,
            reason: `carried output missing or nonordinary: ${resolvedOutput}`,
          };
      } catch {
        return {
          ok: false,
          reason: `carried output unreadable: ${resolvedOutput}`,
        };
      }
      carriedSources[resolvedOutput] = [owner];
      keepFiles.add(resolvedOutput);
      keepFiles.add(resolvedOutput + ".map");
    }

    // An inline rewrite leaves the old external map in the seed. Only a
    // carried script keeps its map without a separate write (#3539).
    let retained: Set<string> | undefined;
    let remove: ReturnType<typeof privateRemoval> | undefined;
    for (const rel of props.seed.seededFiles) {
      const full = path.resolve(props.emitDir, rel);
      if (props.written.has(full) || keepFiles.has(full)) continue;
      // A case-only rename may have overwritten the old spelling. Recreate
      // the output under its new name so the bundle indexes that exact name.
      if (retained === undefined) {
        retained = new Set();
        for (const files of [props.written, keepFiles])
          for (const output of files) {
            const file = resolvePhysical(output);
            if (file !== undefined) retained.add(file.id);
          }
      }
      const stale = resolvePhysical(full);
      if (stale !== undefined && retained.has(stale.id))
        return { ok: false, reason: `seed aliases a retained file: ${full}` };
      remove ??= privateRemoval(props.emitDir);
      remove(full);
    }
    return { ok: true, carriedSources };
  }

  /**
   * Remove the seed and build information. Before a retry also remove the
   * failed attempt's private writes, including new scripts and maps (#3543). A
   * retry requires an empty tree of ordinary directories. A partial report may
   * have omitted a file. Leave it alone and refuse the retry (#3548).
   *
   * @evidence contracts/common.md#principled-implementation The union of seed and private write paths includes files created only by the discarded attempt. No unrelated directory contents are swept.
   * @evidence contracts/common.md#clear-and-simple-design One helper resolves each recorded relative path under emitDir and unlinks it with build-info.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Missing files are harmless. Other failures propagate before a retry.
   * @evidence contracts/common.md#meaningful-documentation The comment identifies which paths belong to a discarded emit.
   * @evidence contracts/portability.md#os-neutral-implementation Resolved paths must start with the exact private directory and separator. Native lstat refuses directory links.
   * @evidence contracts/performance.md#efficient-algorithms One removal per distinct resolved name and one inspection per parent. Only a proposed retry lists the remaining directories once and stops at the first unexpected entry.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Cleanup makes no reuse decision.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Removes recorded files and retains nothing.
   */
  export function clearSeededFiles(
    emitDir: string,
    seededFiles: readonly string[],
    written?: Iterable<string>,
  ): void {
    const remove = privateRemoval(emitDir);
    for (const rel of seededFiles) remove(rel);
    remove(BUILD_INFO_FILENAME);
    if (written === undefined) return;
    for (const output of written) remove(output);
    const pending = [emitDir];
    while (pending.length) {
      const directory = pending.pop()!;
      if (!fs.lstatSync(directory).isDirectory())
        throw new Error(`Invalid private output directory: ${directory}`);
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const file = path.join(directory, entry.name);
        if (!entry.isDirectory())
          throw new Error(`Unexpected private output before retry: ${file}`);
        pending.push(file);
      }
    }
  }

  /**
   * Remove seeded outputs except `.ttsc.tsbuildinfo`.
   *
   * @evidence contracts/common.md#principled-implementation Removes carried-over outputs after a failed checked build while keeping the fresh build-info file for check-state persistence.
   * @evidence contracts/common.md#clear-and-simple-design One helper resolves each recorded seeded path under emitDir and skips the fixed build-info path.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Only recorded seeded outputs are unlinked and build-info is never removed; absent files are ignored.
   * @evidence contracts/common.md#meaningful-documentation The doc comment states that only the build-info exception remains.
   * @evidence contracts/portability.md#os-neutral-implementation node:path resolves relative names against the native emit directory before unlinking.
   * @evidence contracts/performance.md#efficient-algorithms Linear in the recorded seeded file count.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Cleanup makes no reuse decision.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Removes recorded outputs and retains nothing.
   */
  export function clearSeededOutputsKeepingBuildInfo(
    emitDir: string,
    seededFiles: readonly string[],
  ): void {
    const remove = privateRemoval(emitDir, true);
    for (const rel of seededFiles) remove(rel);
  }

  /** A compiler may also report adjacent outputs outside our private tree. */
  function privateRemoval(emitDir: string, keepState = false) {
    const root = path.resolve(emitDir);
    const prefix = root + path.sep;
    const visited = new Set<string>();
    if (keepState) visited.add(path.join(root, BUILD_INFO_FILENAME));
    const parents = new Set<string>();
    return (name: string): void => {
      const file = path.resolve(root, name);
      if (!file.startsWith(prefix) || visited.has(file)) return;
      visited.add(file);
      let parent = path.dirname(file);
      while (!parents.has(parent)) {
        const stat = fs.lstatSync(parent, { throwIfNoEntry: false });
        if (stat === undefined) return;
        if (!stat.isDirectory())
          throw new Error(`Invalid private output directory: ${parent}`);
        parents.add(parent);
        if (parent === root) break;
        parent = path.dirname(parent);
      }
      fs.rmSync(file, { force: true });
    };
  }

  /**
   * Check carried owners against versioned build information. A pending or
   * unversioned alias vetoes reuse even through a different native name.
   */
  function buildInfoSourceProof(
    buildInfoFile: string,
    emitDir: string,
    resolvePhysical: ReturnType<typeof createCachedPhysicalResolver>,
  ): ((source: PhysicalSource, owner: string) => boolean) | undefined {
    let parsed: {
      version?: unknown;
      fileNames?: unknown;
      fileInfos?: unknown;
      affectedFilesPendingEmit?: unknown;
      changeFileSet?: unknown;
    };
    try {
      const text = fs.readFileSync(buildInfoFile, "utf8");
      const value: unknown = JSON.parse(text);
      if (typeof value !== "object" || value === null || Array.isArray(value))
        return undefined;
      parsed = value as typeof parsed;
    } catch {
      return undefined;
    }
    if (
      typeof parsed.version !== "string" ||
      parsed.version.length === 0 ||
      !Array.isArray(parsed.fileNames) ||
      !Array.isArray(parsed.fileInfos)
    )
      return undefined;

    // TypeScript-Go indexes version records by one-based file ID. FileNames
    // can also include resolution-only paths without a version (#2191).
    const count = parsed.fileNames.length;
    const validId = (id: unknown): id is number =>
      typeof id === "number" &&
      Number.isSafeInteger(id) &&
      id >= 1 &&
      id <= count;
    const pending = new Set<number>();
    if (parsed.affectedFilesPendingEmit !== undefined) {
      if (!Array.isArray(parsed.affectedFilesPendingEmit)) return undefined;
      for (const entry of parsed.affectedFilesPendingEmit) {
        if (
          Array.isArray(entry) &&
          !(
            entry.length === 1 ||
            (entry.length === 2 && Number.isSafeInteger(entry[1]))
          )
        )
          return undefined;
        const id = Array.isArray(entry) ? entry[0] : entry;
        if (!validId(id)) return undefined;
        pending.add(id);
      }
    }
    if (parsed.changeFileSet !== undefined) {
      if (!Array.isArray(parsed.changeFileSet)) return undefined;
      for (const id of parsed.changeFileSet) {
        if (!validId(id)) return undefined;
        pending.add(id);
      }
    }

    // One pending name vetoes all aliases. A positive version, however,
    // proves only its own physical spelling, not every hard link (#2191).
    const versions = new Map<string, PhysicalSource | Set<string> | null>();
    for (let i = 0; i < parsed.fileNames.length; ++i) {
      const raw = parsed.fileNames[i];
      if (
        typeof raw !== "string" ||
        (!isBuildInfoDotRelative(raw) && !isBuildInfoAbsolute(raw))
      )
        continue;
      const info = parsed.fileInfos[i];
      const version = typeof info === "string" ? info : info?.version;
      const physical = resolvePhysical(raw, emitDir);
      if (physical === undefined) continue;
      const id = physical.id;
      const known = versions.get(id);
      if (known === null) continue;
      if (pending.has(i + 1) || typeof version !== "string" || !version) {
        versions.set(id, null);
      } else if (known === undefined) versions.set(id, physical);
      else if (known !== physical) {
        const names = known instanceof Set ? known : new Set<string>();
        if (!(known instanceof Set)) {
          const first = canonicalName(known);
          if (first !== null) names.add(first);
        }
        const name = canonicalName(physical);
        if (name !== null) names.add(name);
        versions.set(id, names);
      }
    }
    return (source, owner) => {
      const version = versions.get(source.id);
      if (version == null) return false;
      return version instanceof Set
        ? version.has(owner)
        : matchesOwner(version, owner);
    };
  }

  function isBuildInfoDotRelative(entry: string): boolean {
    return (
      entry === "." ||
      entry === ".." ||
      entry.startsWith("./") ||
      entry.startsWith("../") ||
      entry.startsWith(".\\") ||
      entry.startsWith("..\\")
    );
  }

  function isBuildInfoAbsolute(entry: string): boolean {
    return path.isAbsolute(entry) || /^[A-Za-z]:[/\\]/.test(entry);
  }

  interface PhysicalSource {
    path: string;
    id: string;
    canonical?: string | null;
  }

  function canonicalName(source: PhysicalSource): string | null {
    if (source.canonical === undefined) {
      try {
        source.canonical = nativeRealpath(source.path);
      } catch {
        source.canonical = null;
      }
    }
    return source.canonical;
  }

  function matchesOwner(source: PhysicalSource, owner: string): boolean {
    return source.path === owner || canonicalName(source) === owner;
  }

  // Build information and the program list share one verification. Discard
  // both hits and misses before the next build can retarget a directory link.
  function createCachedPhysicalResolver() {
    const parents = new Map<string, string | null>();
    const sources = new Map<string, PhysicalSource | null>();
    const inspect = (file: string): PhysicalSource | null => {
      const prior = sources.get(file);
      if (prior !== undefined) return prior;
      let source: PhysicalSource | null = null;
      try {
        const stat = fs.lstatSync(file, {
          bigint: true,
          throwIfNoEntry: false,
        });
        if (stat?.isFile())
          source = { path: file, id: stat.dev + ":" + stat.ino };
        else if (stat?.isSymbolicLink()) source = inspect(nativeRealpath(file));
      } catch {
        // An unreadable path cannot supply an owner.
      }
      sources.set(file, source);
      return source;
    };
    return (file: string, base?: string): PhysicalSource | undefined => {
      const absolute =
        base === undefined ? path.resolve(file) : path.resolve(base, file);
      const parent = path.dirname(absolute);
      let dir = parents.get(parent);
      if (dir === undefined) {
        try {
          dir = nativeRealpath(parent);
        } catch {
          dir = null;
        }
        parents.set(parent, dir);
      }
      if (dir === null) return undefined;
      return inspect(path.join(dir, path.basename(absolute))) ?? undefined;
    };
  }

  function copyTree(
    sourceDir: string,
    targetDir: string,
    prefix: string,
    delivery: RuntimeOutputDelivery,
    relativeNames: string[],
  ): void {
    for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) throw new Error("aliased seeded output");
      const src = path.join(sourceDir, entry.name);
      const dst = path.join(targetDir, entry.name);
      const rel =
        prefix.length === 0 ? entry.name : path.join(prefix, entry.name);
      if (entry.isDirectory()) {
        delivery.prepare(dst);
        copyTree(src, dst, rel, delivery, relativeNames);
      } else if (entry.isFile()) {
        fs.copyFileSync(src, dst, fs.constants.COPYFILE_EXCL);
        delivery.files.push(dst);
        relativeNames.push(rel);
      } else {
        throw new Error("nonordinary seeded output");
      }
    }
  }

  function readOptionalText(
    file: string,
    maxBytes: number,
  ): string | undefined {
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxBytes)
        return undefined;
      return fs.readFileSync(file, "utf8");
    } catch {
      return undefined;
    }
  }

  function digest(text: string): string {
    return crypto.createHash("sha256").update(text).digest("hex");
  }
}
