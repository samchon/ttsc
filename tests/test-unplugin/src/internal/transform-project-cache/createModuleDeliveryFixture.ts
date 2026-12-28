import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ITtscCompilerTransformation } from "ttsc";

import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { selectCachedGenerationAction } from "../../../../../packages/unplugin/src/core/transform/cache/selectCachedGenerationAction";
import type { TtscTransformHooks } from "../../../../../packages/unplugin/src/core/transform/watch/TtscTransformHooks";
import { TestProject } from "../../../../utils/src/TestProject";
import { createCachedDeliveryUnitFixture } from "./createCachedDeliveryUnitFixture";
import { observeValidationUnitGeneration } from "./observeValidationUnitGeneration";

/**
 * A project of six modules with one output each, which a handwritten answer of
 * the compiler covers. No compiler runs for it.
 */
export function createModuleDeliveryFixture() {
  const fixture = createCachedDeliveryUnitFixture();
  const root = fixture.good.projectRoot;
  const code = 'export const value = "PROBED";\n';
  const names = Array.from({ length: 6 }, (_, index) => `src/mod${index}.ts`);
  TestProject.writeFiles(root, {
    ...Object.fromEntries(names.map((name) => [name, fixture.source])),
    "package.json": '{"name":"fixture"}',
    "plugin.cjs": "module.exports = () => {};\n",
    "src/types.d.ts": "export declare const typed: number;\n",
  });
  const at = (name: string): string => path.join(root, ...name.split("/"));
  const digest = (file: string): string =>
    createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  const hostInputs = ["package.json", "plugin.cjs", "tsconfig.json"].map(at);

  /** The answer for the present files, with `facts` in place of its own. */
  const answer = (
    facts: Partial<ITtscCompilerTransformation.ISuccess> = {},
  ): ITtscCompilerTransformation.ISuccess => ({
    type: "success",
    typescript: Object.fromEntries(names.map((name) => [name, code])),
    dependencies: Object.fromEntries(
      names.map((name) => [name, ["src/types.d.ts"]]),
    ),
    hostInputs,
    hostInputHashes: Object.fromEntries(
      hostInputs.map((file) => [file, digest(file)]),
    ),
    hostInputRealpaths: Object.fromEntries(
      hostInputs.map((file) => [file, fs.realpathSync.native(file)]),
    ),
    ...facts,
  });
  return {
    ...fixture,
    answer,
    at,
    code,
    digest,
    hostInputs,
    modules: names.map(at),
    names,
    root,
    /** What the cache does with a request for `file` as it is on the disk. */
    action: (
      cached: TtscCachedProjectTransform,
      generation: Promise<TtscCachedProjectTransform>,
      file: string,
      epoch?: number,
    ) =>
      selectCachedGenerationAction({
        cache: fixture.cache,
        cached,
        environment: {},
        epoch,
        file,
        generation,
        key: fixture.key,
        source: fs.readFileSync(file, "utf8"),
      }),
    /** Request the output of `file`, by default with its text on the disk. */
    deliver: (
      file: string,
      hooks?: TtscTransformHooks,
      text = fs.readFileSync(file, "utf8"),
    ) =>
      fixture.api.transformTtsc(
        file,
        text,
        fixture.options,
        undefined,
        fixture.cache,
        hooks,
      ),
    /** Keep a generation in the cache, as a finished compile does. */
    keep: (
      cached: TtscCachedProjectTransform,
    ): Promise<TtscCachedProjectTransform> => {
      const generation = Promise.resolve(cached);
      fixture.cache.set(fixture.key, generation);
      return generation;
    },
    /** A generation of `answer(facts)` with the proofs of the present files. */
    observe: (facts?: Partial<ITtscCompilerTransformation.ISuccess>) =>
      observeValidationUnitGeneration(root, answer(facts)),
  };
}
