import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { systemTempOutsideProject } from "ttsc/internal/system-temp";

import { TestProject } from "../../../../utils/src/TestProject";
import { TestLintPlugin } from "../internal/TestLintPlugin";

/**
 * Verifies that the JS factory's evaluated-config cache keeps working when no
 * system temporary directory qualifies.
 *
 * Every system candidate inside a project turned the cache off, so each lint
 * run evaluated a script config again. The selector now ends with the
 * installation's `node_modules/.cache/ttsc/temp`, the directory the Go host's
 * cache also falls back to. A test cannot disqualify the real account temp
 * directory, so the selector's system candidates are withheld for the call and
 * only its real installation candidate remains.
 *
 * 1. Evaluate a script config once and find its entry below
 *    `node_modules/.cache/ttsc/temp/ttsc-lint-config-cache`.
 * 2. Load it again and observe no second evaluation.
 * 3. With a linked `node_modules/.cache`, evaluate on every load and write nothing
 *    through the link.
 *
 * @evidence contracts/testing.md#behavioral-verification Runs the actual factory with a counting Node launcher and asserts the written cache entry, the reuse and the refusal through the launch count.
 * @evidence contracts/testing.md#independent-expectations The documented `node_modules/.cache/ttsc/temp/ttsc-lint-config-cache` layout and the launcher's own count define every expectation.
 * @evidence contracts/testing.md#distinguishing-cases A first evaluation that writes, an unchanged load that reuses, and a linked `.cache` that refuses the cache. A qualified system temporary directory is owned by test_lint_config_descriptor_extractor_inherits_contributors.
 * @evidence contracts/testing.md#execution-ownership A source unit that runs the factory in-process with a Node launcher child per evaluation; it restores the selector and the environment before removing its tree.
 */
export function test_lint_config_cache_falls_back_to_the_installation_temp(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-lint-installation-cache-"),
  );
  const previous = {
    TTSC_TTSX_BINARY: process.env.TTSC_TTSX_BINARY,
    TTSC_LINT_DISABLE_CONFIG_CACHE: process.env.TTSC_LINT_DISABLE_CONFIG_CACHE,
  };
  const selector = systemTempOutsideProject as {
    candidates: typeof systemTempOutsideProject.candidates;
  };
  const original = selector.candidates;
  // Withhold every system candidate, so the selector's own installation
  // candidate is the only one left.
  selector.candidates = function* (projectRoot: string) {
    const own = systemTempOutsideProject.installationTemp(projectRoot);
    if (own !== undefined) yield { spelling: own, directory: own };
  };
  const links: string[] = [];
  try {
    const counter = path.join(root, "launches.txt");
    const launcher = path.join(root, "node-evaluator.mjs");
    fs.writeFileSync(
      launcher,
      [
        'import fs from "node:fs";',
        'import { pathToFileURL } from "node:url";',
        `fs.appendFileSync(${JSON.stringify(counter)}, "run\\n");`,
        "await import(pathToFileURL(process.argv.at(-1)).href);",
      ].join("\n"),
    );
    process.env.TTSC_TTSX_BINARY = launcher;
    delete process.env.TTSC_LINT_DISABLE_CONFIG_CACHE;
    const launches = (): number =>
      fs.existsSync(counter)
        ? fs.readFileSync(counter, "utf8").split("\n").length - 1
        : 0;
    const load = (project: string): void => {
      const config = path.join(project, "lint.config.mjs");
      const factory = TestLintPlugin.loadFactory();
      const result = factory({
        ...TestLintPlugin.factoryContext({
          transform: "@ttsc/lint",
          configFile: config,
        }),
        cwd: project,
        pluginConfigDir: project,
        projectRoot: project,
        tsconfig: path.join(project, "tsconfig.json"),
      });
      assert.deepEqual(result.contributors, [
        { name: "demo", source: path.join(project, "source") },
      ]);
    };
    const project = (name: string): string => {
      const directory = path.join(root, name);
      fs.mkdirSync(path.join(directory, "node_modules"), { recursive: true });
      fs.mkdirSync(path.join(directory, "source"));
      fs.writeFileSync(path.join(directory, "tsconfig.json"), "{}\n");
      fs.writeFileSync(
        path.join(directory, "plugin.cjs"),
        `module.exports = { source: ${JSON.stringify(path.join(directory, "source"))} };\n`,
      );
      fs.writeFileSync(
        path.join(directory, "lint.config.mjs"),
        'export default { plugins: { demo: "./plugin.cjs" } };\n',
      );
      return directory;
    };

    const installed = project("installed");
    const cache = path.join(
      installed,
      "node_modules",
      ".cache",
      "ttsc",
      "temp",
      "ttsc-lint-config-cache",
    );
    load(installed);
    assert.equal(launches(), 1);
    assert.ok(
      fs.readdirSync(cache).some((name) => name.endsWith(".json")),
      "the evaluation was not cached below the installation",
    );
    load(installed);
    assert.equal(launches(), 1, "an unchanged config was evaluated again");

    const linked = project("linked");
    const target = path.join(root, "target");
    fs.mkdirSync(target);
    const link = path.join(linked, "node_modules", ".cache");
    fs.symlinkSync(target, link, "junction");
    links.push(link);
    load(linked);
    load(linked);
    assert.equal(launches(), 3, "a linked .cache supplied a cache");
    assert.deepEqual(fs.readdirSync(target), []);
  } finally {
    selector.candidates = original;
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    for (const link of links) {
      if (process.platform === "win32") fs.rmdirSync(link);
      else fs.unlinkSync(link);
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
}
