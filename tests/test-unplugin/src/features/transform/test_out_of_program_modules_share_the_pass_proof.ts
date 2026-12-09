import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { resolveOptions } from "../../../../../packages/unplugin/src/core/options/resolveOptions";
import { beginTtscTransformBuild } from "../../../../../packages/unplugin/src/core/transform/cache/beginTtscTransformBuild";
import { createTransformCacheKey } from "../../../../../packages/unplugin/src/core/transform/cache/createTransformCacheKey";
import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { resetTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/resetTtscTransformCache";
import { selectCachedGenerationAction } from "../../../../../packages/unplugin/src/core/transform/cache/selectCachedGenerationAction";
import { transformTtsc } from "../../../../../packages/unplugin/src/core/transform/transformTtsc";
import { TestProject } from "../../../../utils/src/TestProject";
import { observeValidationUnitGeneration } from "../../internal/transform-project-cache/observeValidationUnitGeneration";

/**
 * Verifies modules outside the program share their pass's proof instead of each
 * walking the whole project.
 *
 * A module the tsconfig program does not contain depends on the program alone.
 * Once a pass proved the program, every out-of-program module's first delivery
 * repeated that complete project walk, as did the program modules that followed
 * one in a new pass.
 *
 * 1. Deliver a program module, then three outside modules in one pass, and require
 *    no further directory read.
 * 2. Open a pass with an outside module: it proves the program once, and the rest
 *    of the pass, program module included, reads no directory.
 * 3. Require a repeated delivery to prove again and a widened include in the next
 *    pass to ask for a capture.
 *
 * @evidence contracts/testing.md#behavioral-verification Actual transformTtsc over an observed successful generation returns the literal output for the program module and leaves each outside module to the host, while a counting readdir capability on the cache's own filesystem shows how many complete project walks each delivery started. The actual admission selector captures after a real config edit.
 * @evidence contracts/testing.md#independent-expectations Literal zero and positive readdir deltas, the authored output string, undefined host fallbacks and the literal capture verdict fix every expectation; the observer helper records the real project for setup only.
 * @evidence contracts/testing.md#distinguishing-cases A pass opened by a program module contrasts with one opened by an outside module; first deliveries contrast with a repeated one; an unchanged config contrasts with a widened include in the next pass.
 * @evidence contracts/testing.md#execution-ownership This source unit seeds a literal successful envelope over a real temporary project and calls the coordinator and selector in process. No compiler or host runs. Missing-output warnings are captured from stderr and the exact descriptor is restored; the cache is reset in finally.
 */
export async function test_out_of_program_modules_share_the_pass_proof(): Promise<void> {
  const source = "export const value = 1;\n";
  const output = 'export const value = "delivered";\n';
  const outside = ["extra/e0.ts", "extra/e1.ts", "extra/e2.ts"];
  const root = TestProject.createProject({
    "tsconfig.json": '{"include":["src"]}',
    "src/mod0.ts": source,
    ...Object.fromEntries(outside.map((file) => [file, source])),
  });
  const tsconfig = path.join(root, "tsconfig.json");
  const options = resolveOptions({});
  const key = createTransformCacheKey({
    aliasPaths: {},
    compilerOptions: options.compilerOptions,
    plugins: options.plugins,
    tsconfig,
  });
  let reads = 0;
  const cache = createTtscTransformCache({
    readdir: (directory) => {
      reads += 1;
      return fs.readdirSync(directory, { withFileTypes: true });
    },
  });
  const descriptor = Object.getOwnPropertyDescriptor(process.stderr, "write");
  process.stderr.write = (() => true) as typeof process.stderr.write;
  try {
    beginTtscTransformBuild(cache);
    const observed = observeValidationUnitGeneration(root, {
      type: "success",
      typescript: { "src/mod0.ts": output },
      hostInputs: [tsconfig],
      hostInputHashes: {
        [tsconfig]: createHash("sha256")
          .update(fs.readFileSync(tsconfig))
          .digest("hex"),
      },
      hostInputRealpaths: { [tsconfig]: fs.realpathSync.native(tsconfig) },
    });
    const generation = Promise.resolve(observed);
    cache.set(key, generation);
    const deliver = (file: string) =>
      transformTtsc(path.join(root, file), source, options, undefined, cache);
    const walks = async (file: string) => {
      const before = reads;
      const result = await deliver(file);
      assert.equal(result?.code, file === "src/mod0.ts" ? output : undefined);
      assert.equal(cache.get(key), generation);
      return reads - before;
    };

    // 1. The program module proves the pass; outside modules share it.
    assert.ok((await walks("src/mod0.ts")) > 0);
    for (const file of outside) assert.equal(await walks(file), 0, file);

    // 2. An outside module that opens the pass proves it once for everyone.
    beginTtscTransformBuild(cache);
    assert.ok((await walks(outside[0]!)) > 0);
    for (const file of [...outside.slice(1), "src/mod0.ts"])
      assert.equal(await walks(file), 0, file);

    // 3. A repeated delivery proves again; a widened include is a new program.
    assert.ok((await walks(outside[0]!)) > 0, "repeated deliveries revalidate");
    beginTtscTransformBuild(cache);
    fs.writeFileSync(tsconfig, '{"include":["src","extra"]}');
    assert.equal(
      selectCachedGenerationAction({
        environment: {},
        cache,
        cached: observed,
        generation,
        key,
        epoch: 3,
        file: path.join(root, outside[1]!),
        source,
      }),
      "capture",
    );
    assert.equal(cache.has(key), false);
  } finally {
    if (descriptor === undefined)
      delete (process.stderr as { write?: unknown }).write;
    else Object.defineProperty(process.stderr, "write", descriptor);
    resetTtscTransformCache(cache);
  }
}
