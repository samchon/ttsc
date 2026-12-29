import assert from "node:assert/strict";
import { Session } from "node:inspector/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import vm from "node:vm";
import { isMainThread } from "node:worker_threads";

import { measureScriptCoverage } from "../../../../../config/measureScriptCoverage";
import { TestProject } from "../../../../utils/src/TestProject";
import { runCoverageCase } from "../../../../utils/src/internal/runCoverageCase";

/**
 * Verifies the unit coverage counts exactly the statements that no run
 * executed, because a gate that misses one lets untested code pass.
 *
 * 1. Run one source twice with different branches, as two workers do, and take
 *    V8's own report.
 * 2. Compare the statements that neither run reached, by their lines in the
 *    authored source. A second source that nothing ran misses all of them.
 * 3. Report a run of the same file in another form, and one without block counts:
 *    neither proves a statement.
 * 4. Measure a CommonJS module that nothing loads. Of its lines only the one that
 *    was neither an import, a re-export nor added by the compiler counts.
 *
 * @evidence contracts/testing.md#behavioral-verification V8 runs the source and reports it, and the measurement of the unit runner reads that report.
 * @evidence contracts/testing.md#independent-expectations The statements and their lines are counted by hand from the text. The source map moves each line by ten.
 * @evidence contracts/testing.md#distinguishing-cases A branch taken by one run, a function never called with and without a block, a method, code after a return, declarations, a source nothing loads, another compiled form, a report without blocks, and what the compiler makes of imports, re-exports and the module itself.
 * @evidence contracts/testing.md#execution-ownership An in-process unit in a thread of its own, which owns and ends its count.
 */
export async function test_script_coverage_counts_statements_no_run_executed(): Promise<void> {
  if (isMainThread) return runCoverageCase(import.meta.url);

  const lines = [
    "function pick(flag) {",
    "  if (flag) {",
    "    return 1;",
    "  }",
    "  return 2;",
    "}",
    "const unused = (value) => value.name;",
    "const late = () => {",
    '  throw new Error("late");',
    "};",
    "class Shape {",
    "  area() { return 0; }",
    "}",
    "pick(asked);",
  ];
  // Line 1 comes from line 11, and each later one from the next line.
  const text = compiled(lines, `AAUA${";AACA".repeat(lines.length - 1)}`);
  const root = TestProject.tmpdir("ttsc-unit-coverage-");
  const ran = path.join(root, "ran.ts");
  const idle = path.join(root, "idle.ts");
  const sources = [
    { owner: "packages/ran", file: "ran.ts", location: ran, text },
    { owner: "packages/idle", file: "idle.ts", location: idle, text },
  ];

  const session = new Session();
  session.connect();
  let result;
  try {
    await session.post("Profiler.enable");
    await session.post("Profiler.startPreciseCoverage", {
      callCount: true,
      detailed: true,
    });
    // The CommonJS loader compiles a module in this way.
    for (const asked of [true, false])
      vm.compileFunction(text, ["asked"], { filename: ran })(asked);
    ({ result } = await session.post("Profiler.takePreciseCoverage"));
  } finally {
    session.disconnect();
  }

  const { packages, foreign } = measureScriptCoverage(sources, [result]);
  assert.equal(foreign, 0);
  const places = (file: string, ...numbers: number[]) =>
    numbers.map((line) => ({ file, line, statements: 1 }));
  assert.deepEqual(packages, {
    "packages/ran": {
      statements: 9,
      missed: places("ran.ts", 17, 19, 22),
    },
    "packages/idle": {
      statements: 9,
      missed: places("idle.ts", 12, 13, 15, 17, 17, 18, 19, 22, 24),
    },
  });

  const whole = (endOffset: number, isBlockCoverage: boolean) => ({
    url: pathToFileURL(idle).href,
    functions: [
      { ranges: [{ startOffset: 0, endOffset, count: 1 }], isBlockCoverage },
    ],
  });
  const other = measureScriptCoverage(sources.slice(1), [
    [whole(text.length + 1, true)],
    [whole(text.length, false)],
  ]);
  assert.equal(other.foreign, 1);
  assert.equal(other.packages["packages/idle"]!.missed.length, 9);

  // The first two lines have no place in the source, as TypeScript emits them.
  const links = compiled(
    [
      '"use strict";',
      'Object.defineProperty(exports, "__esModule", { value: true });',
      'const fs_1 = __importDefault(require("node:fs"));',
      'require("./effect");',
      'Object.defineProperty(exports, "x", { enumerable: true, get: function () { return x_1.x; } });',
      "exports.value = fs_1.default;",
    ],
    ";;AAAA;AACA;AACA;AACA",
  );
  assert.deepEqual(
    measureScriptCoverage(
      [
        {
          owner: "packages/links",
          file: "links.ts",
          location: idle,
          text: links,
        },
      ],
      [],
    ).packages,
    { "packages/links": { statements: 1, missed: places("links.ts", 4) } },
  );
}

/** A compiled text with the inline source map that the unit loader adds. */
function compiled(lines: readonly string[], mappings: string): string {
  const map = { version: 3, sources: ["source.ts"], names: [], mappings };
  const encoded = Buffer.from(JSON.stringify(map)).toString("base64");
  return `${lines.join("\n")}\n//# sourceMappingURL=data:application/json;base64,${encoded}`;
}
