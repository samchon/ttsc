import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { CompilerTarget } from "../../../../../packages/ttsc/src/plugin/internal/source/CompilerTarget";
import { PluginBuildEnvironmentReadings } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentReadings";
import { pluginSourceState } from "../../../../../packages/ttsc/src/plugin/internal/source/pluginSourceState";
import { SourceBuildFixture } from "../../internal/SourceBuildFixture";

/**
 * Verifies that the effective compiler batch tag selects both the binary and
 * the reusable build environment of a source.
 *
 * 1. Build with and without a caller tag, then return to the first flags.
 * 2. Add only an empty batch directory and compare the injected build.
 * 3. Remove the directory and check the original reading again.
 *
 * @evidence contracts/testing.md#behavioral-verification Production builds, source states and cached readings observe the same private module.
 * @evidence contracts/testing.md#independent-expectations The two literal flag lists and the empty directory determine which builds may coincide.
 * @evidence contracts/testing.md#distinguishing-cases A caller tag matters without compiler support. Identical effective flags share a result after injection. A directory alone changes selection.
 * @evidence contracts/testing.md#execution-ownership This unit uses a private SDK and authored Go replies. No compiler subprocess starts.
 */
export function test_plugin_build_keys_effective_batch_flags(): void {
  const fixture = new SourceBuildFixture();
  const plain = { ...fixture.env, GOFLAGS: "-tags=custom" };
  const tagged = { ...plain, GOFLAGS: "-tags=custom,ttsc_compiler_batch" };
  const first = fixture.build({ env: plain });
  const second = fixture.build({ env: tagged });
  assert.notEqual(second, first, "discarded a caller batch tag");
  assert.equal(fixture.build({ env: plain }), first);
  assert.equal(fixture.builds, 2);

  const source = path.join(fixture.root, "compiler");
  const batch = path.join(source, "internal", "batch");
  fs.mkdirSync(path.dirname(batch), { recursive: true });
  const env = { ...plain, TTSC_TSGO_SOURCE: source };
  const scope = { env, cwd: () => fixture.root };
  const read = () =>
    fixture.go.run(() =>
      PluginBuildEnvironmentReadings.read(
        fixture.source,
        false,
        fixture.root,
        scope,
      ),
    );
  const state = (flags: NodeJS.ProcessEnv) =>
    fixture.go.run(() =>
      pluginSourceState(fixture.source, {
        env: flags,
        projectRoot: fixture.root,
      }),
    );
  const initial = read();
  const original = state(env);
  assert.notEqual(original, state(tagged));
  fs.mkdirSync(batch);
  const injected = CompilerTarget.buildEnv(env, "7.1", fixture.root);
  assert.equal(injected.GOFLAGS, tagged.GOFLAGS);
  assert.notEqual(read(), initial);
  assert.equal(state(env), state(injected));
  assert.notEqual(state(env), original);
  assert.equal(fixture.build({ env: injected }), second);
  fs.rmdirSync(batch);
  assert.equal(read(), initial);
  assert.equal(state(env), original);
  assert.equal(fixture.builds, 2);
}
