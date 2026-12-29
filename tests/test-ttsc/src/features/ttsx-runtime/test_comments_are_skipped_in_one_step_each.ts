import assert from "node:assert/strict";
import { Session } from "node:inspector/promises";
import path from "node:path";
import { isMainThread } from "node:worker_threads";

import { inlineServedSourceMap } from "../../../../../packages/ttsc/src/launcher/internal/inlineServedSourceMap";
import { CommonJsRuntimeSource } from "../../../../../packages/ttsc/src/launcher/internal/runtime/CommonJsRuntimeSource";
import { skipComments } from "../../../../../packages/ttsc/src/launcher/internal/skipComments";
import { runCoverageCase } from "../../../../utils/src/internal/runCoverageCase";

/**
 * Verifies the readers of served JavaScript pass comments in one step each,
 * whatever the comments hold.
 *
 * A regular expression that repeated a line comment inside a group read a
 * banner of slashes in exponentially many ways, so a program that loaded such a
 * module hung. The steps are counted here, since a short banner hides the
 * growth.
 *
 * 1. Skip each form of comment and white space, closed and open.
 * 2. Count the steps of the scan over a long banner and over many comments.
 * 3. Give a module with long banners to every reader that looks past comments.
 *
 * @evidence contracts/testing.md#behavioral-verification The production scan and the three readers built on it run over authored text.
 * @evidence contracts/testing.md#independent-expectations Every index is counted by hand, and the steps follow from the number of comments, not from the length of the text.
 * @evidence contracts/testing.md#distinguishing-cases Line, block, empty, nested-looking and unclosed comments, each line terminator, a start inside the text, and a banner before a directive, behind a map comment and before more code.
 * @evidence contracts/testing.md#execution-ownership An in-process unit; the inspector session ends in finally and no file is written.
 */
export async function test_comments_are_skipped_in_one_step_each(): Promise<void> {
  if (isMainThread) return runCoverageCase(import.meta.url);
  // 1. What is skipped.
  for (const [text, from, end] of [
    ["", 0, 0],
    [" \n\t\ufeff", 0, 4],
    ["////////x", 0, 9],
    ["// a\nx", 0, 5],
    ["//\u2028x", 0, 3],
    ["//\r\nx", 0, 4],
    ["/* a\n */ x", 0, 9],
    ["/**//***/x", 0, 9],
    ["/* // */x", 0, 8],
    ["// /*\nx", 0, 6],
    ["/*/ x", 0, 0],
    [" /* a", 0, 1],
    ["/ x", 0, 0],
    ["a//b", 1, 4],
    ["a//b", 0, 0],
  ] as const)
    assert.equal(skipComments(text, from), end, JSON.stringify(text));

  // 2. How many steps it takes.
  const banner = "/".repeat(100_000);
  const session = new Session();
  session.connect();
  try {
    await session.post("Profiler.enable");
    await session.post("Profiler.startPreciseCoverage", {
      callCount: true,
      detailed: false,
    });
    // One step passes white space, and one the rest of a line comment.
    for (const [name, text, steps] of [
      ["a banner", banner, 3],
      ["a banner before code", `${banner}\nx`, 3],
      ["many lines", "// a\n".repeat(1_000), 2_001],
      ["many blocks", "/* a */ ".repeat(1_000), 1_001],
    ] as const) {
      await session.post("Profiler.takePreciseCoverage");
      skipComments(text, 0);
      const { result } = await session.post("Profiler.takePreciseCoverage");
      assert.deepEqual(
        result
          .filter(({ url }) => url.endsWith("/skipComments.ts"))
          .flatMap(({ functions }) => functions)
          .filter(({ functionName }) => functionName === "endOf")
          .map(({ ranges }) => ranges[0]!.count),
        [steps],
        name,
      );
    }
    await session.post("Profiler.stopPreciseCoverage");
  } finally {
    session.disconnect();
  }

  // 3. The readers. Text no reader accepts makes a backtracking one try it all.
  const forwards = "f.apply(this, arguments);";
  assert.equal(
    CommonJsRuntimeSource.observable(`${banner}\n${forwards}`),
    true,
  );
  assert.equal(
    CommonJsRuntimeSource.observable(`${banner}\n"use strict";\n${forwards}`),
    false,
  );
  const filename = path.resolve("banner.cjs");
  const directive = "//# sourceMappingURL=missing.map";
  for (const text of [
    `${banner}\nf();\n${directive}\n${banner}`,
    `${banner}\nf();\n${directive}\n${banner}\nf();`,
  ])
    assert.ok(
      CommonJsRuntimeSource.prepare(text, filename).includes(directive),
      "a map that is not inline stays where it is",
    );
  for (const [rest, expected] of [
    [`\n${banner}`, "f();"],
    [`\n/* ${directive}\n${banner}\n*/`, "f();"],
    [`\n/* ${directive} */`, "f();"],
    [`\n${banner}\nf();`, `f();\n${directive}\n${banner}\nf();`],
  ] as const)
    assert.equal(
      inlineServedSourceMap(
        `f();\n${directive}${rest}`,
        filename,
        undefined,
        () => null,
      ),
      expected,
    );
}
