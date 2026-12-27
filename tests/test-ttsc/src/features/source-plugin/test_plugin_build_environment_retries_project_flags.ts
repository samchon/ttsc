import assert from "node:assert/strict";
import path from "node:path";

import { PluginBuildEnvironmentReadings } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentReadings";
import { TestProject } from "../../../../utils/src/TestProject";
import { SourceBuildFixture } from "../../internal/SourceBuildFixture";

/**
 * Verifies recovery when Go cannot report stored flags on the first attempt.
 * The fallback tag alone cannot prove that no user tags were requested.
 *
 * 1. Fail just the stored flag query, or return an incomplete answer.
 * 2. Read again without refreshing and require the stored user tag.
 * 3. Check that the successful selection can now be reused.
 *
 * @evidence contracts/testing.md#behavioral-verification Reads through the production cache with a real project record store. Only the first settings reply is faulty.
 * @evidence contracts/testing.md#independent-expectations The settings file names a custom tag. The responder counts the requests and records the flags passed to the plugin's Go tool.
 * @evidence contracts/testing.md#distinguishing-cases Command failure, an absent key and a non-string value all precede a valid reply. No project input changes.
 * @evidence contracts/testing.md#execution-ownership Each scenario has a private source fixture and handles every Go request in process.
 */
export function test_plugin_build_environment_retries_project_flags(): void {
  for (const failure of ["exit", "absent", "number"]) {
    const { root, source, go, env, cacheDir } = new SourceBuildFixture();
    TestProject.writeFiles(root, {
      "compiler/internal/batch/batch.go": "package batch\n",
      flags: "GOFLAGS=-tags=custom\n",
    });
    const scope = {
      cwd: () => root,
      env: {
        ...env,
        GOENV: path.join(root, "flags"),
        TTSC_CACHE_DIR: cacheDir,
        TTSC_TSGO_SOURCE: path.join(root, "compiler"),
      },
    };
    let probes = 0;
    const flags = new Set<string | undefined>();
    go.reply = (query) => {
      if (query.args[0] !== "env") return undefined;
      if (query.cwd === source) flags.add(query.env.GOFLAGS);
      if (query.cwd !== root || query.args[2] !== "GOFLAGS")
        return undefined;
      if (++probes !== 1) return undefined;
      if (failure === "exit") return { status: 1 };
      return {
        stdout: JSON.stringify({
          ...go.defaults,
          GOENV: scope.env.GOENV,
          GOFLAGS: failure === "absent" ? undefined : 0,
        }),
      };
    };
    const { read, cached } = PluginBuildEnvironmentReadings;
    const observe = () => go.run(() => read(source, false, root, scope));
    const fallback = observe();
    const retained = cached(source, scope, root);
    const recovered = observe();
    assert.notEqual(recovered, fallback, "reused an unproved flag fallback");
    assert.equal(retained, undefined, failure);
    assert.ok(flags.has("-tags=custom,ttsc_compiler_batch"), failure);
    assert.equal(cached(source, scope, root), recovered, failure);
    assert.equal(observe(), recovered, failure);
    assert.equal(probes, 2, failure);
  }
}
