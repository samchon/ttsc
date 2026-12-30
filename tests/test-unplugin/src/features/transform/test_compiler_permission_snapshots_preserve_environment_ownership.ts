import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";

import { resolveCompilerEnvironment } from "../../../../../packages/unplugin/src/core/transform/tsconfig/resolveCompilerEnvironment";

/**
 * Verifies permission overrides preserve argument order and environment
 * ownership.
 *
 * A disabled invocation must override inherited permission without changing a
 * concurrent invocation or the parent environment.
 *
 * 1. Derive enabled, disabled and omitted snapshots from one inherited record.
 * 2. Mutate the caller after capture and compare the detached snapshots.
 * 3. Reject malformed argv and invalid permission, then check native name rules.
 *
 * @evidence contracts/testing.md#behavioral-verification Actual resolveCompilerEnvironment appends ordered true/false assignments, owns absent channels, detaches caller state and rejects malformed transports without changing the supplied or process environment.
 * @evidence contracts/testing.md#independent-expectations Literal JSON argument arrays and exact cwd/path values define the upstream transport; own undefined properties prevent late inheritance independently of the native spawn implementation.
 * @evidence contracts/testing.md#distinguishing-cases Omitted, true and false permissions cover default and overrides; malformed JSON, nonarrays, mixed members, empty payloads, invalid permission and native environment-name case distinguish boundary handling.
 * @evidence contracts/testing.md#execution-ownership This source unit calls the environment owner directly on detached records without replacing process.env, spawning processes or loading a compiler.
 */
export function test_compiler_permission_snapshots_preserve_environment_ownership(): void {
  const parent = { ...process.env };
  const inherited = {
    TTSC_TSGO_ARGS: '["--strict","--runExternalCode"]',
    TTSC_TSGO_ARGS_CWD: "original/base",
    OTHER: "kept",
  };
  const before = { ...inherited };
  const enabled = resolveCompilerEnvironment(true, inherited);
  const disabled = resolveCompilerEnvironment(false, inherited);
  const omitted = resolveCompilerEnvironment(undefined, inherited);
  assert.equal(
    enabled.TTSC_TSGO_ARGS,
    '["--strict","--runExternalCode","--runExternalCode","true"]',
  );
  assert.equal(
    disabled.TTSC_TSGO_ARGS,
    '["--strict","--runExternalCode","--runExternalCode","false"]',
  );
  assert.deepEqual(omitted, inherited);
  assert.deepEqual(inherited, before);
  inherited.TTSC_TSGO_ARGS = "[]";
  inherited.TTSC_TSGO_ARGS_CWD = "changed";
  assert.equal(disabled.TTSC_TSGO_ARGS_CWD, "original/base");
  assert.equal(disabled.OTHER, "kept");
  const absent = resolveCompilerEnvironment(undefined, {});
  assert.equal(Object.hasOwn(absent, "TTSC_TSGO_ARGS"), true);
  assert.equal(Object.hasOwn(absent, "TTSC_TSGO_ARGS_CWD"), true);
  assert.equal(absent.TTSC_TSGO_ARGS, undefined);
  assert.equal(
    resolveCompilerEnvironment(true, { TTSC_TSGO_ARGS: "" }).TTSC_TSGO_ARGS,
    '["--runExternalCode","true"]',
  );
  assert.equal(
    resolveCompilerEnvironment(true, { TTSC_TSGO_ARGS: "\u0085 [] \n" })
      .TTSC_TSGO_ARGS,
    '["--runExternalCode","true"]',
  );
  assert.equal(
    resolveCompilerEnvironment(false, { TTSC_TSGO_ARGS: "\u0085" })
      .TTSC_TSGO_ARGS,
    '["--runExternalCode","false"]',
  );
  for (const raw of [
    "{",
    "null",
    "true",
    "{}",
    "[1]",
    '["--strict",null]',
    "\uFEFF[]",
  ])
    assert.throws(() =>
      resolveCompilerEnvironment(false, { TTSC_TSGO_ARGS: raw }),
    );
  assert.throws(
    () => resolveCompilerEnvironment("false" as unknown as boolean, {}),
    /must be a boolean/,
  );
  const names = resolveCompilerEnvironment(false, {
    ttsc_tsgo_args: '["--strict"]',
    ttsc_tsgo_args_cwd: "native/base",
  });
  assert.equal(
    names.TTSC_TSGO_ARGS,
    process.platform === "win32"
      ? '["--strict","--runExternalCode","false"]'
      : '["--runExternalCode","false"]',
  );
  assert.equal(
    names.TTSC_TSGO_ARGS_CWD,
    process.platform === "win32" ? "native/base" : undefined,
  );
  const conflicting = resolveCompilerEnvironment(undefined, {
    TTSC_TSGO_ARGS: '["--strict"]',
    ttsc_tsgo_args: '["--noCheck"]',
  });
  assert.equal(conflicting.TTSC_TSGO_ARGS, '["--strict"]');
  assert.equal(
    isDeepStrictEqual({ ...process.env }, parent),
    true,
    "parent environment stays unchanged",
  );
}
