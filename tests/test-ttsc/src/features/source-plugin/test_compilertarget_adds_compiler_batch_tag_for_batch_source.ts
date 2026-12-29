import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { CompilerTarget } from "../../../../../packages/ttsc/src/plugin/internal/source/CompilerTarget";
import { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentWitness";
import { SourcePluginAdmission } from "../../../../../packages/ttsc/src/plugin/internal/source/SourcePluginAdmission";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredGoTool } from "../../internal/AuthoredGoTool";

/**
 * Verifies that a compiler batch hook adds only its own build tag.
 *
 * 1. Distinguish absent sources, files and directories at internal/batch.
 * 2. Merge the batch tag into caller and stored flags without mutation.
 * 3. Preserve lookalike tags and leave malformed syntax to Go.
 * 4. Declare a source whose path holds a NUL, and off Windows one that is a link
 *    to itself. The environment stays and is not proven.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls production CompilerTarget.buildEnv over temporary compiler source directories and a temporary GOENV file, asserting exact GOFLAGS values, input immutability and caller tag preservation.
 * @evidence contracts/testing.md#independent-expectations Expected GOFLAGS values, tag names (ttsc_compiler_batch and ttsc_typescript_7_1) and line results come directly from the compiler batch contract and Go's -tags=a,b flag syntax rather than the implementation under test.
 * @evidence contracts/testing.md#distinguishing-cases Undeclared source, declared source without internal/batch, declared source with a file instead of a directory at internal/batch, and declared source with an internal/batch directory across caller tags, stored GOFLAGS, already-present tags, an empty variable over stored flags, legacy lists whose tags hold a comma, a space, an apostrophe or both quotes, lookalike tags, an unclosed quote around and inside the flag, and a source that is absent against one that cannot be looked at.
 * @evidence contracts/testing.md#execution-ownership A unit that starts no process: `AuthoredGoTool` reports the stored GOFLAGS of the temporary GOENV file.
 */
