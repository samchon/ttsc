import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Verifies the migration gate requires an ordered invocation and outcome.
 *
 * A successful result by itself cannot attest that the named invocation ran.
 *
 * 1. Feed the normal gate command one valid receipt pair for each ledger entry
 *    outside the suspended graph units, and require those to be reported
 *    suspended.
 * 2. Reverse a Go pair and a TypeScript pair, detach one result, repeat another
 *    result's starting sequence number and run one suspended unit.
 * 3. Require the gate to preserve every failed verdict and certify the ledger.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual CI verifier process reads private Go and TypeScript receipt fixtures and writes its normal report. The test observes that process's verdict and the report failures.
 * @evidence contracts/testing.md#independent-expectations The ledger supplies identities required to reach the verifier. Authored event sequences and invocation IDs establish what was ordered or detached independently of the verifier.
 * @evidence contracts/testing.md#distinguishing-cases An ordinary run and pass pair, reverse order in both languages, an unrelated TypeScript invocation and sequence reuse produce distinct verdicts. The successful report identifies the exact supplied ledger bytes.
 * @evidence contracts/testing.md#execution-ownership The ordinary test-ttsc runner owns this case. A Node child isolates the verifier's command exit and reads only private observation fixtures and Git checkout metadata.
 */
export function test_unit_transfer_gate_requires_ordered_receipts(): void {
  const root = TestProject.tmpdir("ttsc-unit-transfer-gate-");
  const repository = fileURLToPath(new URL("../../../../../", import.meta.url));
  const bytes = fs.readFileSync(
    path.join(repository, "tests/test-e2e/migration/unit-transfers.json"),
  );
  const ledger = JSON.parse(bytes.toString("utf8")) as {
    go: Record<string, string[]>;
    typescript: string[];
  };
  const [firstGo] = Object.entries(ledger.go);
  // The graph units wait for samchon/typia#2572 outside the unit run, so the
  // gate reports them suspended and refuses one that ran.
  const isSuspended = (file: string) => file.startsWith("tests/test-graph/");
  const active = ledger.typescript.filter((file) => !isSuspended(file));
  const suspended = ledger.typescript.filter(isSuspended);
  const [reversed, detached, repeatedSequence] = active;
  const ranWhileSuspended = suspended[0];
  assert.ok(
    firstGo?.[1][0] &&
      reversed &&
      detached &&
      repeatedSequence &&
      ranWhileSuspended,
  );
  const trace = "test-unit-traces/123-authored.jsonl";
  const report = path.join(root, "test-unit-transfers.json");
  const jsonl = (rows: object[]) =>
    rows.map((row) => JSON.stringify(row)).join("\n") + "\n";
  const write = (invalid: boolean): void => {
    const goRows = (target: string) =>
      Object.entries(ledger.go).flatMap(([pkg, names]) =>
        names.flatMap((name) => {
          const identity = {
            Package: `github.com/samchon/ttsc/packages/${pkg}`,
            Test: name,
          };
          const pair = [
            { ...identity, Action: "run" },
            { ...identity, Action: "pass" },
          ];
          return invalid &&
            target === "7.1" &&
            pkg === firstGo[0] &&
            name === firstGo[1][0]
            ? pair.reverse()
            : pair;
        }),
      );
    const ran = invalid ? [...active, ranWhileSuspended] : active;
    const tsRows = ran.flatMap((file, index) => {
      const data = {
        file: path.join(repository, file),
        name: path.basename(file, ".ts"),
      };
      const invocation = `authored:${index + 1}`;
      const pair = [
        { event: "test-invocation", invocation, data },
        {
          event: "test-result",
          invocation:
            invalid && file === detached ? "authored:9999" : invocation,
          data: { ...data, outcome: "returned" },
        },
      ];
      return invalid && file === reversed ? pair.reverse() : pair;
    });
    TestProject.writeFiles(root, {
      "go-7.1.jsonl": jsonl(goRows("7.1")),
      [trace]: jsonl(
        tsRows.map((row, index) => ({
          schema: 1,
          instance: "authored",
          writerPid: 123,
          sequence:
            invalid &&
            row.event === "test-result" &&
            row.data.file === path.join(repository, repeatedSequence)
              ? index
              : index + 1,
          ...row,
        })),
      ),
    });
  };
  const run = () => {
    const result = spawnSync(
      process.execPath,
      [
        path.join(
          repository,
          ".github/workflows/scripts/verify-test-transfers.mjs",
        ),
      ],
      { encoding: "utf8", env: { ...process.env, RUNNER_TEMP: root } },
    );
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    return result;
  };

  write(false);
  const valid = run();
  assert.equal(valid.status, 0, valid.stderr);
  const certified = JSON.parse(fs.readFileSync(report, "utf8")) as {
    ledger: string;
    typescript: Record<string, { suspended?: string }>;
  };
  assert.equal(
    certified.ledger,
    createHash("sha256").update(bytes).digest("hex"),
  );
  assert.deepEqual(
    suspended.filter(
      (file) => typeof certified.typescript[file]?.suspended !== "string",
    ),
    [],
  );

  write(true);
  const invalid = run();
  assert.equal(invalid.status, 1, invalid.stderr);
  const { failures } = JSON.parse(fs.readFileSync(report, "utf8")) as {
    failures: string[];
  };
  const missing = [
    `Go 7.1 github.com/samchon/ttsc/packages/${firstGo[0]}/${firstGo[1][0]}:`,
    `${reversed}:`,
    `${detached}:`,
    `${repeatedSequence}:`,
    `${ranWhileSuspended}: ran while suspended`,
  ].filter((prefix) => !failures.some((failure) => failure.startsWith(prefix)));
  assert.deepEqual(missing, [], JSON.stringify(failures));
  assert.equal(failures.length, 5, JSON.stringify(failures));
}
