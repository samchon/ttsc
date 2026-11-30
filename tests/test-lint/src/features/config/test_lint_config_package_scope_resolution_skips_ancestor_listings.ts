import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestProject } from "../../../../utils/src/TestProject";
import { TestLintPlugin } from "../internal/TestLintPlugin";

/**
 * Verifies that the lint descriptor's config evaluation depends on a package
 * scope's resolution through that scope, not through every directory above the
 * importer.
 *
 * Node resolves a `#` subpath import through the importer's package.json
 * `imports` and a package's own name through that scope's `exports`, before any
 * node_modules level. The evaluator modeled both as a node_modules search,
 * which never ends for an importer outside the resolution root, so the listing
 * of every ancestor up to the filesystem root became an input: any file created
 * beside the workspace re-evaluated the config (samchon/ttsc#1955).
 *
 * 1. Evaluate a config that requires a sibling package importing `#cfg/rules`,
 *    `#dep` and its own `shared/self`, and observe reuse while nothing
 *    changes.
 * 2. Create a file in the directory above that package and observe reuse.
 * 3. Retarget the package's `imports` and observe a fresh evaluation with the new
 *    source.
 *
 * @evidence contracts/testing.md#behavioral-verification Runs the actual factory with a Node launcher that counts evaluations, and asserts the contributors and the evaluation count across an unrelated ancestor change and an imports retarget.
 * @evidence contracts/testing.md#independent-expectations Node's PACKAGE_IMPORTS_RESOLVE and PACKAGE_SELF_RESOLVE read the importer's package scope and never list the directories above it, so only the scope's manifest may invalidate; the retargeted source is authored, not derived from the evaluator.
 * @evidence contracts/testing.md#distinguishing-cases An unchanged reload, an entry created above the package scope that the old search recorded, and a manifest edit that must still invalidate, so neither recording nothing nor recording every ancestor passes.
 * @evidence contracts/testing.md#execution-ownership A source unit that runs the factory in-process with a Node launcher child per evaluation and restores the environment before removing its tree.
 */
export function test_lint_config_package_scope_resolution_skips_ancestor_listings(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-lint-package-scope-"),
  );
  const previous = {
    TTSC_TTSX_BINARY: process.env.TTSC_TTSX_BINARY,
    TTSC_LINT_DISABLE_CONFIG_CACHE: process.env.TTSC_LINT_DISABLE_CONFIG_CACHE,
  };
  try {
    const counter = path.join(root, "launches.txt");
    const launcher = path.join(root, "node-evaluator.mjs");
    fs.writeFileSync(
      launcher,
      [
        'import fs from "node:fs";',
        'import { pathToFileURL } from "node:url";',
        "const loader = process.argv.at(-1);",
        `fs.appendFileSync(${JSON.stringify(counter)}, "run\\n");`,
        "await import(pathToFileURL(loader).href);",
      ].join("\n"),
    );
    process.env.TTSC_TTSX_BINARY = launcher;
    delete process.env.TTSC_LINT_DISABLE_CONFIG_CACHE;
    const launches = (): number =>
      fs.readFileSync(counter, "utf8").split("\n").length - 1;

    const first = path.join(root, "first-source");
    const second = path.join(root, "second-source");
    const workspace = path.join(root, "workspace");
    const project = path.join(workspace, "project");
    const shared = path.join(workspace, "shared");
    for (const directory of [
      first,
      second,
      project,
      path.join(shared, "cfg"),
      path.join(shared, "alt"),
      path.join(shared, "node_modules", "dep"),
    ])
      fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(project, "package.json"), "{}\n");
    fs.writeFileSync(path.join(project, "tsconfig.json"), "{}\n");
    const manifest = (cfg: string) =>
      JSON.stringify({
        name: "shared",
        imports: { "#cfg/*": `./${cfg}/*.cjs`, "#dep": "dep" },
        exports: { ".": "./index.cjs", "./self": "./self.cjs" },
      });
    fs.writeFileSync(path.join(shared, "package.json"), manifest("cfg"));
    fs.writeFileSync(
      path.join(shared, "index.cjs"),
      [
        'const { source } = require("#cfg/rules");',
        'require("#dep");',
        'require("shared/self");',
        "module.exports = { plugins: { demo: { source } } };",
      ].join("\n"),
    );
    fs.writeFileSync(
      path.join(shared, "cfg", "rules.cjs"),
      `module.exports = { source: ${JSON.stringify(first)} };\n`,
    );
    fs.writeFileSync(
      path.join(shared, "alt", "rules.cjs"),
      `module.exports = { source: ${JSON.stringify(second)} };\n`,
    );
    fs.writeFileSync(path.join(shared, "self.cjs"), "module.exports = {};\n");
    fs.writeFileSync(
      path.join(shared, "node_modules", "dep", "package.json"),
      '{"name":"dep"}\n',
    );
    fs.writeFileSync(
      path.join(shared, "node_modules", "dep", "index.js"),
      "module.exports = {};\n",
    );
    const config = path.join(project, "lint.config.cjs");
    fs.writeFileSync(
      config,
      'module.exports = require("../shared/index.cjs");\n',
    );
    const factory = TestLintPlugin.loadFactory();
    const load = () =>
      factory({
        ...TestLintPlugin.factoryContext({
          transform: "@ttsc/lint",
          configFile: config,
        }),
        cwd: project,
        pluginConfigDir: project,
        projectRoot: project,
        tsconfig: path.join(project, "tsconfig.json"),
      }).contributors;

    assert.deepEqual(load(), [{ name: "demo", source: first }]);
    const evaluated = launches();
    assert.deepEqual(load(), [{ name: "demo", source: first }]);
    assert.equal(
      launches(),
      evaluated,
      "an unchanged config was evaluated again",
    );

    fs.writeFileSync(path.join(workspace, "unrelated.txt"), "\n");
    assert.deepEqual(load(), [{ name: "demo", source: first }]);
    assert.equal(
      launches(),
      evaluated,
      "a directory above the package scope was an input",
    );

    fs.writeFileSync(path.join(shared, "package.json"), manifest("alt"));
    assert.deepEqual(load(), [{ name: "demo", source: second }]);
    assert.equal(
      launches(),
      evaluated + 1,
      "the package scope's imports were not an input",
    );
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
}
