import assert from "node:assert/strict";
import path from "node:path";

import { WatchIncrementalArgs } from "../../../../../packages/ttsc/src/compiler/internal/build/WatchIncrementalArgs";

/**
 * Verifies private watch incremental argument selection and emitted build-info
 * filtering across check and emit watch modes.
 *
 * Emitting and analysis watches share one upstream incremental policy so
 * unchanged files are not re-checked or re-emitted on every save while user
 * compiler options and private output isolation retain full precedence.
 *
 * 1. Check that clean options select `--incremental true --tsBuildInfoFile` for
 *    both check and emit watches, while unreadable or missing inputs decline.
 * 2. Check that user `incremental`, `composite`, `tsBuildInfoFile`, private output
 *    isolation and (for emit only) `listEmittedFiles` suppress injection.
 * 3. Check that `filterEmittedFiles` removes only the exact resolved private
 *    build-info file while preserving emitted JS and user build-info files.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls WatchIncrementalArgs.select and WatchIncrementalArgs.filterEmittedFiles directly over authored option maps and emitted file lists, asserting exact argv tuples and filtered outputs.
 * @evidence contracts/testing.md#independent-expectations Expected argv tuples and retained output paths are authored literals derived from the compiler option contract independently of the implementation.
 * @evidence contracts/testing.md#distinguishing-cases Contrasts clean defaults, absent state path, null effective reader, explicit incremental/composite/tsBuildInfoFile, isolateOutputsTo/privateOutputDestinations, emit versus check listEmittedFiles, and private versus user build-info paths.
 * @evidence contracts/testing.md#execution-ownership The test-ttsc unit runner executes this named export directly with no subprocess or filesystem mutation.
 */
export function test_watch_incremental_args_select_private_state_and_filter_emits(): void {
  const buildInfo = path.resolve("tmp-state", "emit.tsbuildinfo");
  const reader =
    (values: Record<string, unknown>) =>
    (name: string): unknown =>
      values[name];

  assert.deepEqual(
    WatchIncrementalArgs.select({}, reader({}), buildInfo, false),
    ["--incremental", "true", "--tsBuildInfoFile", buildInfo],
  );
  assert.deepEqual(
    WatchIncrementalArgs.select({}, reader({}), buildInfo, true),
    ["--incremental", "true", "--tsBuildInfoFile", buildInfo],
  );
  assert.deepEqual(
    WatchIncrementalArgs.select(
      {},
      reader({ composite: false }),
      buildInfo,
      true,
    ),
    ["--incremental", "true", "--tsBuildInfoFile", buildInfo],
  );

  // Missing path or unreadable effective options decline injection.
  assert.deepEqual(
    WatchIncrementalArgs.select({}, reader({}), undefined, true),
    [],
  );
  assert.deepEqual(WatchIncrementalArgs.select({}, null, buildInfo, true), []);

  // User incremental options keep precedence.
  assert.deepEqual(
    WatchIncrementalArgs.select(
      {},
      reader({ incremental: false }),
      buildInfo,
      true,
    ),
    [],
  );
  assert.deepEqual(
    WatchIncrementalArgs.select(
      {},
      reader({ incremental: true }),
      buildInfo,
      false,
    ),
    [],
  );
  assert.deepEqual(
    WatchIncrementalArgs.select(
      {},
      reader({ composite: true }),
      buildInfo,
      true,
    ),
    [],
  );
  assert.deepEqual(
    WatchIncrementalArgs.select(
      {},
      reader({ tsBuildInfoFile: "custom.tsbuildinfo" }),
      buildInfo,
      false,
    ),
    [],
  );

  // Private output isolation owns its own build-info placement.
  assert.deepEqual(
    WatchIncrementalArgs.select(
      { isolateOutputsTo: path.resolve("private-out") },
      reader({}),
      buildInfo,
      true,
    ),
    [],
  );
  assert.deepEqual(
    WatchIncrementalArgs.select(
      {
        privateOutputDestinations: {
          declarationDir: null,
          outDir: path.resolve("private-out"),
          outFile: null,
        },
      },
      reader({}),
      buildInfo,
      false,
    ),
    [],
  );

  // Explicit listEmittedFiles suppresses incremental injection for emit only.
  assert.deepEqual(
    WatchIncrementalArgs.select(
      {},
      reader({ listEmittedFiles: true }),
      buildInfo,
      true,
    ),
    [],
  );
  assert.deepEqual(
    WatchIncrementalArgs.select(
      {},
      reader({ listEmittedFiles: true }),
      buildInfo,
      false,
    ),
    ["--incremental", "true", "--tsBuildInfoFile", buildInfo],
  );

  // Filtering strips only the exact injected private build-info file.
  const emittedJs = path.resolve("dist", "index.js");
  const userInfo = path.resolve("dist", "tsconfig.tsbuildinfo");
  const unnormalizedPrivate = path.join(
    path.dirname(buildInfo),
    ".",
    path.basename(buildInfo),
  );
  assert.deepEqual(
    WatchIncrementalArgs.filterEmittedFiles(
      [emittedJs, userInfo, unnormalizedPrivate],
      buildInfo,
    ),
    [emittedJs, userInfo],
  );
  const original = [emittedJs];
  assert.equal(
    WatchIncrementalArgs.filterEmittedFiles(original, undefined),
    original,
  );
}
