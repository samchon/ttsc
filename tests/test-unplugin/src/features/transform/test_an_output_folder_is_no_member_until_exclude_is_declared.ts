import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { resetTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/resetTtscTransformCache";
import { selectCachedGenerationAction } from "../../../../../packages/unplugin/src/core/transform/cache/selectCachedGenerationAction";
import { transformFilesystem } from "../../../../../packages/unplugin/src/core/transform/cache/transformFilesystem";
import { createHostPathIdentityContext } from "../../../../../packages/unplugin/src/core/transform/filesystem/createHostPathIdentityContext";
import { collectProjectInputSnapshot } from "../../../../../packages/unplugin/src/core/transform/project/collectProjectInputSnapshot";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { observeValidationUnitGeneration } from "../../internal/transform-project-cache/observeValidationUnitGeneration";

/**
 * Verifies the files of an output folder are left out of a project while its
 * config declares no `exclude`, and belong to it once it does.
 *
 * TypeScript leaves out `outDir` only by default, and a declared `exclude`
 * takes the place of that default. A build that writes its output into the
 * sources would otherwise replace its own generation each time.
 *
 * 1. Write the output folder anew three times, each time with another file.
 * 2. Declare an `exclude` that names one source.
 * 3. Add the source that it names.
 *
 * @evidence contracts/testing.md#behavioral-verification The walk of the project and the choice of the cache run over real files and the policy that the product reads from the config.
 * @evidence contracts/testing.md#independent-expectations The rule is the one that TypeScript documents. The test wrote every file, so it names the members of each state itself.
 * @evidence contracts/testing.md#distinguishing-cases An implicit against a replaced exclusion, a changed output folder against a changed config, and a source that `exclude` names, which the walk still sees.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary project. No compiler runs, so it ends at the choice of a new compile.
 */
export function test_an_output_folder_is_no_member_until_exclude_is_declared(): void {
  const source = "export const value = 1;\n";
  const modules = ["src/mod0.ts", "src/mod1.ts"];
  const declaring = (more: object): string =>
    JSON.stringify({
      compilerOptions: { outDir: "src/artifacts" },
      include: ["src"],
      ...more,
    });
  const root = TestProject.physicalPath(
    TestProject.createProject({
      ...Object.fromEntries(modules.map((name) => [name, source])),
      "src/artifacts/bundle.0.ts": "export const generated = 0;\n",
      "tsconfig.json": declaring({}),
    }),
  );
  const at = (name: string): string => path.join(root, ...name.split("/"));
  const config = at("tsconfig.json");
  const sha256 = (text: string | Buffer): string =>
    createHash("sha256").update(text).digest("hex");
  const cache = createTtscTransformCache();
  const filesystem = transformFilesystem(cache);

  /** Keep a generation of the present files, and return its two questions. */
  const compile = (key: string) => {
    const cached: TtscCachedProjectTransform = observeValidationUnitGeneration(
      root,
      {
        type: "success",
        typescript: Object.fromEntries(
          modules.map((name) => [name, "export const compiled = 2;\n"]),
        ),
        hostInputs: [config],
        hostInputHashes: { [config]: sha256(fs.readFileSync(config)) },
        hostInputRealpaths: { [config]: config },
      },
    );
    const generation = Promise.resolve(cached);
    cache.set(key, generation);
    return {
      action: () =>
        selectCachedGenerationAction({
          cache,
          cached,
          environment: {},
          epoch: undefined,
          file: at(modules[0]!),
          generation,
          key,
          source,
        }),
      cached,
      kept: () => cache.get(key) === generation,
      walk: () => {
        const walk = collectProjectInputSnapshot(
          root,
          createHostPathIdentityContext(filesystem),
          filesystem,
          undefined,
          { policy: cached.membershipPolicy },
        );
        assert.equal(walk.complete, true);
        return walk.hashes;
      },
    };
  };
  const members = (hashes: object): string[] => Object.keys(hashes).sort();
  const ledger = new TestFailureLedger();
  try {
    const implicit = compile("implicit");
    ledger.row("the output folder as it was compiled", () => {
      assert.deepEqual(members(implicit.cached.inputHashes), modules);
      assert.equal(implicit.action(), "serve");
    });
    for (const build of [1, 2, 3])
      ledger.row(`the output of build ${build}`, () => {
        fs.rmSync(at("src/artifacts"), { recursive: true });
        TestProject.writeFiles(root, {
          [`src/artifacts/bundle.${build}.ts`]: `export const generated = ${build};\n`,
        });
        assert.deepEqual(members(implicit.walk()), modules);
        assert.equal(implicit.action(), "serve");
        assert.equal(implicit.kept(), true);
      });

    fs.writeFileSync(config, declaring({ exclude: ["src/legacy.ts"] }));
    ledger.row("a changed config", () => {
      assert.equal(implicit.action(), "capture");
      assert.equal(implicit.kept(), false, "the generation is given up");
    });
    const declared = compile("declared");
    const withOutput = ["src/artifacts/bundle.3.ts", ...modules];
    ledger.row("a declared exclude", () => {
      assert.equal(
        declared.cached.membershipPolicy.directoryExclusionOrigins
          ?.useImplicitOutputExclusions,
        false,
      );
      assert.deepEqual(members(declared.cached.inputHashes), withOutput);
      assert.equal(declared.action(), "serve");
    });
    ledger.row("the source that it names", () => {
      const legacy = "export const legacy: number = 1;\n";
      fs.writeFileSync(at("src/legacy.ts"), legacy);
      const hashes = declared.walk();
      assert.deepEqual(
        members(hashes),
        [...withOutput, "src/legacy.ts"].sort(),
        "the walk leaves out folders, and no single file",
      );
      assert.equal(hashes["src/legacy.ts"], sha256(legacy));
      assert.equal(declared.action(), "capture");
      assert.equal(declared.kept(), false, "the generation is given up");
    });
  } finally {
    resetTtscTransformCache(cache);
  }
  ledger.throwIfFailed("the members beside an output folder");
}
