import assert from "node:assert/strict";
import path from "node:path";

import { readProjectConfig } from "../../../../../packages/ttsc/src/compiler/internal/project/readProjectConfig";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies options that hold `${configDir}` are restated by their real paths.
 *
 * An overlay lives in a cache folder, where the compiler would replace the
 * template by that folder. A target beside a template keeps the folder of the
 * config that declares it.
 *
 * 1. Inherit a trace folder and path mappings with templates, with and without a
 *    `baseUrl`.
 * 2. Inherit mappings without one, which the overlay need not restate.
 *
 * @evidence contracts/testing.md#behavioral-verification The production reader resolves a real chain of two configs.
 * @evidence contracts/testing.md#independent-expectations The base and the project lie in different folders, so each expected path names its own owner.
 * @evidence contracts/testing.md#distinguishing-cases A template, a relative target, a value that is no text and mappings without any template differ.
 * @evidence contracts/testing.md#execution-ownership In-process reads inside a temporary folder.
 */
export function test_an_overlay_restates_the_templates_of_its_project(): void {
  const ledger = new TestFailureLedger();
  const restated = (compilerOptions: object) => {
    const root = TestProject.physicalPath(
      TestProject.createProject({
        "app/tsconfig.json": JSON.stringify({
          extends: "../shared/base.json",
        }),
        "shared/base.json": JSON.stringify({ compilerOptions }),
      }),
    );
    const cwd = path.join(root, "app");
    const overlay: Record<string, unknown> = {};
    readProjectConfig({ cwd, tsconfig: "tsconfig.json" }, overlay);
    const at = (...names: string[]) =>
      path.join(root, ...names).replaceAll(path.sep, "/");
    return { at, overlay, root };
  };
  const paths = {
    "@own/*": ["${configDir}/src/*", "./lib/*", 1],
    "@none": null,
  };

  ledger.row("templates without a base", () => {
    const { at, overlay, root } = restated({
      generateTrace: "${configDir}/trace",
      paths,
    });
    assert.deepEqual(overlay, {
      generateTrace: path.join(root, "app", "trace"),
      paths: {
        "@own/*": [at("app", "src", "*"), at("shared", "lib", "*"), 1],
        "@none": null,
      },
    });
  });
  ledger.row("templates with a base", () => {
    const { at, overlay, root } = restated({ baseUrl: "./packages", paths });
    assert.deepEqual(overlay, {
      baseUrl: path.join(root, "shared", "packages"),
      paths: {
        "@own/*": [
          at("app", "src", "*"),
          at("shared", "packages", "lib", "*"),
          1,
        ],
        "@none": null,
      },
    });
  });
  ledger.row("nothing to restate", () => {
    const { overlay } = restated({
      generateTrace: "./trace",
      paths: { "@own/*": ["./src/*"] },
    });
    assert.deepEqual(overlay, {});
  });
  ledger.throwIfFailed("restated templates");
}
