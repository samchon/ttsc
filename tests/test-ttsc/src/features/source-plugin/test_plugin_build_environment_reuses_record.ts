import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { PluginDescriptorEvaluationCache } from "../../../../../packages/ttsc/src/plugin/internal/load/PluginDescriptorEvaluationCache";
import { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentWitness";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { computeCacheKey } from "../../../../../packages/ttsc/src/plugin/internal/source/computeCacheKey";
import { readPluginBuildEnvironment } from "../../../../../packages/ttsc/src/plugin/internal/source/readPluginBuildEnvironment";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredGoTool } from "../../internal/AuthoredGoTool";

/**
 * Verifies a recorded build environment answers for Go until something that
 * decides Go's answer moves.
 *
 * Every launch is a new process, so an answer that is not reused runs Go again
 * each time, and one reused too long builds a plugin with the wrong toolchain.
 * A caller may opt in to ignoring jobserver, direnv, cowshed and shell state;
 * by default they are inputs, because a wrapper can read them.
 *
 * 1. Read once, then again with moved launch variables and scratch directories.
 * 2. Move a variable Go reads, and one nothing knows.
 * 3. Create or edit each file that decides the answer; reach the module through a
 *    link and move the link.
 * 4. Key a build with the reading its load already took.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls readPluginBuildEnvironment, computeCacheKey and the descriptor locator with a fresh record store per call, as separate launches have, and counts the Go commands they start.
 * @evidence contracts/testing.md#independent-expectations Whether Go must be asked is a literal per row, from Go's documented selection inputs: its variables, GOENV, GOROOT/go.env, the tool, and the go.mod and go.work of the directory and its ancestors.
 * @evidence contracts/testing.md#distinguishing-cases Launch variables with and without the opt-in, a per-compile scratch directory, absent files created and present files edited, an unrelated entry of a linked module against a moved link, and a shared reading against an own one.
 * @evidence contracts/testing.md#execution-ownership A unit that starts no process: `AuthoredGoTool` answers for Go. It owns one temporary root and changes no process variable. The delegated toolchain is `test_go_environment_reading_proves_the_toolchain_go_delegated_to`.
 */
