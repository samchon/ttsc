import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";

/**
 * Verifies the migration gate requires an ordered invocation and outcome.
 *
 * A successful result by itself cannot attest that the named invocation ran.
 *
 * 1. Judge one valid receipt pair for each ledger entry, one of them skipped where
 *    the runner expects a skip.
 * 2. Reverse a Go pair and a TypeScript pair, detach one result, repeat another
 *    result's sequence number, skip a case that must run and leave one out.
 * 3. Require a failure for each of them and no other.
 *
 * @evidence contracts/testing.md#behavioral-verification The function the workflow's script reports from reads receipt files in the runners' own layout.
 * @evidence contracts/testing.md#independent-expectations Authored event sequences and invocation IDs establish what was ordered, detached or absent independently of the verifier.
 * @evidence contracts/testing.md#distinguishing-cases An ordinary pair, reverse order in both languages, an unrelated invocation, sequence reuse, an expected and an unexpected skip and an absent case produce distinct verdicts.
 * @evidence contracts/testing.md#execution-ownership An in-process unit over a ledger and receipts it authors; the workflow itself runs the script.
 */
export async function test_unit_transfer_gate_requires_ordered_receipts(): Promise<void> {
  const { verifyTestTransfers } = (await import(
    pathToFileURL(
      path.join(
        TestProject.WORKSPACE_ROOT,
        ".github/workflows/scripts/verify-test-transfers.mjs",
      ),
    ).href
  )) as {
    verifyTestTransfers: (
      root: string,
      expected: { go: Record<string, string[]>; typescript: string[] },
      skips: Record<string, readonly NodeJS.Platform[]>,
    ) => { failures: string[] };
  };
  const names = [
    "absent",
    "detached",
    "ordinary",
    "repeated",
    "reversed",
    "skipped",
    "skips",
  ].map((name) => `test_${name}`);
  const judge = (invalid: boolean): string[] => {
    const root = TestProject.tmpdir("ttsc-unit-transfer-gate-");
    const go = ["TestOrdinary", "TestReversed"].flatMap((name) => {
      const pair = ["run", "pass"].map((Action) => ({
        Package: "github.com/samchon/ttsc/packages/owner",
        Test: name,
        Action,
      }));
      return invalid && name === "TestReversed" ? pair.reverse() : pair;
    });
    const typescript = names.flatMap((name, index) => {
      const broken = (kind: string): boolean =>
        invalid && name === `test_${kind}`;
      if (broken("absent")) return [];
      const data = {
        file: path.join(TestProject.WORKSPACE_ROOT, "tests", `${name}.ts`),
        name,
      };
      const row = {
        schema: 1,
        instance: "authored",
        writerPid: 123,
        invocation: `authored:${index}`,
        sequence: index * 2 + 1,
      };
      const pair = [
        { ...row, event: "test-invocation", data },
        {
          ...row,
          event: "test-result",
          invocation: broken("detached") ? "authored:9999" : row.invocation,
          sequence: row.sequence + (broken("repeated") ? 0 : 1),
          data: {
            ...data,
            outcome:
              name === "test_skips" || broken("skipped")
                ? "skipped"
                : "returned",
          },
        },
      ];
      return broken("reversed") ? pair.reverse() : pair;
    });
    const lines = (rows: object[]): string =>
      rows.map((row) => `${JSON.stringify(row)}\n`).join("");
    TestProject.writeFiles(root, {
      "go-7.1.jsonl": lines(go),
      "test-unit-traces/123-authored.jsonl": lines(typescript),
    });
    return verifyTestTransfers(
      root,
      {
        go: { owner: ["TestOrdinary", "TestReversed"] },
        typescript: names.map((name) => `tests/${name}.ts`),
      },
      { test_skips: [process.platform] },
    ).failures.map((failure) => failure.split(":")[0]!);
  };
  assert.deepEqual(judge(false), []);
  assert.deepEqual(judge(true), [
    "Go 7.1 github.com/samchon/ttsc/packages/owner/TestReversed",
    "tests/test_absent.ts",
    "tests/test_detached.ts",
    "tests/test_repeated.ts",
    "tests/test_reversed.ts",
    "tests/test_skipped.ts",
  ]);

  // A missing trace folder must report failures instead of throwing ENOENT.
  const emptyRoot = TestProject.tmpdir("ttsc-unit-transfer-missing-traces-");
  const missingReport = verifyTestTransfers(
    emptyRoot,
    { go: {}, typescript: ["tests/test_ordinary.ts"] },
    {},
  );
  assert.ok(
    missingReport.failures.some((failure) =>
      failure.startsWith("Missing runner output "),
    ),
    missingReport.failures.join("\n"),
  );
  assert.ok(
    missingReport.failures.some((failure) =>
      failure.startsWith("tests/test_ordinary.ts:"),
    ),
    missingReport.failures.join("\n"),
  );
}
