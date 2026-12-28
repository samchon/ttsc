import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { SourcePluginWorkspace } from "../../../../../packages/ttsc/src/plugin/internal/source/SourcePluginWorkspace";
import { collectPluginSourceFiles } from "../../../../../packages/ttsc/src/plugin/internal/source/collectPluginSourceFiles";
import { pluginSourceDigest } from "../../../../../packages/ttsc/src/plugin/internal/source/pluginSourceDigest";
import { takesTtscModuleEntry } from "../../../../../packages/ttsc/src/plugin/internal/source/takesTtscModuleEntry";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a build takes only the Go module of ttsc's own package, and every
 * other source whole.
 *
 * Each cold build copied the package root with its TypeScript, its compiled
 * JavaScript and a second copy of every shim (samchon/ttsc#2604). A directory
 * left out by mistake breaks every host, and one that joins unseen costs every
 * build again.
 *
 * 1. Find the package's Go sources by walking it, and require exactly those and
 *    five named files in the population of the package root. Require the root
 *    and every shim and bridge module as the overlay.
 * 2. Copy the root and require the same files and the same digest.
 * 3. Give a foreign module the same names and require all of its files.
 * 4. Judge each kind of entry below a root that is ttsc's and one that is not.
 *
 * @evidence contracts/testing.md#behavioral-verification The production population, copy and digest run over the real package root and an authored module.
 * @evidence contracts/testing.md#independent-expectations The Go sources come from a separate walk that knows only the Go command's rules for modules, tests and `testdata`; the other files and every verdict are literals.
 * @evidence contracts/testing.md#distinguishing-cases A foreign module with the same names loses nothing, and each refused entry stands beside a taken one of nearly the same name.
 * @evidence contracts/testing.md#execution-ownership One in-process case over a temporary folder; no Go tool runs.
 */
export function test_the_ttsc_overlay_holds_only_its_go_module(): void {
  const ttsc = path.join(TestProject.WORKSPACE_ROOT, "packages", "ttsc");
  const root = TestProject.tmpdir("ttsc-overlay-population-");

  const population = listed(ttsc, collectPluginSourceFiles(ttsc));
  const sources = goSources(ttsc);
  assert.ok(sources.includes("cmd/ttsc/main.go"));
  assert.deepEqual(
    population,
    [
      ...sources,
      "driver/configloader/config_evaluation.cjs",
      "driver/resolutioninputs/recorder.cjs",
      "go.mod",
      "go.sum",
      "internal/pnpm-workspace.cjs",
    ].sort(),
  );

  // A build gets the root beside every shim and bridge module.
  assert.deepEqual(
    listed(ttsc, SourcePluginWorkspace.findTtscOverlayDirs()),
    [
      "",
      ...["bridge", "shim"].flatMap((tree) =>
        fs
          .readdirSync(path.join(ttsc, tree), {
            encoding: "utf8",
            recursive: true,
          })
          .filter((file) => path.basename(file) === "go.mod")
          .map((file) =>
            path.posix.join(tree, ...path.dirname(file).split(path.sep)),
          ),
      ),
    ].sort(),
  );

  const copied = path.join(root, "copied");
  SourcePluginWorkspace.materialize(ttsc, copied);
  assert.deepEqual(
    listed(copied, collectPluginSourceFiles(copied)),
    population,
  );
  assert.equal(pluginSourceDigest(copied), pluginSourceDigest(ttsc));

  const foreign = path.join(root, "foreign");
  const files = [
    "README.md",
    "driver/driver.go",
    "driver/driver_test.go",
    "driver/testdata/data.txt",
    "go.mod",
    "lib/data.js",
    "shim/ast/go.mod",
    "src/data.ts",
  ];
  for (const file of files) {
    fs.mkdirSync(path.dirname(path.join(foreign, file)), { recursive: true });
    fs.writeFileSync(path.join(foreign, file), file);
  }
  assert.deepEqual(listed(foreign, collectPluginSourceFiles(foreign)), files);
  const foreignCopy = path.join(root, "foreign-copy");
  SourcePluginWorkspace.materialize(foreign, foreignCopy);
  assert.deepEqual(
    listed(foreignCopy, collectPluginSourceFiles(foreignCopy)),
    files,
  );

  const own = path.join(root, "own");
  for (const [relative, taken] of [
    ["", true],
    ["go.mod", true],
    ["go.sum", true],
    ["cmd", true],
    ["driver/driver.go", true],
    ["driver/driver_test.go", false],
    ["driver/testdata", false],
    ["driver/testdata.go", true],
    ["internal/graph/src/graph.go", true],
    ["utility/command.go", true],
    ["src", false],
    ["src/driver/index.ts", false],
    ["lib", false],
    ["shim", false],
    ["bridge", false],
    ["scripts", false],
    ["tools", false],
    ["test", false],
    ["drivers", false],
    ["package.json", false],
  ] as const) {
    const native = relative.split("/").join(path.sep);
    assert.equal(takesTtscModuleEntry(own, native, own), taken, relative);
    assert.equal(takesTtscModuleEntry(root, native, own), true, relative);
  }
}

/** The files relative to their root, with slashes, in sorted order. */
function listed(root: string, files: readonly string[]): string[] {
  return files
    .map((file) => path.relative(root, file).split(path.sep).join("/"))
    .sort();
}

/**
 * The Go files of the module at `root` that a build without tests can read. The
 * generators under `scripts` are programs that only this repository runs.
 */
function goSources(root: string, directory = ""): string[] {
  return fs
    .readdirSync(path.join(root, directory), { withFileTypes: true })
    .flatMap((entry) => {
      const relative = path.posix.join(directory, entry.name);
      if (!entry.isDirectory())
        return entry.name.endsWith(".go") && !entry.name.endsWith("_test.go")
          ? [relative]
          : [];
      return ["node_modules", "scripts", "test", "testdata"].includes(
        entry.name,
      ) || fs.existsSync(path.join(root, relative, "go.mod"))
        ? []
        : goSources(root, relative);
    });
}
