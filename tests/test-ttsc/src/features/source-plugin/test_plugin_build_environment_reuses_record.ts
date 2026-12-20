import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { PluginDescriptorEvaluationCache } from "../../../../../packages/ttsc/src/plugin/internal/load/PluginDescriptorEvaluationCache";
import { GoToolResolution } from "../../../../../packages/ttsc/src/plugin/internal/source/GoToolResolution";
import { GoWorkspaceEnvironment } from "../../../../../packages/ttsc/src/plugin/internal/source/GoWorkspaceEnvironment";
import { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentWitness";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { readPluginBuildEnvironment } from "../../../../../packages/ttsc/src/plugin/internal/source/readPluginBuildEnvironment";
import { resolveGoCompiler } from "../../../../../packages/ttsc/src/plugin/internal/source/resolveGoCompiler";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a warm build-environment load reuses its recorded answer when only
 * per-launch non-build variables move, while toolchain changes move it.
 *
 * A caller may opt in to ignoring jobserver, direnv, cowshed and shell state
 * for Go tool queries. The default keeps them as inputs because wrappers can
 * read them. JavaScript descriptors keep them under either setting.
 *
 * 1. Read the build environment into a fresh cache with initial values.
 * 2. Reload with moved launch variables and verify record reuse under opt-in, and
 *    with a per-compile temporary directory in either mode.
 * 3. Move GOFLAGS and a custom variable and verify distinct Go records.
 * 4. Verify default Go records and descriptor keys vary with launch state.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls readPluginBuildEnvironment with fresh stores and inspects the returned digests, persisted answer files and record inode. The descriptor locator verifies the independent descriptor keys.
 * @evidence contracts/testing.md#independent-expectations Reusing a record leaves the persisted plugin-build-environment answer file set and inode unchanged with identical digest; distinct GOFLAGS values must change both the digest and the answer file set, and a non-excluded variable must produce a new answer file under the non-allowlist contract.
 * @evidence contracts/testing.md#distinguishing-cases With no device reference the executable bytes are rechecked, so identical freshly hashed bytes keep the binary key and changed bytes invalidate it. Covers moving launch variables in default and opted-in Go queries, a per-compile TEMP, TMP, TMPDIR and GOTMPDIR that every Go tool receives from ttsc instead, effective GOFLAGS changes, arbitrary environment values and descriptor keys with the Go opt-in selected.
 * @evidence contracts/testing.md#execution-ownership Unit test under tests/test-ttsc calling maintained source-plugin environment readers directly against temporary directories owned by TestProject, without mutating process.env or building a native plugin binary.
 */
export function test_plugin_build_environment_reuses_record(): void {
  const root = TestProject.tmpdir("ttsc-build-env-reuse-");
  const projectDir = path.join(root, "project");
  const cacheDir = path.join(root, "cache");
  fs.mkdirSync(projectDir, { recursive: true });

  const baseEnv: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_OPTIONS: undefined,
    TTSC_CACHE_IGNORE_GO_LAUNCH_ENV: "1",
    GOFLAGS: "-tags=ttsc_build_env_probe_a",
    MAKEFLAGS: "-j4 --jobserver-auth=fifo:/tmp/GMfifo1001",
    CARGO_MAKEFLAGS: "--jobserver-auth=fifo:/tmp/GMfifo1001",
    COWSHED_INSTALL_OBSERVED: "1001",
    DIRENV_DIFF: "diff-launch-1",
    DIRENV_WATCHES: "watches-launch-1",
    OLDPWD: "/tmp/oldpwd-launch-1",
    SHLVL: "2",
  };
  const goBinary = GoToolResolution.resolveGoToolForBuild(
    resolveGoCompiler(baseEnv).binary,
    baseEnv,
    projectDir,
  );

  const read = (env: NodeJS.ProcessEnv): string => {
    const store = PluginContentIdentities.open({
      projectRoot: projectDir,
      cacheDir,
      env,
    });
    assert.notEqual(store, undefined, "content identity store must open");
    return readPluginBuildEnvironment(
      goBinary,
      projectDir,
      env,
      new Map(),
      store,
    );
  };

  // A fresh content hash still keys the binary when no device clock can
  // authorize replay of the environment reading (#2197).
  const cc = path.join(root, "compiler");
  const noClock = PluginContentIdentities.open({
    projectRoot: projectDir,
    cacheDir: path.join(root, "no-clock"),
    env: baseEnv,
  });
  assert.ok(noClock);
  const binaryKey = () => {
    const reading = GoWorkspaceEnvironment.observe({
      directory: projectDir,
      env: {
        ...baseEnv,
        GOTOOLCHAIN: "local",
        CC: '"' + cc + '"',
        CGO_ENABLED: "1",
      },
      goBinary,
      identities: { ...noClock, references: new Map() },
    });
    assert.equal(PluginBuildEnvironmentWitness.reusable(reading.witness), true);
    return GoWorkspaceEnvironment.binaryKey(
      "origin",
      undefined,
      reading.value,
      reading.qualified,
    );
  };
  fs.writeFileSync(cc, "a");
  const firstKey = binaryKey();
  assert.equal(binaryKey(), firstKey);
  fs.writeFileSync(cc, "b");
  assert.notEqual(binaryKey(), firstKey);

  const firstDigest = read(baseEnv);
  const afterFirst = buildEnvironmentAnswerFiles(cacheDir);
  assert.equal(
    afterFirst.length,
    1,
    "first load records one plugin-build-environment answer",
  );
  const firstRecord = path.join(cacheDir, "answers", afterFirst[0]!);
  const firstInode = fs.statSync(firstRecord).ino;

  const secondEnv: NodeJS.ProcessEnv = {
    ...baseEnv,
    MAKEFLAGS: "-j4 --jobserver-auth=fifo:/tmp/GMfifo2002",
    CARGO_MAKEFLAGS: "--jobserver-auth=fifo:/tmp/GMfifo2002",
    COWSHED_INSTALL_OBSERVED: "2002",
    DIRENV_DIFF: "diff-launch-2",
    DIRENV_WATCHES: "watches-launch-2",
    OLDPWD: "/tmp/oldpwd-launch-2",
    SHLVL: "3",
  };
  const secondDigest = read(secondEnv);
  assert.equal(
    secondDigest,
    firstDigest,
    "per-launch non-build variables must not change the environment digest",
  );
  assert.deepEqual(
    buildEnvironmentAnswerFiles(cacheDir),
    afterFirst,
    "second load with only per-launch variables changed must reuse the existing record file",
  );
  assert.equal(
    fs.statSync(firstRecord).ino,
    firstInode,
    "second load must replay the existing record without rewriting it",
  );

  // A host that gives each compile its own temporary directory, as
  // @ttsc/unplugin does, moves these on every generation. Every Go tool
  // receives ttsc's own scratch for them instead, so they cannot move a
  // record.
  const scratch = (directory: string): NodeJS.ProcessEnv => ({
    GOTMPDIR: directory,
    TEMP: directory,
    TMP: directory,
    TMPDIR: directory,
  });
  assert.equal(
    read({ ...secondEnv, ...scratch(path.join(root, "generation-1")) }),
    firstDigest,
    "a per-compile temporary directory must not change the environment digest",
  );
  assert.deepEqual(
    buildEnvironmentAnswerFiles(cacheDir),
    afterFirst,
    "a per-compile temporary directory must reuse the existing record file",
  );

  const changedGoFlagsEnv: NodeJS.ProcessEnv = {
    ...secondEnv,
    GOFLAGS: "-tags=ttsc_build_env_probe_b",
  };
  const changedGoFlagsDigest = read(changedGoFlagsEnv);
  assert.notEqual(
    changedGoFlagsDigest,
    firstDigest,
    "changing GOFLAGS must move the build environment digest",
  );
  const afterGoFlags = buildEnvironmentAnswerFiles(cacheDir);
  assert.equal(
    afterGoFlags.length,
    2,
    "changing GOFLAGS must record a distinct plugin-build-environment answer",
  );

  const customWrapperEnv: NodeJS.ProcessEnv = {
    ...secondEnv,
    TTSC_TEST_CUSTOM_WRAPPER_VAR: "variant-b",
  };
  read(customWrapperEnv);
  assert.equal(
    buildEnvironmentAnswerFiles(cacheDir).length,
    3,
    "an arbitrary non-excluded variable must still move the record key",
  );

  read({ ...baseEnv, TTSC_CACHE_IGNORE_GO_LAUNCH_ENV: undefined });
  read({ ...secondEnv, TTSC_CACHE_IGNORE_GO_LAUNCH_ENV: undefined });
  assert.equal(
    buildEnvironmentAnswerFiles(cacheDir).length,
    5,
    "by default each effective Go environment needs its own record",
  );
  read({
    ...secondEnv,
    TTSC_CACHE_IGNORE_GO_LAUNCH_ENV: undefined,
    ...scratch(path.join(root, "generation-2")),
  });
  assert.equal(
    buildEnvironmentAnswerFiles(cacheDir).length,
    5,
    "without the opt-in, a per-compile temporary directory still reuses its record",
  );

  const descriptorAuthority = {
    cacheDir,
    context: {},
    cwd: projectDir,
    projectRoot: projectDir,
    request: path.join(projectDir, "plugin.cjs"),
    runtime: process.execPath,
    version: "go-launch-env-unit",
  };
  const firstDescriptor = PluginDescriptorEvaluationCache.locate({
    ...descriptorAuthority,
    env: baseEnv,
  });
  const secondDescriptor = PluginDescriptorEvaluationCache.locate({
    ...descriptorAuthority,
    env: secondEnv,
  });
  assert.notEqual(firstDescriptor, null);
  assert.notEqual(secondDescriptor, null);
  assert.notEqual(firstDescriptor, secondDescriptor);
}

/**
 * Return sorted answer filenames whose persisted family is
 * plugin-build-environment.
 */
function buildEnvironmentAnswerFiles(cacheDir: string): string[] {
  const answersDir = path.join(cacheDir, "answers");
  if (!fs.existsSync(answersDir)) return [];
  return fs
    .readdirSync(answersDir)
    .filter((name) => {
      if (!name.endsWith(".json")) return false;
      try {
        const parsed = JSON.parse(
          fs.readFileSync(path.join(answersDir, name), "utf8"),
        ) as { kind?: unknown };
        return parsed.kind === "plugin-build-environment";
      } catch {
        return false;
      }
    })
    .sort();
}
