import fs from "node:fs";
import path from "node:path";

import { createProjectTempDirectory } from "../../internal/createProjectTempDirectory";
import { createFilesystemPathIdentityContext } from "../../internal/pathIdentity/createFilesystemPathIdentityContext";
import type { TtscSingleFileEmitOptions } from "../../structures/internal/TtscSingleFileEmitOptions";
import { EmitOwnershipIndex } from "./EmitOwnershipIndex";
import { WatchInputPublication } from "./build/WatchInputPublication";
import { runBuild } from "./build/runBuild";
import { CompilerProjectSelection } from "./project/CompilerProjectSelection";
import { readProjectConfig } from "./project/readProjectConfig";

/**
 * Emit one source file by building its project into a temporary directory.
 *
 * The full project is compiled with its `rootDir` pinned, and the output is
 * selected through the producing build's emitted-source provenance and current
 * physical source identity. Missing or ambiguous ownership is refused without
 * source-map or filename-precedence inference. Temp-directory removal in
 * `finally` is attempted after acquisition, including failure paths. Removal
 * failure propagates on success and is aggregated with an earlier operation
 * failure rather than replacing it.
 *
 * Temporary placement excludes the selected project and invocation roots. The
 * source path supplies output identity and can lie outside those roots.
 *
 * A launcher-supplied selection shares its project and original compiler
 * argument cwd with public output planning. Response freshness is checked
 * before native work and publication; these sequential checks do not pin bytes
 * atomically. Callers without that record retain explicit config/nearest-file
 * discovery. Watch-input handlers must complete synchronously; use
 * {@link runSingleFileEmit.async} for promise-returning handlers.
 *
 * A launcher request that explicitly suppresses JavaScript checks membership in
 * the compiler's reported Program instead. A spelling miss can require a
 * physical identity lookup for every member (#3495).
 *
 * @returns JavaScript text or an empty string for a launcher check.
 * @throws On build failure, a missing source or ambiguous ownership.
 * @evidence contracts/common.md#principled-implementation The supplied invocation selection or legacy locator establishes one project and compiler argument base; current response observations, effective rootDir precedence and isolated emission preserve that producing invocation; its emitted-source provenance and current physical source identity select the actual written output before optional caller-directed writing.
 * @evidence contracts/common.md#clear-and-simple-design One operation owns project emission, optional public copy and returned text. A supplied existing selection replaces repeated discovery; delegated option interpretation and provenance retain their owners.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Missing or ambiguous provenance cannot become ownership through basename, source-map presence or extension precedence; inferred-root pinning addresses the compiler's injected-outDir requirement.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain exact-source selection, missing owned output and temporary lifetime.
 * @evidence contracts/performance.md#efficient-algorithms One project build owns compiler option reporting. A check searches its reported files and resolves aliases on a spelling miss. An emit enumerates and sorts outputs, indexes producer associations and reads only the selected file. Both paths verify the supplied response observations.
 *
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work This invocation observes the project's current compiler/plugin effects and owns no valid-generation cache; equivalent build sharing belongs to higher-level runtime owners.
 *
 * @evidence contracts/performance.md#bound-retention-and-release-resources One accepted private output directory reaches removal in finally after success, build failure, lookup failure or output writing; acquisition has its own failure limitations. The index and selected text live until return/throw and transfer text to the caller, without an output-byte ceiling or timeout supplied here. Cleanup failure propagates after success and aggregates with the original failure and cause after an unsuccessful operation, so neither outcome is hidden.
 * @evidence contracts/portability.md#os-neutral-implementation Native paths and filesystem identities use Node APIs, child execution uses argument arrays, and optional output targets resolve from the invocation cwd on each supported host.
 */
export function runSingleFileEmit(
  options: TtscSingleFileEmitOptions,
  selection?: ReturnType<typeof CompilerProjectSelection.read>,
): string {
  return WatchInputPublication.run(runSingleFileEmit.steps(options, selection));
}

/**
 * Keep synchronous and awaited single-file emission on one temporary lifetime.
 *
 * @evidence contracts/common.md#principled-implementation Both entries share project/root selection, producing build, response freshness, provenance lookup and temporary-output cleanup; awaited completion joins every nested publication before compilation and output selection.
 * @evidence contracts/common.md#clear-and-simple-design One generator owns project emission, optional public output and cleanup for both completion modes; the companion adds a runner without another output-selection implementation.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Pending registration cannot authorize a build, and rejected publication reaches the same temporary cleanup path. Completion mode preserves response checks and provenance instead of reconstructing source ownership from filenames.
 * @evidence contracts/common.md#meaningful-documentation Each entry states completion mode and the shared temporary lifetime; sequence prose requires rejection delivery into its finally path, while the primary entry documents output selection and cleanup failures.
 * @evidence contracts/portability.md#os-neutral-implementation The shared sequence retains existing native source/output identity, cwd bases and private-directory handling across suspension without another native boundary.
 * @evidence contracts/performance.md#efficient-algorithms One project selection and full-project build serve one provenance lookup; each handoff is awaited once with no additional source or output traversal.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each sequence owns fresh compiler effects rather than an output cache or shared generation; higher-level owners decide equivalent build reuse.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One accepted private output directory spans nested handoff and build work, and the existing finally path removes it on success or failure and preserves cleanup error aggregation.
 */