export function test_compilertarget_adds_compiler_batch_tag_for_batch_source(): void {
  const variable = SourcePluginAdmission.COMPILER_SOURCE_ENV;
  assert.equal(CompilerTarget.COMPILER_BATCH_TAG, "ttsc_compiler_batch");

  const root = TestProject.tmpdir("ttsc-compiler-batch-tag-");
  const withBatch = path.join(root, "with-batch");
  const withoutBatch = path.join(root, "without-batch");
  const withFile = path.join(root, "with-file");
  fs.mkdirSync(path.join(withBatch, "internal", "batch"), { recursive: true });
  fs.mkdirSync(withoutBatch, { recursive: true });
  fs.mkdirSync(path.join(withFile, "internal"), { recursive: true });
  fs.writeFileSync(path.join(withFile, "internal", "batch"), "not a dir\n");

  const stored = path.join(root, "go-env");
  const go = new AuthoredGoTool(path.join(root, "sdk"));
  const base: NodeJS.ProcessEnv = {
    GOENV: stored,
    TTSC_GO_BINARY: go.binary,
  };
  const buildEnv = (env: NodeJS.ProcessEnv, line: CompilerTarget.Line) =>
    go.run(() => CompilerTarget.buildEnv(env, line, root));

  // No declared source, declared source without internal/batch, and a non-directory file leave GOFLAGS as before.
  for (const env of [
    base,
    { ...base, [variable]: withoutBatch },
    { ...base, [variable]: withFile },
  ]) {
    assert.equal(buildEnv(env, "7.1"), env);
  }

  // Declared source with internal/batch adds ttsc_compiler_batch on 7.1.
  const declaredBase: NodeJS.ProcessEnv = { ...base, [variable]: withBatch };
  for (const [line, storedFlags, flags, expected] of [
    ["7.1", undefined, undefined, "-tags=ttsc_compiler_batch"],
    [
      "7.1",
      undefined,
      "-mod=mod  -trimpath",
      "-mod=mod -trimpath -tags=ttsc_compiler_batch",
    ],
    [
      "7.1",
      undefined,
      "-tags=netgo,osusergo -v",
      "-tags=netgo,osusergo,ttsc_compiler_batch -v",
    ],
    [
      "7.1",
      undefined,
      "--tags=ttsc_compiler_batch",
      "--tags=ttsc_compiler_batch",
    ],
    [
      "7.1",
      "-mod=mod -tags=netgo",
      undefined,
      "-mod=mod -tags=netgo,ttsc_compiler_batch",
    ],
    [
      "7.1",
      undefined,
      "'-ldflags=-s  -w' \"--tags=old\" '-tags=netgo osusergo'",
      "'-ldflags=-s  -w' \"--tags=old\" -tags=netgo,osusergo,ttsc_compiler_batch",
    ],
    [
      "7.1",
      "'-tags=netgo osusergo'",
      undefined,
      "-tags=netgo,osusergo,ttsc_compiler_batch",
    ],
    ["7.1", undefined, "-tags='netgo'", "-tags=netgo,ttsc_compiler_batch"],
    // Go reads an empty variable as an unset one.
    [
      "7.1",
      "-mod=mod -tags=netgo",
      "",
      "-mod=mod -tags=netgo,ttsc_compiler_batch",
    ],
    // A legacy list keeps a comma, a space or an apostrophe within its tag.
    ["7.1", undefined, "'-tags=a,b c'", "'-tags= a,b c ttsc_compiler_batch'"],
    [
      "7.1",
      undefined,
      "\"-tags='a b'\"",
      "'-tags= \"a b\" ttsc_compiler_batch'",
    ],
    [
      "7.1",
      undefined,
      '"-tags=it\'s c"',
      '"-tags= it\'s c ttsc_compiler_batch"',
    ],
    // No Go field holds both quotes, and no constraint can name such a tag.
    ["7.1", undefined, "-tags=it's\"c", "-tags=ttsc_compiler_batch"],
  ] as const) {
    if (storedFlags === undefined) fs.rmSync(stored, { force: true });
    else fs.writeFileSync(stored, `GOFLAGS=${storedFlags}\n`);
    const input: NodeJS.ProcessEnv =
      flags === undefined
        ? { ...declaredBase }
        : { ...declaredBase, GOFLAGS: flags };
    const built = buildEnv(input, line);
    assert.equal(
      built.GOFLAGS,
      expected,
      `buildEnv(${line}, stored=${String(storedFlags)}, flags=${String(flags)})`,
    );
    assert.equal(input.GOFLAGS, flags, "buildEnv leaves its input unchanged");
  }
  fs.rmSync(stored, { force: true });

  for (const [flags, expected] of [
    ["-tags=ttsc_compiler_batch", "-tags=ttsc_compiler_batch"],
    [
      "-tags=ttsc_typescript_7_1,ttsc_compiler_batch",
      "-tags=ttsc_typescript_7_1,ttsc_compiler_batch",
    ],
    [
      "--tags=ttsc_compiler_batchx -trimpath",
      "--tags=ttsc_compiler_batchx,ttsc_compiler_batch -trimpath",
    ],
    [
      "-tags=old '-tags=ttsc_compiler_batch'",
      "-tags=old -tags=ttsc_compiler_batch",
    ],
  ] as const)
    assert.equal(
      buildEnv({ ...declaredBase, GOFLAGS: flags }, "7.1").GOFLAGS,
      expected,
    );

  for (const GOFLAGS of ["'-tags=unclosed", "-tags='unclosed"]) {
    const malformed = { ...declaredBase, GOFLAGS };
    assert.equal(buildEnv(malformed, "7.1"), malformed);
  }

  // A source that cannot be looked at adds nothing, and proves nothing. Windows
  // answers a loop of links as an absent folder, but no system takes a NUL.
  const unread = [path.join(root, "a\0b")];
  if (process.platform !== "win32") {
    const cycle = path.join(root, "cycle");
    fs.symlinkSync(cycle, cycle, "dir");
    unread.push(cycle);
  }
  for (const [source, holds] of [
    [withoutBatch, true] as const,
    ...unread.map((source) => [source, false] as const),
  ]) {
    const env = { ...base, [variable]: source };
    const witness: PluginBuildEnvironmentWitness.Record = new Map();
    assert.equal(
      go.run(() =>
        CompilerTarget.buildEnv(
          env,
          "7.1",
          root,
          undefined,
          undefined,
          witness,
        ),
      ),
      env,
    );
    assert.equal(witness.has(path.join(source, "internal", "batch")), true);
    assert.equal(PluginBuildEnvironmentWitness.holds(witness), holds, source);
  }
}
