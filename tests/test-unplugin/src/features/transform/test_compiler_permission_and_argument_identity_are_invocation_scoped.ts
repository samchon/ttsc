import assert from "node:assert/strict";
import path from "node:path";

import { resolveOptions } from "../../../../../packages/unplugin/src/core/options/resolveOptions";
import { rollupDeliveryOptions } from "../../../../../packages/unplugin/src/core/rollup/rollupDeliveryOptions";
import { createTransformCacheKey } from "../../../../../packages/unplugin/src/core/transform/cache/createTransformCacheKey";
import { sharedCompileIdentity } from "../../../../../packages/unplugin/src/core/transform/session/sharedCompileIdentity";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies compiler permission and argument transport distinguish reusable
 * output.
 *
 * A matching project cannot authorize output compiled under another permission
 * or argument base directory.
 *
 * 1. Normalize enabled, disabled and omitted permission options.
 * 2. Compare resident, shared and Rollup identities for authored transports.
 * 3. Require equal snapshots to share and differing argv/cwd to separate.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls actual option normalization and all three cache identity owners; permission values survive and different effective argument snapshots cannot share an identity.
 * @evidence contracts/testing.md#independent-expectations Literal true, false and undefined specify permission states; distinct ordered arguments and working directories describe different compiler invocations independently of the hash implementation.
 * @evidence contracts/testing.md#distinguishing-cases Omission contrasts explicit enable and disable; absent, empty, reordered and populated argv plus differing cwd separate transport dimensions while cloned equivalent snapshots retain equality.
 * @evidence contracts/testing.md#execution-ownership This discoverable source unit uses in-memory environment records and a tracked temporary project; it launches no compiler or bundler and never mutates the process environment.
 */
export function test_compiler_permission_and_argument_identity_are_invocation_scoped(): void {
  assert.equal(resolveOptions({ runExternalCode: true }).runExternalCode, true);
  assert.equal(
    resolveOptions({ runExternalCode: false }).runExternalCode,
    false,
  );
  assert.equal(resolveOptions().runExternalCode, undefined);
  const root = TestProject.createProject({ "tsconfig.json": '{"files":[]}' });
  const options = resolveOptions({ project: path.join(root, "tsconfig.json") });
  const compile = {
    aliasPaths: {},
    compilerOptions: {},
    projectRoot: root,
    tsconfig: options.project!,
  };
  const identities = (compilerEnvironment: NodeJS.ProcessEnv) => [
    createTransformCacheKey({ ...compile, compilerEnvironment }),
    sharedCompileIdentity({ ...compile, compilerEnvironment }),
    rollupDeliveryOptions(options, {}, compilerEnvironment),
  ];
  const rows = [
    {},
    { TTSC_TSGO_ARGS: "[]" },
    { TTSC_TSGO_ARGS: '["--runExternalCode"]' },
    { TTSC_TSGO_ARGS: '["--runExternalCode","false"]' },
    { TTSC_TSGO_ARGS: '["--strict","--runExternalCode"]' },
    { TTSC_TSGO_ARGS: '["--runExternalCode","--strict"]' },
    { TTSC_TSGO_ARGS: '["@args.rsp"]', TTSC_TSGO_ARGS_CWD: root },
    { TTSC_TSGO_ARGS: '["@args.rsp"]', TTSC_TSGO_ARGS_CWD: path.dirname(root) },
  ];
  const keys = rows.map(identities);
  for (let index = 0; index < rows.length; index++) {
    assert.deepEqual(identities({ ...rows[index] }), keys[index]);
  }
  for (let owner = 0; owner < 3; owner++)
    assert.equal(new Set(keys.map((key) => key[owner])).size, rows.length);
  assert.notEqual(
    rollupDeliveryOptions(
      resolveOptions({ ...options, runExternalCode: true }),
      {},
    ),
    rollupDeliveryOptions(
      resolveOptions({ ...options, runExternalCode: false }),
      {},
    ),
  );
}