export namespace runSingleFileEmit {
  /**
   * Await watch-input registration before emitting and selecting one source's
   * JavaScript. Rejected publication follows the same temporary cleanup path.
   */
  export function async(
    options: TtscSingleFileEmitOptions,
    selection?: ReturnType<typeof CompilerProjectSelection.read>,
  ): Promise<string> {
    return WatchInputPublication.runAsync(steps(options, selection));
  }

  /**
   * Emit through one selected project while suspending at watch handoffs.
   * Internal completion runners must deliver rejection into this sequence so
   * its finally block retains temporary-output cleanup ownership.
   */
  export function* steps(
    options: TtscSingleFileEmitOptions,
    selection?: ReturnType<typeof CompilerProjectSelection.read>,
  ): WatchInputPublication.Sequence<string> {
    const cwd = path.resolve(options.cwd ?? process.cwd());
    const sourceFile = path.resolve(cwd, options.file);
    const project =
      selection?.project ??
      readProjectConfig({
        cwd,
        file: options.file,
        projectRoot: options.projectRoot,
        tsconfig: options.tsconfig,
      });
    const tsconfig = project.path;
    const compilerArgsCwd = selection?.compilerArgsCwd ?? project.root;
    const checkOnly =
      selection !== undefined &&
      options.out === undefined &&
      CompilerProjectSelection.fileEmit(selection) === "check";
    if (selection !== undefined)
      CompilerProjectSelection.assertCurrent(selection);
    const outDir = createProjectTempDirectory(
      "ttsc-single-file-",
      project.root,
      [cwd, path.dirname(tsconfig)],
    );
    let failed = false;
    let failure: unknown;
    try {
      const result = yield* runBuild.steps({
        ...options,
        cwd,
        compilerArgsCwd,
        emit: true,
        forceEmitProvenance: true,
        isolateOutputsTo: outDir,
        outDir,
        // The private temp directory above is an `outDir` this lane injected, not
        // one the project declared, and tsgo answers an inferred common source
        // directory with TS5011 as soon as any `outDir` is in play. Pinning the
        // root tsgo would infer keeps `ttsc <file.ts>` working on a project that
        // declares no output at all, while the producing invocation reports its
        // actual source/output ownership separately.
        pinInferredRootDir: true,
        reportProgramFiles: checkOnly || options.onProgramFiles !== undefined,
        resolvedProject: project,
        tsconfig,
      });
      // A failed build still loaded its Program, which a watch owner tracks.
      if (result.programFiles !== undefined)
        options.onProgramFiles?.(result.programFiles, result.diagnostics);
      if (result.status !== 0) {
        throw new Error(
          "ttsc single-file emit exited " +
            result.status +
            "\n" +
            (result.stderr || result.stdout),
        );
      }
      if (checkOnly) {
        CompilerProjectSelection.assertCurrent(selection);
        const files = result.programFiles ?? [];
        if (!files.includes(sourceFile)) {
          const identities = createFilesystemPathIdentityContext();
          const source = identities.resolve(sourceFile).key;
          if (!files.some((file) => identities.resolve(file).key === source))
            throw new Error(
              `ttsc single-file check: ${tsconfig} did not report ${sourceFile} in its Program`,
            );
        }
        return "";
      }
      const emitted = new EmitOwnershipIndex({
        emitDir: outDir,
        emittedSources: result.emittedSources,
        emittedSourceProofFailures: result.emittedSourceProofFailures,
        outputs: EmitOwnershipIndex.listOutputs(outDir),
      }).find(sourceFile);
      if (emitted === null) {
        throw new Error(
          `ttsc single-file emit: ${tsconfig} emitted no JavaScript owned by ${sourceFile}; check that the project includes the source and its options permit JavaScript emission`,
        );
      }
      const transformed = fs.readFileSync(emitted, "utf8");
      if (selection !== undefined)
        CompilerProjectSelection.assertCurrent(selection);
      if (options.out) {
        const target = path.isAbsolute(options.out)
          ? options.out
          : path.resolve(cwd, options.out);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, transformed, "utf8");
      }
      return transformed;
    } catch (error) {
      failed = true;
      failure = error;
      throw error;
    } finally {
      try {
        fs.rmSync(outDir, { recursive: true, force: true });
      } catch (cleanupError) {
        if (failed) {
          throw new AggregateError(
            [failure, cleanupError],
            "ttsc: single-file emission and temporary output cleanup failed",
            { cause: failure },
          );
        }
        throw cleanupError;
      }
    }
  }
}
