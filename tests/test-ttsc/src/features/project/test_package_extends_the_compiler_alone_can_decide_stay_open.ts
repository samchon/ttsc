import assert from "node:assert/strict";
import path from "node:path";

import { selectPackageTsconfig } from "../../../../../packages/ttsc/src/compiler/internal/project/selectPackageTsconfig";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a package's config is selected only where files and manifests
 * decide.
 *
 * A wrong guess would build with another config than the compiler reads. An
 * open question goes to Node instead.
 *
 * 1. Leave open what a manifest states in a form this rule does not follow.
 * 2. Pass a file that stands in the place of a package, and select the package
 *    further up.
 * 3. Leave open a name the system refuses to look up.
 *
 * @evidence contracts/testing.md#behavioral-verification The production selection reads real manifests below real folders.
 * @evidence contracts/testing.md#independent-expectations Each manifest breaks one stated condition, and the selected file is the only config of its package.
 * @evidence contracts/testing.md#distinguishing-cases Every open row has a config that a careless rule would find, and one row is decided.
 * @evidence contracts/testing.md#execution-ownership In-process reads inside a temporary folder.
 */
export function test_package_extends_the_compiler_alone_can_decide_stay_open(): void {
  const manifests = {
    "no-directory": { tsconfig: "./configs/" },
    "no-parent": { tsconfig: "configs/.." },
    script: { tsconfig: "./tsconfig.js" },
    "one-target": { exports: "./tsconfig.json" },
    conditions: { exports: { default: "./tsconfig.json" } },
    folders: { exports: { "./": "./" } },
    list: { exports: ["./tsconfig.json"] },
    patterns: { exports: { "./*.json": "./tsconfig.json" } },
  };
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "app/tsconfig.json": "{}",
      "app/node_modules/preset": "a file, no package",
      "node_modules/preset/tsconfig.json": "{}",
      ...Object.fromEntries(
        Object.entries(manifests).flatMap(([name, manifest]) => [
          [
            `node_modules/${name}/package.json`,
            JSON.stringify({ name, ...manifest }),
          ],
          [`node_modules/${name}/tsconfig.json`, "{}"],
        ]),
      ),
    }),
  );
  const config = path.join(root, "app", "tsconfig.json");
  const ledger = new TestFailureLedger();
  for (const name of Object.keys(manifests))
    ledger.row(name, () =>
      assert.equal(selectPackageTsconfig(config, name), undefined),
    );
  ledger.row("a pattern in the name", () =>
    assert.equal(selectPackageTsconfig(config, "patterns/*.json"), undefined),
  );
  ledger.row("a file in the place of a package", () => {
    const selected = selectPackageTsconfig(config, "preset");
    assert.equal(
      selected?.file,
      path.join(root, "node_modules", "preset", "tsconfig.json"),
    );
    assert.equal(
      selected?.inputs.get(
        path.join(root, "app", "node_modules", "preset", "package.json"),
      ),
      "absent",
    );
  });
  ledger.row("a name longer than any entry", () =>
    assert.equal(selectPackageTsconfig(config, "x".repeat(5_000)), undefined),
  );
  ledger.throwIfFailed("package configs");
}
