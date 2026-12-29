import assert from "node:assert/strict";
import fs from "node:fs";
import { Session } from "node:inspector/promises";
import path from "node:path";
import { isMainThread } from "node:worker_threads";

import { JoiningSourceScan } from "../../../../../packages/ttsc/src/compiler/internal/build/JoiningSourceScan";
import { SourceImports } from "../../../../../packages/ttsc/src/compiler/internal/input/SourceImports";
import { SilentImportScan } from "../../../../../packages/ttsc/src/launcher/internal/watch/SilentImportScan";
import { TestProject } from "../../../../utils/src/TestProject";
import { runCoverageCase } from "../../../../utils/src/internal/runCoverageCase";

/**
 * Verifies that a word in prose cannot hide a later import from either scan.
 * Its apparent comment or name can extend past the real word (#3318).
 *
 * 1. Put a comment marker before a new side effect and check both scans.
 * 2. Read past an apparent quoted name and into a template substitution.
 * 3. Overlap many candidates at one terminator, at successive terminators and at
 *    the end of a source with no terminator.
 * 4. Count the work when each comment could start another scan of the rest.
 *
 * @evidence contracts/testing.md#behavioral-verification Both consumers read the edited member and repeat the scan with unchanged inputs.
 * @evidence contracts/testing.md#independent-expectations The target is absent from the membership. Each repeated comment has two possible openers and one shared end.
 * @evidence contracts/testing.md#distinguishing-cases Quotes, comments and templates contain misleading words. Real names follow line and block markers, including a star shared with an apparent closer.
 * @evidence contracts/testing.md#execution-ownership The unit owns its source and disconnects its in-process inspector in finally.
 */
export async function test_source_imports_after_prose(): Promise<void> {
  if (isMainThread) return runCoverageCase(import.meta.url);
  const root = TestProject.tmpdir("ttsc-prose-");
  const file = path.join(root, "main.ts");
  const target = path.join(root, "new");
  const files = new Map([[file, file]]);
  const change = { changed: [file], complete: true } as const;
  for (const text of [
    'const prefix = "import //"; import "./new";',
    '/* import // */ import "./new";',
    '/* note\n  // */ import "./new";',
    'const note = `first\n//`; import "./new";',
    "const note = 'require( //'; import './new';",
    'const note = `from /*`; import "./new"; /* later */',
    'const note = "import /*"; import /*/ note */ "./new";',
    'const note = "import //"; import\n// next\n"./new";',
  ]) {
    const joining = new JoiningSourceScan();
    const silent = new SilentImportScan();
    const read = (version: string): string =>
      silent.read(
        files,
        () => version,
        () => false,
      );
    fs.writeFileSync(file, "export {};");
    assert.equal(joining.joins(change, [file]), false);
    assert.equal(read("before"), "");
    fs.writeFileSync(file, text);
    const { effects, bindings } = SourceImports.read(file);
    assert.deepEqual(effects, [target], "prose hid a side-effect import");
    assert.deepEqual(bindings, [], text);
    assert.equal(joining.joins(change, [file]), true, text);
    assert.equal(joining.joins(change, [file]), false, text);
    assert.equal(read("after"), target, text);
    assert.equal(read("after"), target, text);
  }

  // A conservative reader may also see a name between two closing quotes.
  fs.writeFileSync(file, 'const note = "import"; import "./new";');
  assert.ok(SourceImports.read(file).effects.includes(target));
  fs.writeFileSync(file, 'const note = `from /* ${import("./new")} */`;');
  assert.deepEqual(SourceImports.read(file).bindings, [target]);
  fs.writeFileSync(file, 'const note = `first\n// ${import("./new")}`;');
  assert.deepEqual(SourceImports.read(file).bindings, [target]);
  fs.writeFileSync(file, 'import /* from */ (/* import */ "./new");');
  assert.deepEqual(SourceImports.read(file).bindings, [target]);

  for (const text of [
    `const note = "${"import // ".repeat(10_000)}"; import "./new";`,
    `const note = "${"import /* ".repeat(10_000)}"; import "./new";`,
    `import ${"/* import /* ".repeat(10_000)} */ "./new";`,
  ]) {
    fs.writeFileSync(file, text);
    assert.deepEqual(SourceImports.read(file).effects, [target]);
  }

  const count = 10_000;
  fs.writeFileSync(file, `import ${"/* import /* */".repeat(count)} "./new";`);
  const session = new Session();
  session.connect();
  try {
    await session.post("Profiler.enable");
    await session.post("Profiler.startPreciseCoverage", {
      callCount: true,
      detailed: false,
    });
    await session.post("Profiler.takePreciseCoverage");
    assert.deepEqual(SourceImports.read(file).effects, [target]);
    const { result } = await session.post("Profiler.takePreciseCoverage");
    const steps = result
      .filter(({ url }) => url.endsWith("/skipComments.ts"))
      .flatMap(({ functions }) => functions)
      .filter(({ functionName }) => functionName === "endOf")
      .reduce((sum, { ranges }) => sum + ranges[0]!.count, 0);
    // At most one whitespace scan per opener and one after each shared end.
    assert.ok(steps > 0 && steps <= 3 * count, `${steps} steps`);
    await session.post("Profiler.stopPreciseCoverage");
  } finally {
    session.disconnect();
  }
}