export function test_plugin_build_environment_reuses_record(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-build-env-reuse-"),
  );
  const module = path.join(root, "nested", "module");
  const manifest = path.join(module, "go.mod");
  const settings = path.join(root, "settings");
  const go = new AuthoredGoTool(path.join(root, "sdk"));
  fs.mkdirSync(module, { recursive: true });
  fs.writeFileSync(manifest, "module example.com/module\n");
  fs.writeFileSync(path.join(module, "main.go"), "package main\n");
  AuthoredGoTool.settle();

  const base: NodeJS.ProcessEnv = {
    GOENV: settings,
    GOFLAGS: "-tags=first",
    MAKEFLAGS: "--jobserver-auth=fifo:/tmp/1",
    SHLVL: "2",
    TTSC_CACHE_IGNORE_GO_LAUNCH_ENV: "1",
  };
  const moved = { MAKEFLAGS: "--jobserver-auth=fifo:/tmp/2", SHLVL: "3" };
  const scratch = (directory: string): NodeJS.ProcessEnv => ({
    GOTMPDIR: directory,
    TEMP: directory,
    TMP: directory,
    TMPDIR: directory,
  });
  const store = () =>
    PluginContentIdentities.open({
      projectRoot: root,
      cacheDir: path.join(root, "cache"),
      env: base,
    });
  const ask = (env = base, directory = module) => {
    const witness: PluginBuildEnvironmentWitness.Record = new Map();
    const { commands, value } = go.record(() =>
      readPluginBuildEnvironment(go.binary, directory, env, witness, store()),
    );
    return { asked: commands.length !== 0, value, witness };
  };

  // 1. What a launch changes by itself does not ask Go again.
  const first = ask();
  assert.equal(first.asked, true);
  for (const env of [
    base,
    { ...base, ...moved },
    { ...base, ...scratch("generation-1") },
  ]) {
    const again = ask(env);
    assert.equal(again.asked, false);
    assert.equal(again.value, first.value);
  }
  const strict = { ...base, TTSC_CACHE_IGNORE_GO_LAUNCH_ENV: undefined };
  assert.equal(ask(strict).asked, true, "launch state is an input by default");
  assert.equal(ask({ ...strict, ...moved }).asked, true);
  assert.equal(ask({ ...strict, ...scratch("generation-2") }).asked, false);
  const descriptor = (env: NodeJS.ProcessEnv) =>
    PluginDescriptorEvaluationCache.locate({
      cacheDir: path.join(root, "cache"),
      context: {},
      cwd: module,
      env,
      projectRoot: root,
      request: path.join(root, "plugin.cjs"),
      // Any regular file: every call hashes its bytes.
      runtime: go.binary,
      version: "unit",
    });
  assert.notEqual(descriptor(base), null);
  assert.notEqual(
    descriptor(base),
    descriptor({ ...base, ...moved }),
    "the opt-in is about Go; a descriptor may read any variable",
  );

  // 2. Any other variable does.
  const tagged = ask({ ...base, GOFLAGS: "-tags=second" });
  assert.equal(tagged.asked, true);
  assert.notEqual(tagged.value, first.value);
  assert.equal(ask({ ...base, WRAPPER_VARIABLE: "x" }).asked, true);

  // 3. So does each file Go consults, present or absent until now.
  const workspace = path.join(root, "go.work");
  for (const [input, change, moves] of [
    ["GOENV", () => fs.writeFileSync(settings, "CGO_CFLAGS=-O1\n"), true],
    ["ancestor go.work", () => fs.writeFileSync(workspace, "go 1.27\n"), false],
    ["removed go.work", () => fs.unlinkSync(workspace), false],
    ["go.mod", () => fs.appendFileSync(manifest, "\ngo 1.27\n"), false],
    [
      "GOROOT/go.env",
      () => fs.writeFileSync(path.join(go.sdk, "go.env"), "GOPROXY=off\n"),
      false,
    ],
    ["Go tool", () => AuthoredGoTool.install(go.sdk, "another go"), true],
  ] as const) {
    const prior = ask();
    assert.equal(ask().asked, false, `${input} has not moved`);
    assert.equal(PluginBuildEnvironmentWitness.holds(prior.witness), true);
    change();
    assert.equal(
      PluginBuildEnvironmentWitness.holds(prior.witness),
      false,
      input,
    );
    const next = ask();
    assert.equal(next.asked, true, input);
    if (moves) assert.notEqual(next.value, prior.value, input);
  }

  const alias = path.join(root, "alias");
  const replacement = path.join(root, "replacement");
  fs.cpSync(module, replacement, { recursive: true });
  fs.symlinkSync(module, alias, "junction");
  const linked = ask(base, alias);
  fs.writeFileSync(path.join(module, "unrelated.txt"), "");
  assert.equal(PluginBuildEnvironmentWitness.holds(linked.witness), true);
  fs.unlinkSync(alias);
  fs.symlinkSync(replacement, alias, "junction");
  assert.equal(PluginBuildEnvironmentWitness.holds(linked.witness), false);
  if (process.platform !== "win32") {
    // Go starts in the directory the system finds, whose ancestors are not
    // those of the spelling.
    const lexical = path.join(root, "lexical");
    fs.mkdirSync(lexical);
    fs.symlinkSync(module, path.join(lexical, "link"));
    const { witness } = ask(base, `${lexical}/link/../module`);
    assert.equal(witness.has(path.join(root, "nested", "go.work")), true);
    assert.equal(witness.has(path.join(lexical, "go.work")), false);
  }

  // 4. A build takes the reading of its own load, under the same key.
  const prior = ask();
  const key = (shared: boolean) =>
    go.record(() =>
      computeCacheKey({
        dir: module,
        entry: ".",
        env: base,
        environmentDigests: new Map(shared ? [[module, prior.value]] : []),
        environmentWitness: new Map(),
        environmentWitnesses: new Map(shared ? [[module, prior.witness]] : []),
        goBinary: go.binary,
        ttscVersion: "unit",
        tsgoVersion: "7.1.2",
      }),
    );
  const own = key(false);
  const shared = key(true);
  assert.equal(shared.value, own.value);
  assert.ok(shared.commands.length < own.commands.length);
}
