import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { readProjectConfig } from "../../../../../packages/ttsc/src/compiler/internal/project/readProjectConfig";
import { buildSingleRootProject } from "../../../../../packages/ttsc/src/launcher/internal/buildSingleRootProject";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a single-root build uses the owning selection for its overlay.
 *
 * The managed run already selected the project for its directory guard. A
 * second selection repeats the extends walk and can mix two configs (#3498).
 *
 * 1. Select a project that inherits a path relative to its config.
 * 2. Supply that selection and stop after the kept overlay has been read.
 * 3. Check the original config request count and the restated path.
 * 4. Select again after editing the base and require the new path.
 *
 * @evidence contracts/testing.md#behavioral-verification The production parser and single-root builder create and read a real kept config. Request getters count access to the selected project and to the original filename.
 * @evidence contracts/testing.md#independent-expectations The supplied project needs no second filename lookup. An authored configDir option is relative to the consumer, even though the overlay lives in its tool cache.
 * @evidence contracts/testing.md#distinguishing-cases Two different inherited paths use the same source and cache directory. The getter counts exclude reconstructing the right result through a second selection.
 * @evidence contracts/testing.md#execution-ownership A request-local environment getter stops the operation before compiler selection. No global or filesystem function is replaced.
 */
export function test_single_root_keeps_the_selected_project_and_its_paths(): void {
  const root = fs.realpathSync.native(TestProject.tmpdir("ttsx-root-config-"));
  const tsconfig = path.join(root, "tsconfig.json");
  const base = path.join(root, "base.json");
  const source = path.join(root, "script.ts");
  const modules = path.join(root, "node_modules");
  const kept = path.join(modules, ".cache", "ttsc", "ttsx-configs");
  fs.mkdirSync(modules);
  fs.writeFileSync(path.join(root, "package.json"), "{}");
  fs.writeFileSync(tsconfig, '{"extends":"./base.json","include":["src"]}');
  fs.writeFileSync(source, "export {};");

  for (const folder of ["first", "next"]) {
    fs.writeFileSync(
      base,
      JSON.stringify({
        compilerOptions: { typeRoots: ["${configDir}/" + folder] },
      }),
    );
    const templateOptions = {};
    const project = readProjectConfig({ cwd: root, tsconfig }, templateOptions);
    let requests = 0;
    let selections = 0;
    const stop = new Error("overlay ready");
    assert.throws(
      () =>
        buildSingleRootProject({
          source,
          get tsconfig() {
            ++requests;
            return tsconfig;
          },
          projectRoot: root,
          original: {
            get project() {
              ++selections;
              return project;
            },
            templateOptions,
          },
          key: "root",
          checked: true,
          role: "root",
          emitDir: path.join(root, "run", "emit"),
          options: {
            get env(): never {
              throw stop;
            },
          },
          runtime: {
            directory: path.join(root, "store"),
            runDir: path.join(root, "run"),
          },
        }),
      (error) => error === stop,
    );
    assert.equal(requests, 0, "selected the original config again");
    assert.equal(selections, 1);
    const overlays = fs.readdirSync(kept).filter((s) => s.endsWith(".json"));
    assert.equal(overlays.length, 1);
    const text = fs.readFileSync(path.join(kept, overlays[0]!), "utf8");
    const paths = JSON.parse(text).compilerOptions.typeRoots;
    assert.deepEqual(paths, [path.join(root, folder)]);
  }
}
