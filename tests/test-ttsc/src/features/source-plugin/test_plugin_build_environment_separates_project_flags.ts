import assert from "node:assert/strict";
import path from "node:path";

import { PluginBuildEnvironmentReadings } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentReadings";
import { TestProject } from "../../../../utils/src/TestProject";
import { SourceBuildFixture } from "../../internal/SourceBuildFixture";

/**
 * Verifies that two projects can supply different flags for one plugin. A
 * relative Go settings file is read from the project selecting batch tags.
 *
 * 1. Read the shared source from each project without a refresh.
 * 2. Check the individual and batch caches, including an unnamed project.
 * 3. Supply explicit flags or remove the hook and check cross-project reuse.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises synchronous production readings, cache-only queries and refresh with real settings files.
 * @evidence contracts/testing.md#independent-expectations The two authored files name different tags. The corresponding explicit flags select the same builds without consulting either file.
 * @evidence contracts/testing.md#distinguishing-cases The projects share every variable and source. Explicit flags and a compiler without the hook each remove the only project-dependent input.
 * @evidence contracts/testing.md#execution-ownership The unit uses private files and an in-process Go responder. It changes no process variable.
 */
export function test_plugin_build_environment_separates_project_flags(): void {
  const { root, source, go, env, cacheDir } = new SourceBuildFixture();
  TestProject.writeFiles(root, {
    "compiler/internal/batch/batch.go": "package batch\n",
    "first/flags": "GOFLAGS=-tags=one\n",
    "second/flags": "GOFLAGS=-tags=two\n",
  });
  const build: NodeJS.ProcessEnv = {
    ...env,
    GOENV: "flags",
    TTSC_CACHE_DIR: cacheDir,
    TTSC_TSGO_SOURCE: path.join(root, "compiler"),
  };
  const scope = { cwd: () => root, env: build };
  const { cached, cachedAll, read } = PluginBuildEnvironmentReadings;
  const observe = (project: string, variables = build, refresh = false) =>
    go.run(() => read(source, refresh, project, { ...scope, env: variables }));
  const first = observe("first");
  const before = cachedAll([source], scope, "second").get(source);
  const second = observe("second");
  assert.notEqual(second, first, "shared another project's stored flags");
  assert.equal(before, undefined);
  assert.equal(cached(source, scope), undefined);
  assert.equal(cachedAll([source], scope).get(source), undefined);
  assert.equal(cached(source, scope, path.join(root, "first")), first);
  assert.equal(cachedAll([source], scope, "second").get(source), second);
  assert.equal(observe("first", build, true), first);
  assert.equal(cached(source, scope, "second"), second);
  assert.equal(observe("first", { ...build, GOFLAGS: "-tags=one" }), first);
  assert.equal(observe("second", { ...build, GOFLAGS: "-tags=two" }), second);

  for (const variables of [
    { ...build, GOFLAGS: "-tags=shared" },
    { ...build, TTSC_TSGO_SOURCE: path.join(root, "first") },
  ]) {
    const shared = observe("first", variables);
    const commands = go.commands.length;
    const caller = { ...scope, env: variables };
    assert.equal(cached(source, caller, "second"), shared);
    assert.equal(cached(source, caller), shared);
    assert.equal(observe("second", variables), shared);
    assert.equal(go.commands.length, commands);
  }
}
