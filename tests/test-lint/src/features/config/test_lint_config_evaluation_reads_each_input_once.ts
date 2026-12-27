import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { LintConfigCase } from "../internal/LintConfigCase";

/**
 * Verifies that a config evaluation reads an input once however many
 * resolutions name it, and once more at its end (samchon/ttsc#2870).
 *
 * The modules of a package share its directory, its manifest and every
 * installation above it. Each resolution read all of them twice again, so a
 * config that imports a large package listed the same directories for each
 * module of it.
 *
 * 1. Resolve a package and two of its modules, and repeat both kinds of request.
 *    Require each new module to add one read and a repeated one none.
 * 2. Create a file in the package's directory and take it away again. Resolve a
 *    module once more, then end the evaluation.
 * 3. Require the directory to prove nothing, and the files in it to stand.
 * 4. Probe a directory in place of a manifest, then replace it during a load.
 *
 * @evidence contracts/testing.md#behavioral-verification Drives the resolve hook an evaluation registers with authored answers, and reads the records it hands to its caller.
 * @evidence contracts/testing.md#independent-expectations The authored tree says which file is new in a request. An optional non-file has the missing digest and retains its real path.
 * @evidence contracts/testing.md#distinguishing-cases New and repeated requests differ. A passing entry changes a directory's time alone. A new manifest changes a skipped candidate into a file.
 * @evidence contracts/testing.md#execution-ownership Runs in the test process over a tree of its own, imports nothing from it and starts nothing.
 */
export function test_lint_config_evaluation_reads_each_input_once(): void {
  const root = LintConfigCase.tree({
    "package.json": "{}\n",
    "lint.config.cjs": "",
    "node_modules/dep/package.json": '{"name":"dep"}\n',
    "node_modules/dep/index.js": "",
    "node_modules/dep/first.js": "",
    "node_modules/dep/second.js": "",
  });
  const at = (relative: string): string => path.join(root, relative);
  const config = at("lint.config.cjs");
  const directory = at("node_modules/dep");
  const index = path.join(directory, "index.js");
  const graph = LintConfigCase.graph(config);
  const resolve = (specifier: string, parent: string, file: string): number => {
    const before = graph.reads;
    graph.resolve(
      specifier,
      {
        conditions: ["node", "require"],
        parentURL: pathToFileURL(parent).href,
      },
      () => ({ url: pathToFileURL(file).href }),
    );
    return graph.reads - before;
  };

  assert.ok(resolve("dep", config, index) > 1, "a package needs its directory");
  for (const [name, reads] of [
    ["first", 1],
    ["second", 1],
    ["first", 0],
  ] as const)
    assert.equal(
      resolve(`./${name}.js`, index, path.join(directory, `${name}.js`)),
      reads,
      name,
    );
  assert.equal(resolve("dep", config, index), 0, "the package again");

  const passing = path.join(directory, "passing.js");
  fs.writeFileSync(passing, "");
  fs.rmSync(passing);
  // The clock of a file system can stand still over both changes.
  fs.utimesSync(directory, 1, 1);
  assert.equal(resolve("dep", config, index), 0, "a moved directory");

  const records = new Map(
    graph
      .finalizeDependencies()
      .map((dependency) => [
        `${dependency.kind} ${path.relative(root, dependency.path)}`,
        [dependency.identityStable, dependency.digest !== ""],
      ]),
  );
  const relative = path.join("node_modules", "dep");
  assert.deepEqual(records.get(`directory ${relative}`), [false, false]);
  for (const name of ["index.js", "first.js", "second.js", "package.json"])
    assert.deepEqual(
      records.get(`file ${path.join(relative, name)}`),
      [true, true],
      name,
    );

  const child = at("child/lint.config.cjs");
  const manifest = at("child/package.json");
  fs.mkdirSync(manifest, { recursive: true });
  fs.writeFileSync(child, "");
  const probe = (graph: LintConfigCase.IGraph) =>
    graph.finalizeDependencies().find((record) => record.path === manifest);
  const stable = probe(LintConfigCase.graph(child));
  assert.equal(stable?.kind, "optional-file");
  assert.equal(stable?.digest, LintConfigCase.sha256("missing\0"));
  assert.equal(stable?.realpath, fs.realpathSync.native(manifest));
  assert.equal(stable?.identityStable, true);
  assert.equal(stable?.scope, "watch");
  const changing = LintConfigCase.graph(child);
  fs.rmdirSync(manifest);
  fs.writeFileSync(manifest, "{}");
  const moved = probe(changing);
  assert.equal(moved?.identityStable, false);
  assert.equal(moved?.digest, "");
  assert.equal(probe(LintConfigCase.graph(child))?.kind, "file");
}
