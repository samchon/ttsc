import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestProject } from "../../../../utils/src/TestProject";
import { TestLintPlugin } from "../internal/TestLintPlugin";

/**
 * Verifies that the lint descriptor reads `package.json` files that start with
 * a UTF-8 byte order mark, as Node does.
 *
 * Windows PowerShell 5 writes the mark, and `JSON.parse` rejects it. A `"type":
 * "module"` project's script config was compiled as CommonJS, and the evaluator
 * skipped a dependency manifest's `main` when it recorded the files that could
 * change the config's resolution.
 *
 * 1. Evaluate a `.ts` config below a marked `"type": "module"` manifest: the
 *    loader's tsconfig selects `ESNext`.
 * 2. Evaluate a CommonJS config that requires a package whose marked manifest
 *    names a `main` outside the package that does not exist yet, so Node falls
 *    back to its `index.js`, and observe reuse while nothing changes.
 * 3. Create that `main`, then a package subpath directory's own marked `main`, and
 *    observe a fresh evaluation with each new source.
 *
 * @evidence contracts/testing.md#behavioral-verification Runs the actual factory with a Node launcher that records each evaluation and the generated tsconfig's module option, and asserts the contributors, the module option and the evaluation count.
 * @evidence contracts/testing.md#independent-expectations Node's package-scope rule gives `ESNext` for a `"type": "module"` package, and Node's legacy `main` resolution, which permits a path outside the package and falls back to `index.js` while it is missing, defines which source each evaluation must return.
 * @evidence contracts/testing.md#distinguishing-cases A marked module scope, an unchanged reload that reuses, and a created out-of-package `main` of a package root and of a subpath directory, each of which only its read manifest records; the package directory's own listing cannot reveal it. Unmarked manifests are owned by test_lint_config_descriptor_extractor_inherits_contributors.
 * @evidence contracts/testing.md#execution-ownership A source unit that runs the factory in-process with a Node launcher child per evaluation and restores the environment before removing its tree.
 */
export function test_lint_config_readers_accept_a_byte_order_mark(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-lint-bom-manifest-"),
  );
  const previous = {
    TTSC_TTSX_BINARY: process.env.TTSC_TTSX_BINARY,
    TTSC_LINT_DISABLE_CONFIG_CACHE: process.env.TTSC_LINT_DISABLE_CONFIG_CACHE,
  };
  try {
    const bom = "\uFEFF";
    const counter = path.join(root, "launches.txt");
    const modules = path.join(root, "modules.txt");
    const launcher = path.join(root, "node-evaluator.mjs");
    fs.writeFileSync(
      launcher,
      [
        'import fs from "node:fs";',
        'import path from "node:path";',
        'import { pathToFileURL } from "node:url";',
        "const loader = process.argv.at(-1);",
        `fs.appendFileSync(${JSON.stringify(counter)}, "run\\n");`,
        'const tsconfig = JSON.parse(fs.readFileSync(path.join(path.dirname(loader), "tsconfig.json"), "utf8"));',
        `fs.appendFileSync(${JSON.stringify(modules)}, tsconfig.compilerOptions.module + "\\n");`,
        "await import(pathToFileURL(loader).href);",
      ].join("\n"),
    );
    process.env.TTSC_TTSX_BINARY = launcher;
    delete process.env.TTSC_LINT_DISABLE_CONFIG_CACHE;
    const launches = (): number =>
      fs.readFileSync(counter, "utf8").split("\n").length - 1;
    const factory = TestLintPlugin.loadFactory();
    const load = (project: string, config: string) =>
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
    const first = path.join(root, "first-source");
    const second = path.join(root, "second-source");
    for (const directory of [first, second])
      fs.mkdirSync(directory, { recursive: true });

    const esm = path.join(root, "esm");
    fs.mkdirSync(esm);
    fs.writeFileSync(
      path.join(esm, "package.json"),
      `${bom}{"type":"module"}\n`,
    );
    fs.writeFileSync(path.join(esm, "tsconfig.json"), "{}\n");
    const typed = path.join(esm, "lint.config.ts");
    fs.writeFileSync(
      typed,
      `export default { plugins: { demo: { source: ${JSON.stringify(first)} } } };\n`,
    );
    assert.deepEqual(load(esm, typed), [{ name: "demo", source: first }]);
    assert.equal(fs.readFileSync(modules, "utf8"), "ESNext\n");

    const cjs = path.join(root, "cjs");
    const contributor = path.join(cjs, "node_modules", "contributor");
    const rootVendor = path.join(cjs, "vendor", "root");
    const subVendor = path.join(cjs, "vendor", "sub");
    for (const directory of [
      path.join(contributor, "sub"),
      rootVendor,
      subVendor,
    ])
      fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(cjs, "package.json"), "{}\n");
    fs.writeFileSync(path.join(cjs, "tsconfig.json"), "{}\n");
    // The package root and a subpath directory each name a `main` outside the
    // package, in a directory nothing else records.
    fs.writeFileSync(
      path.join(contributor, "package.json"),
      `${bom}{"main":"../../vendor/root/entry.cjs"}\n`,
    );
    fs.writeFileSync(
      path.join(contributor, "sub", "package.json"),
      `${bom}{"main":"../../../vendor/sub/entry.cjs"}\n`,
    );
    for (const directory of [contributor, path.join(contributor, "sub")])
      fs.writeFileSync(
        path.join(directory, "index.js"),
        `module.exports = { source: ${JSON.stringify(first)} };\n`,
      );
    const config = path.join(cjs, "lint.config.cjs");
    fs.writeFileSync(
      config,
      'module.exports = { plugins: { root: require("contributor"), sub: require("contributor/sub") } };\n',
    );
    const contributors = (rootSource: string, subSource: string) => [
      { name: "root", source: rootSource },
      { name: "sub", source: subSource },
    ];
    const before = launches();
    assert.deepEqual(load(cjs, config), contributors(first, first));
    assert.deepEqual(load(cjs, config), contributors(first, first));
    assert.equal(
      launches(),
      before + 1,
      "an unchanged config was evaluated again",
    );
    fs.writeFileSync(
      path.join(rootVendor, "entry.cjs"),
      `module.exports = { source: ${JSON.stringify(second)} };\n`,
    );
    assert.deepEqual(load(cjs, config), contributors(second, first));
    assert.equal(
      launches(),
      before + 2,
      "the created root main was not an input",
    );
    fs.writeFileSync(
      path.join(subVendor, "entry.cjs"),
      `module.exports = { source: ${JSON.stringify(second)} };\n`,
    );
    assert.deepEqual(load(cjs, config), contributors(second, second));
    assert.equal(
      launches(),
      before + 3,
      "the created subpath main was not an input",
    );
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
}
