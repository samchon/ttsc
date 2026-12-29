import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { ITtscCompilerTransformation } from "ttsc";

import { resolveOptions } from "../../../../../packages/unplugin/src/core/options/resolveOptions";
import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { beginTtscTransformBuild } from "../../../../../packages/unplugin/src/core/transform/cache/beginTtscTransformBuild";
import { createTransformCacheKey } from "../../../../../packages/unplugin/src/core/transform/cache/createTransformCacheKey";
import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { resetTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/resetTtscTransformCache";
import { selectCachedGenerationAction } from "../../../../../packages/unplugin/src/core/transform/cache/selectCachedGenerationAction";
import { selectOrEvict } from "../../../../../packages/unplugin/src/core/transform/cache/selectOrEvict";
import { TtscPassVerdictError } from "../../../../../packages/unplugin/src/core/transform/errors/TtscPassVerdictError";
import { transformTtsc } from "../../../../../packages/unplugin/src/core/transform/transformTtsc";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { observeValidationUnitGeneration } from "../../internal/transform-project-cache/observeValidationUnitGeneration";

/**
 * Verifies a compiler failure is proven again rather than recompiled, both
 * without a pass and in the pass after the one that produced its verdict.
 *
 * A failure envelope records the same input snapshot a success does. Evicting
 * it after its first delivery made a dev server without passes compile the
 * whole project once per module while one type error stood, and made every
 * later pass of a watching build recompile an unchanged broken project.
 *
 * 1. Seed a persistent cache with an observed failure and deliver three modules;
 *    each rejects with the diagnostic and the same generation stays cached.
 * 2. Repeat inside a pass, start a second pass and deliver again: the generation
 *    is re-proven, a new verdict for the new pass is replayed to the rest.
 * 3. Repair the broken source and require admission to ask for a capture; an
 *    exception envelope is still evicted outside a pass.
 *
 * @evidence contracts/testing.md#behavioral-verification Actual transformTtsc delivers three modules from one observed failed generation without a pass, and across two explicit passes, rejecting each delivery with the literal diagnostic while the exact cached Promise survives; the actual admission selector captures after a real repair. Actual selectOrEvict keeps a failure and evicts an exception outside a pass, and records each envelope kind on its pass verdict.
 * @evidence contracts/testing.md#independent-expectations An authored diagnostic marker, literal Promise identities, the literal pass verdict identity and authored repaired bytes fix every expectation; the observer helper records real filesystem inputs for setup, not the expected decision.
 * @evidence contracts/testing.md#distinguishing-cases Persistent versus pass delivery, the producing pass versus the next one, an unchanged versus repaired broken source, and a failure versus an exception envelope are contrasted. A recompile would replace the cached Promise and drop the literal diagnostic, and a missed repair would serve instead of capture.
 * @evidence contracts/testing.md#execution-ownership This source unit constructs literal failure and exception envelopes, observes a real temporary project, and calls the coordinator, selector and extraction gate in process. No compiler, Go process or bundler host runs on the repaired code; actual failure production stays with E2E. Each cache is reset in finally.
 */
export async function test_failed_generation_is_reproven_instead_of_recompiled(): Promise<void> {
  const modules = ["src/mod0.ts", "src/mod1.ts", "src/mod2.ts"];
  const source = "export const value = 1;\n";
  const root = TestProject.createProject({
    "tsconfig.json": '{"include":["src"]}',
    "src/broken.ts": 'export const broken: number = "text";\n',
    ...Object.fromEntries(modules.map((file) => [file, source])),
  });
  const tsconfig = path.join(root, "tsconfig.json");
  const broken = path.join(root, "src", "broken.ts");
  const options = resolveOptions({});
  const key = createTransformCacheKey({
    aliasPaths: {},
    compilerOptions: options.compilerOptions,
    plugins: options.plugins,
    tsconfig,
  });
  const marker = "TTSC-TEST-STANDING-TYPE-ERROR";
  const failure = (): ITtscCompilerTransformation.IFailure => ({
    type: "failure",
    typescript: {},
    diagnostics: [
      {
        category: "error",
        code: marker,
        file: "src/broken.ts",
        line: 1,
        character: 14,
        messageText: marker,
      },
    ],
  });
  const diagnosed = (error: unknown): boolean =>
    error instanceof Error && error.message.includes(marker);

  // 1. Without a pass, every delivery proves the same failed generation.
  const persistent = createTtscTransformCache();
  try {
    const observed = observeValidationUnitGeneration(root, failure());
    const generation = Promise.resolve(observed);
    persistent.set(key, generation);
    const persistentLedger = new TestFailureLedger();
    for (const file of modules) {
      await persistentLedger.rowAsync(`persistent ${file}`, async () => {
        await assert.rejects(
          () =>
            transformTtsc(
              path.join(root, file),
              source,
              options,
              undefined,
              persistent,
            ),
          diagnosed,
        );
        assert.equal(
          persistent.get(key),
          generation,
          "a failed generation stays cached for the next delivery to prove",
        );
      });
    }
    persistentLedger.throwIfFailed("persistent failed generation rows failed");
  } finally {
    resetTtscTransformCache(persistent);
  }

  // 2. A later pass proves the generation again instead of recompiling it.
  const passes = createTtscTransformCache();
  let observed: TtscCachedProjectTransform | undefined;
  try {
    beginTtscTransformBuild(passes);
    observed = observeValidationUnitGeneration(root, failure());
    const generation = Promise.resolve(observed);
    passes.set(key, generation);
    const deliver = (file: string) =>
      transformTtsc(path.join(root, file), source, options, undefined, passes);
    const verdicts: unknown[] = [];
    const capture = (error: unknown): boolean => {
      verdicts.push(error);
      return diagnosed(error);
    };
    const passLedger = new TestFailureLedger();
    for (const pass of [1, 2]) {
      if (pass === 2) beginTtscTransformBuild(passes);
      for (const file of modules) {
        await passLedger.rowAsync(`pass ${pass} ${file}`, async () => {
          await assert.rejects(() => deliver(file), capture);
          assert.equal(passes.get(key), generation);
        });
      }
    }
    passLedger.throwIfFailed("pass failed generation delivery rows failed");
    assert.equal(verdicts.length, 6);
    assert.ok(verdicts[0] instanceof TtscPassVerdictError);
    assert.ok(verdicts[3] instanceof TtscPassVerdictError);
    assert.equal((verdicts[0] as TtscPassVerdictError).resultType, "failure");
    assert.notEqual(verdicts[3], verdicts[0], "each pass settles its own");
    for (const index of [1, 2]) assert.equal(verdicts[index], verdicts[0]);
    for (const index of [4, 5]) assert.equal(verdicts[index], verdicts[3]);

    // 3. A repair is still seen: admission asks for a new capture.
    beginTtscTransformBuild(passes);
    fs.writeFileSync(broken, 'export const broken: string = "text";\n');
    assert.equal(
      selectCachedGenerationAction({
        environment: {},
        cache: passes,
        cached: observed,
        generation,
        key,
        epoch: 3,
        file: path.join(root, modules[0]!),
        source,
      }),
      "capture",
    );
    assert.equal(passes.has(key), false);
  } finally {
    resetTtscTransformCache(passes);
  }

  // Outside a pass an exception, which recorded nothing to prove, is evicted.
  const gate = createTtscTransformCache();
  try {
    const exception: ITtscCompilerTransformation.IException = {
      type: "exception",
      error: new Error(marker),
    };
    const gateLedger = new TestFailureLedger();
    for (const [result, kept] of [
      [failure(), true],
      [exception, false],
    ] as const) {
      gateLedger.row(`selectOrEvict ${result.type}`, () => {
        const generation: Promise<TtscCachedProjectTransform> = Promise.resolve(
          {
            ...observed!,
            result,
          },
        );
        gate.set(key, generation);
        const props = {
          file: path.join(root, modules[0]!),
          projectRoot: root,
          result,
          tsconfig,
        };
        assert.throws(
          () => selectOrEvict(gate, key, generation, undefined, props),
          diagnosed,
        );
        assert.equal(gate.has(key), kept);
        gate.set(key, generation);
        assert.throws(
          () => selectOrEvict(gate, key, generation, 7, props),
          (error: unknown) =>
            error instanceof TtscPassVerdictError &&
            error.epoch === 7 &&
            error.resultType === result.type &&
            diagnosed(error),
        );
        assert.equal(
          gate.get(key),
          generation,
          "a pass retains either verdict",
        );
      });
    }
    gateLedger.throwIfFailed("selectOrEvict failure/exception rows failed");
  } finally {
    resetTtscTransformCache(gate);
  }
}
