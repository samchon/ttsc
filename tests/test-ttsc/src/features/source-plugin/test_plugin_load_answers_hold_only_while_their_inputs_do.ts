import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { SidecarEnvironment } from "../../../../../packages/ttsc/src/compiler/internal/sharedHost/SidecarEnvironment";
import { PluginDescriptorEvaluationCache } from "../../../../../packages/ttsc/src/plugin/internal/load/PluginDescriptorEvaluationCache";
import { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentWitness";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { SourceBuildCacheLayout } from "../../../../../packages/ttsc/src/plugin/internal/source/SourceBuildCacheLayout";
import { readPluginBuildEnvironment } from "../../../../../packages/ttsc/src/plugin/internal/source/readPluginBuildEnvironment";
import { TestProject } from "../../../../utils/src/TestProject";
import { nextFilesystemTick } from "../../../../utils/src/internal/nextFilesystemTick";

/**
 * Verifies the answers a plugin load keeps for later processes are served only
 * while what they depend on holds, and that a ttsx run's own per-run channels
 * do not move them.
 *
 * Every ttsx launch is a new process, and a plugin load used to read its Go
 * build environment (`go env`, `go version`, GOROOT) and evaluate its
 * descriptor again on each one, seconds per load after every input was proven
 * unchanged (samchon/ttsc#1852).
 *
 * 1. Reuse an environment, damage its digest, then edit the compiler.
 * 2. Locate a descriptor evaluation under environments that differ only in a ttsx
 *    per-run channel, a reporting switch, or an ordinary variable.
 *
 * @evidence contracts/testing.md#behavioral-verification The reader checks the saved compiler witness through a supplied observation map on a hit. Changing one digest digit must force a fresh answer and repair the record before the next hit.
 * @evidence contracts/testing.md#independent-expectations The fixture C compiler is a file the environment digest hashes and the witness stats; per-run channels name directories no evaluation reads, while any other variable reaches the evaluator.
 * @evidence contracts/testing.md#distinguishing-cases An intact hit, damage with unchanged witnesses and a real compiler edit have distinct outcomes. Per-run channels and reporting switches contrast with an ordinary variable.
 * @evidence contracts/testing.md#execution-ownership The unit owns a temporary project and cache; it starts no process, since the build environment is read without a Go tool and the descriptor locator runs no evaluation.
 */
export function test_plugin_load_answers_hold_only_while_their_inputs_do(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-plugin-load-answers-"),
  );
  const cacheDir = path.join(root, "cache");
  const answers = path.join(
    cacheDir,
    SourceBuildCacheLayout.ANSWER_CACHE_DIRNAME,
  );

  // 1. The build environment.
  const compiler = path.join(root, "cc.cmd");
  fs.writeFileSync(compiler, "compiler-a\n");
  const env = { CC: `"${compiler}"`, CGO_ENABLED: "1" };
  const store = () =>
    PluginContentIdentities.open({ projectRoot: root, cacheDir, env });
  const read = (observed?: Map<string, string>): string => {
    const witness: PluginBuildEnvironmentWitness.Record = new Map();
    const digest = readPluginBuildEnvironment(
      undefined,
      root,
      env,
      witness,
      store(),
      observed,
    );
    assert.ok(witness.has(compiler), "the caller receives the witness");
    return digest;
  };
  nextFilesystemTick(root);
  const fresh = read();
  const hit = () => {
    const observed = new Map<string, string>();
    assert.equal(read(observed), fresh);
    assert.ok(observed.has(compiler), "the stored witness was checked");
  };
  hit();
  const files = fs
    .readdirSync(answers)
    .map((name) => path.join(answers, name))
    .filter(
      (file) =>
        JSON.parse(fs.readFileSync(file, "utf8")).kind ===
        "plugin-build-environment",
    );
  assert.equal(files.length, 1);
  const file = files[0]!;
  const original = fs.readFileSync(file, "utf8");
  const changed = (fresh[0] === "0" ? "1" : "0") + fresh.slice(1);
  const damaged = original.replace(fresh, changed);
  assert.equal(JSON.parse(damaged).value.value, changed);
  fs.writeFileSync(file, damaged);
  const refused = new Map<string, string>();
  assert.equal(read(refused), fresh, "damaged plugin answer was reused");
  assert.equal(refused.size, 0);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).value.value, fresh);
  hit();
  nextFilesystemTick(root);
  fs.writeFileSync(compiler, "compiler-b\n");
  const moved = read();
  assert.notEqual(moved, fresh, "the compiler's bytes reach the digest");

  // 2. Descriptor evaluations under a ttsx run's channels.
  const base = SidecarEnvironment.merge(process.env, {
    NODE_OPTIONS: undefined,
  });
  // Every call hashes the runtime's bytes, so a small file stands in for Node.
  const runtime = path.join(root, "node");
  fs.writeFileSync(runtime, "authored runtime");
  const locate = (extra: NodeJS.ProcessEnv): string | null =>
    PluginDescriptorEvaluationCache.locate({
      cacheDir,
      context: {
        binary: "",
        cwd: root,
        dirname: root,
        filename: path.join(root, "plugin.cjs"),
        plugin: { transform: path.join(root, "plugin.cjs") },
        pluginConfigDir: root,
        projectRoot: root,
        tsconfig: path.join(root, "tsconfig.json"),
      },
      cwd: root,
      env: { ...base, ...extra },
      projectRoot: root,
      request: path.join(root, "plugin.cjs"),
      runtime,
      version: "plugin-load-answers-unit",
    });
  const plain = locate({});
  assert.ok(plain !== null, "a readable runtime identifies an entry");
  assert.equal(
    locate({ TTSX_RUNTIME_RUN_DIR: path.join(root, "run-1") }),
    plain,
    "a per-run channel names no evaluation input",
  );
  assert.equal(
    locate({ TTSC_E2E_TRACE: path.join(root, "trace") }),
    plain,
    "a reporting switch names no evaluation input",
  );
  assert.notEqual(
    locate({ PLUGIN_LOAD_ANSWERS_VARIABLE: "1" }),
    plain,
    "any other variable reaches the evaluator",
  );
}
