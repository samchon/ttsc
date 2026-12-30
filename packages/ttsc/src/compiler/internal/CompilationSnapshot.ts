import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { OwnedTempDirectory } from "../../internal/OwnedTempDirectory";
import { createProjectTempDirectory } from "../../internal/createProjectTempDirectory";
import { SidecarEnvironment } from "./sharedHost/SidecarEnvironment";

/**
 * Own one read-once compiler view across sequential native stages. Its private
 * document stores actual compiler text and lookup answers, including absence;
 * each invocation starts empty and removes its storage after its final stage.
 * Disk freshness remains a separate cache-admission decision.
 *
 * @evidence contracts/common.md#principled-implementation A unique invocation ID and versioned private document share first-read answers through the driver's supported VFS, without changing source paths or the selected compiler.
 * @evidence contracts/common.md#clear-and-simple-design One synchronous owner brackets the sequential compiler operation and its transport cleanup.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The driver consumes real captured text; no filesystem methods or compiler internals are replaced.
 * @evidence contracts/common.md#meaningful-documentation Prose states read-once semantics, sequential stage ownership, absence and independent freshness admission.
 * @evidence contracts/portability.md#os-neutral-implementation Native temporary-directory creation and path APIs own transport; environment merging preserves Windows key semantics.
 * @evidence contracts/performance.md#efficient-algorithms Construction writes an empty document; each native stage parses prior captured text/predicates and dirty flushes encode and write the complete reached population. Normal UTF-8 remains plain text, while invalid UTF-8 is encoded losslessly and decoded once per stage.
 * @evidence contracts/performance.md#reuse-equivalent-work Only stages of this invocation share captured answers; unrelated invocations have fresh IDs and documents.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The synchronous owner attempts identity-checked cleanup after success or failure; native captured bytes have no population cap. A failed initial identity read or cleanup can leave storage behind; cleanup failure retains the original thrown error or completed result.
 */
export namespace CompilationSnapshot {
  export const ENV = "TTSC_COMPILATION_SNAPSHOT";

  /** Set to `"0"` when no later stage will read the document. */
  export const PUBLISH_ENV = "TTSC_COMPILATION_SNAPSHOT_PUBLISH";

  /**
   * The environment of an invocation's last native stage. That stage reads the
   * document the earlier stages published but writes none of its own, because
   * no stage reads after it; it still reports the document's identifier
   * (samchon/ttsc#2165). An environment without a document is returned as is.
   *
   * @param environment The stage's environment, with or without a document.
   * @evidence contracts/common.md#principled-implementation Only the caller knows that no stage follows, so the last stage's caller states it.
   * @evidence contracts/common.md#clear-and-simple-design Every last stage takes its environment from this one function.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The answers stay in the stage's memory; only the write that nobody reads is skipped.
   * @evidence contracts/common.md#meaningful-documentation The summary states what the last stage reads, writes and reports.
   * @evidence contracts/portability.md#os-neutral-implementation Names are read and written through the native environment-name rules.
   * @evidence contracts/performance.md#efficient-algorithms One environment copy.
   * @evidence contracts/performance.md#reuse-equivalent-work A one-shot transform or emit no longer encodes and writes every source text it read, up to three times.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The returned environment is the caller's.
   */
  export function lastStage(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    return SidecarEnvironment.read(environment, ENV) === undefined
      ? environment
      : SidecarEnvironment.merge(environment, { [PUBLISH_ENV]: "0" });
  }

  /**
   * Run sequential native stages with a new invocation-owned input document.
   * The supplied environment is copied without a publication switch, which
   * belongs to an outer invocation; same-directory identity guards cleanup, and
   * cleanup failure retains the operation error or completed result.
   *
   * @evidence contracts/common.md#principled-implementation A unique invocation ID and versioned private document share first-read answers through the driver's supported VFS, without changing source paths or the selected compiler.
   * @evidence contracts/common.md#clear-and-simple-design One synchronous owner brackets the sequential compiler operation and its transport cleanup.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The driver consumes real captured text; no filesystem methods or compiler internals are replaced.
   * @evidence contracts/common.md#meaningful-documentation Prose states read-once semantics, sequential stage ownership, absence and independent freshness admission.
   * @evidence contracts/portability.md#os-neutral-implementation Native temporary-directory creation and path APIs own transport; environment merging preserves Windows key semantics.
   * @evidence contracts/performance.md#efficient-algorithms Construction writes an empty document; each native stage parses prior captured text/predicates and dirty flushes encode and write the complete reached population. Normal UTF-8 remains plain text, while invalid UTF-8 is encoded losslessly and decoded once per stage.
   * @evidence contracts/performance.md#reuse-equivalent-work Only stages of this invocation share captured answers; unrelated invocations have fresh IDs and documents.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The synchronous owner attempts identity-checked cleanup after success or failure; native captured bytes have no population cap. A failed initial identity read or cleanup can leave storage behind; cleanup failure retains the original thrown error or completed result.
   */
  export function run<T>(
    environment: NodeJS.ProcessEnv | undefined,
    projectRoot: string,
    additionalProjectRoots: readonly string[],
    operation: (environment: NodeJS.ProcessEnv) => T,
  ): T {
    const directory = createProjectTempDirectory(
      "ttsc-input-snapshot-",
      projectRoot,
      additionalProjectRoots,
    );
    const ownership = fs.lstatSync(directory, { bigint: true });
    let completed: T | undefined;
    let failed = false;
    let failure: unknown;
    try {
      const file = path.join(directory, "inputs.json");
      fs.writeFileSync(
        file,
        JSON.stringify({
          version: 1,
          id: crypto.randomUUID(),
          reads: {},
          files: {},
          directories: {},
          entries: {},
          realpaths: {},
          stats: {},
        }),
      );
      const env = SidecarEnvironment.merge(environment, { [ENV]: file });
      // Only this invocation's own last stage may switch publication off.
      SidecarEnvironment.write(env, PUBLISH_ENV, undefined);
      completed = operation(env);
      return completed;
    } catch (error) {
      failed = true;
      failure = error;
      throw error;
    } finally {
      OwnedTempDirectory.forget(directory);
      try {
        const current = fs.lstatSync(directory, { bigint: true });
        if (
          !current.isDirectory() ||
          current.isSymbolicLink() ||
          current.dev !== ownership.dev ||
          current.ino !== ownership.ino
        )
          throw new Error("Compilation snapshot directory ownership changed");
        fs.rmSync(directory, { recursive: true });
      } catch (error) {
        if (failed)
          throw new AggregateError(
            [failure, error],
            "Compilation snapshot and cleanup failed",
            { cause: failure },
          );
        throw new AggregateError(
          [completed, error],
          "Compilation completed but snapshot cleanup failed",
          { cause: completed },
        );
      }
    }
  }
}
