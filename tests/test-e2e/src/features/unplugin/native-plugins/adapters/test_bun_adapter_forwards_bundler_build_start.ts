import {
  TestProject,
  TestUnpluginProject,
  TestUnpluginRuntime,
} from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { BunLoadOptions } from "../../../../internal/unplugin/internal/adapter-bun/BunLoadOptions";
import type { BunLoader } from "../../../../internal/unplugin/internal/adapter-bun/BunLoader";

/**
 * Verifies Bun bundler hooks bracket the shared transform build lifecycle.
 *
 * The first compile emits a second module but only serves `main.ts`. After
 * corrupting `main.ts`, the unchanged second module would still be a valid
 * first-use cache hit unless `onStart` opened a new delivery pass: the pass's
 * first delivery re-proves the whole generation, sees the changed input, and
 * compiles again. A completed build leaves its generation to the next one with
 * equal options (samchon/ttsc#2568), whose own pass proves it again.
 *
 * 1. Capture the adapter's `onStart`, `onEnd`, and loader, and deliver `main.ts`
 *    in a first build.
 * 2. Corrupt `main.ts`, start a new build, and assert delivering the second module
 *    compiles again.
 * 3. End the build and assert an unchanged next build compiles nothing.
 * 4. End it, edit the second module, and assert the next build compiles once more.
 *
 * @evidence contracts/testing.md#behavioral-verification Captured onStart/onEnd retain an unchanged generation, reject a broken main when secondary is delivered, recover at count two, keep count two after an end, and compile at count three after an end and an edit.
 * @evidence contracts/testing.md#independent-expectations Fixture count-runs appends one byte per compile; the broken main independently lacks the required value export.
 * @evidence contracts/testing.md#distinguishing-cases Unchanged pass, changed input on first secondary delivery, compile failure, recovery, unchanged build after an ended one, and edited input between two builds.
 * @evidence contracts/testing.md#execution-ownership Promoted native-plugin E2E entry test_bun_adapter_forwards_bundler_build_start is invoked by unpluginBoundaries under unplugin.bun-lifecycle (via runCandidateBoundaries); its body owns the cases above.
 * @evidence contracts/e2e.md#necessary-boundary Built Bun hooks connect lifecycle to native compiler; host scheduling is simulated.
 * @evidence contracts/e2e.md#shared-execution The shared family borrows the completed dependency/pass-through project with the original echo-file/count options. Standalone preparation is unchanged; native count1/2/3 uses the actual pre-profile log baseline without clearing it.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity Every started captured build ends through finally, including failed assertions. Successful final onEnd permits the parent's original echo-only runtime profile. Hook completion is not real Bun shutdown or descendant join; pending native requests are awaited before mutation.
 * @evidence contracts/e2e.md#preserved-coverage Retained assertions: captured onStart/onEnd retain an unchanged generation, reject a broken main when secondary is delivered and recover at count two. The third compile now needs an edit after the end, because samchon/ttsc#2568 keeps an unchanged generation for the next build. No portable assertion is transferred or waived; the stated boundary and oracle limitations remain.
 */
export async function test_bun_adapter_forwards_bundler_build_start(prepared?: {
  root: string;
  runLog: string;
}): Promise<void> {
  const unpluginBun = await TestUnpluginRuntime.loadUnpluginAdapter("bun");
  const runLog =
    prepared?.runLog ??
    path.join(
      TestProject.tmpdir("ttsc-unplugin-bun-build-log-"),
      "compiles.bin",
    );
  const root =
    prepared?.root ??
    TestUnpluginProject.createProject({
      plugins: [
        {
          transform: "./plugin.cjs",
          name: "fixture",
          operation: "echo-file",
          path: "src/secondary.ts",
        },
        {
          transform: "./plugin.cjs",
          name: "runs",
          operation: "count-runs",
          runLog,
        },
      ],
    });
  const secondary = path.join(root, "src", "secondary.ts");
  fs.writeFileSync(secondary, "export const secondary = 1;\n", "utf8");
  const baseline = fs.existsSync(runLog) ? fs.statSync(runLog).size : 0;
  const compiles = () =>
    (fs.existsSync(runLog) ? fs.statSync(runLog).size : 0) - baseline;

  let start: (() => void | Promise<void>) | undefined;
  let end: (() => void | Promise<void>) | undefined;
  const loaders: BunLoader[] = [];
  unpluginBun().setup({
    onStart(callback: () => void | Promise<void>) {
      start = callback;
    },
    onEnd(callback: () => void | Promise<void>) {
      end = callback;
    },
    onLoad(_options: BunLoadOptions, loader: BunLoader) {
      loaders.push(loader);
    },
  });
  assert.ok(start, "Bun bundler setup must register onStart when available");
  assert.ok(end, "Bun bundler setup must register onEnd when available");
  const loader = loaders[0];
  assert.ok(loader);

  try {
    const first = await loader({ path: TestUnpluginProject.mainFile(root) });
    assert.ok(first);
    TestUnpluginProject.assertTransformedToPlugin(first.contents);
    assert.equal(compiles(), 1);

    await start();
    const unchanged = await loader({
      path: TestUnpluginProject.mainFile(root),
    });
    assert.ok(unchanged);
    assert.equal(
      compiles(),
      1,
      "a new build pass must retain an unchanged active generation",
    );

    fs.writeFileSync(
      TestUnpluginProject.mainFile(root),
      "export const broken = true;\n",
      "utf8",
    );
    await start();
    await assert.rejects(
      () => loader({ path: secondary }),
      /expected export const value/,
      "the next build must compile again instead of serving the old generation",
    );

    fs.writeFileSync(
      TestUnpluginProject.mainFile(root),
      'export const value: string = goUpper("plugin");\nconsole.log(value);\n',
      "utf8",
    );
    await start();
    assert.ok(await loader({ path: TestUnpluginProject.mainFile(root) }));
    assert.equal(compiles(), 2);

    await end();
    await start();
    assert.ok(await loader({ path: TestUnpluginProject.mainFile(root) }));
    assert.equal(
      compiles(),
      2,
      "the build after a completed one must reuse its unchanged generation",
    );

    await end();
    fs.writeFileSync(secondary, "export const secondary = 2;\n", "utf8");
    await start();
    assert.ok(await loader({ path: TestUnpluginProject.mainFile(root) }));
    assert.equal(
      compiles(),
      3,
      "an edit between two builds must compile the next one again",
    );
  } finally {
    await end();
  }
}
