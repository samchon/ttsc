import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { runNativeCheckWithObservations } from "../../../../../packages/ttsc/src/compiler/internal/runNativeCheckWithObservations";
import type { TtscBuildResult } from "../../../../../packages/ttsc/src/structures/internal/TtscBuildResult";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that a host is asked for a report only under a verb and capability
 * that promise one, because an unknown flag ends an older host and a report of
 * a writing command would prove files that it has changed.
 *
 * 1. Run the writing verbs and a check without the capability. The host gets no
 *    argument and its result comes back as the same object.
 * 2. Let a build report nothing, a broken text, an empty graph and a whole one.
 *    Its result stays, and only the whole graph leaves it complete.
 * 3. Let a check report the same. Its status and text stay with a partial report,
 *    and a passed check without a readable one is refused.
 * 4. Interrupt a check before it reports.
 *
 * @evidence contracts/testing.md#behavioral-verification The production adapter chooses the flag and reads the file that it named; the case stands for the host.
 * @evidence contracts/testing.md#independent-expectations Verbs, flags, statuses and texts are literals of the protocol between the launcher and a host.
 * @evidence contracts/testing.md#distinguishing-cases One capable plugin serves writing verbs and a check, so the verb alone separates them. The same text costs a build its proof and a check its result.
 * @evidence contracts/testing.md#execution-ownership In-process file operations below one temporary project; no host starts. Foreign and damaged reports belong to test_native_check_report_is_read_only_from_its_own_directory.
 */
export function test_only_a_verb_that_declared_a_report_is_asked_for_one(): void {
  const root = TestProject.tmpdir("ttsc-asked-report-");
  const capable = {
    capabilities: { checkObservations: true, emitObservations: true },
  } as const;
  const passed: TtscBuildResult = {
    diagnostics: [],
    processCompletedNormally: true,
    status: 0,
    stderr: "a warning",
    stdout: "an output",
  };
  const graph = {
    edges: { "src/main.ts": [] },
    inputObservations: { "src/main.ts": { fileExists: true } },
  };
  const report = (own: object): string =>
    JSON.stringify({
      hostInputs: [],
      hostInputHashes: {},
      hostInputRealpaths: {},
      ...own,
    });
  /** Answer one command that has to be asked with `flag` and nothing else. */
  const run = (
    command: "build" | "check",
    text: string | undefined,
    result: TtscBuildResult = passed,
  ): TtscBuildResult => {
    const asked: (readonly string[])[] = [];
    const answer = runNativeCheckWithObservations(
      capable,
      (extra) => {
        asked.push(extra);
        const file = extra[0]!.slice(extra[0]!.indexOf("=") + 1);
        assert.ok(path.isAbsolute(file));
        if (text !== undefined) fs.writeFileSync(file, text);
        return result;
      },
      command,
      root,
    );
    assert.deepEqual(
      asked.map((extra) => extra.map((flag) => flag.split("=")[0])),
      [
        [
          command === "build"
            ? "--emit-observations-json"
            : "--check-observations-json",
        ],
      ],
      "one command with one flag",
    );
    return answer;
  };
  const ledger = new TestFailureLedger();

  // 1. Nothing is asked.
  for (const [name, plugin, command] of [
    ["a fix", capable, "fix"],
    ["a format", capable, "format"],
    ["a check that declares nothing", { capabilities: {} }, "check"],
    [
      "a build that declares a check report",
      { capabilities: { checkObservations: true } },
      "build",
    ],
  ] as const)
    ledger.row(name, () => {
      const asked: (readonly string[])[] = [];
      const result = runNativeCheckWithObservations(
        plugin,
        (extra) => {
          asked.push(extra);
          return passed;
        },
        command,
        root,
      );
      assert.deepEqual(asked, [[]]);
      assert.equal(result, passed);
      assert.equal("graph" in result, false);
    });

  // 2. A build loses its proof and nothing else.
  for (const [name, text, complete] of [
    ["no report", undefined, false],
    ["a broken text", "{", false],
    [
      "an empty graph",
      report({ graph: { edges: {}, inputObservations: {} } }),
      false,
    ],
    ["a whole graph", report({ graph }), true],
  ] as const)
    ledger.row(`a build with ${name}`, () => {
      const result = run("build", text);
      assert.equal(result.status, 0);
      assert.equal(result.stdout, "an output");
      assert.equal(result.stderr, "a warning");
      assert.equal(result.observationsComplete, complete ? undefined : false);
    });

  // 3. A check keeps what its host said.
  for (const status of [0, 2])
    ledger.row(`a check of status ${status} with a partial report`, () => {
      const text = report({ observationsComplete: false });
      const result = run("check", text, { ...passed, status });
      assert.equal(result.status, status);
      assert.equal(result.stdout, "an output");
      assert.equal(result.stderr, "a warning");
      assert.equal(result.observationsComplete, false);
    });
  ledger.row("a check with a whole graph", () => {
    const result = run("check", report({ graph }));
    assert.deepEqual(result.graph?.edges, { "src/main.ts": [] });
    assert.equal(result.observationsComplete, undefined);
  });
  ledger.row("a check with a broken text", () =>
    assert.throws(
      () => run("check", "{"),
      /invalid check observation metadata/,
    ),
  );
  ledger.row("a check with no report", () =>
    assert.throws(
      () => run("check", undefined),
      /check observation metadata is unavailable/,
    ),
  );

  // 4. An interrupted host owes no report.
  ledger.row("an interrupted check", () => {
    const result = run("check", undefined, {
      ...passed,
      processCompletedNormally: false,
      status: 2,
    });
    assert.equal(result.status, 2);
    assert.equal(result.observationsComplete, false);
  });
  ledger.throwIfFailed("A host was asked for a wrong report");
}
