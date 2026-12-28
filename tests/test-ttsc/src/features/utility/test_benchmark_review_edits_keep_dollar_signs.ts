import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { EvidenceBenchmarkReviewLedger } from "../../../../../benchmarks/evidence/src/EvidenceBenchmarkReviewLedger.ts";
import type { ITtscEvidenceBenchmarkGoalRecord } from "../../../../../benchmarks/evidence/src/structures/ITtscEvidenceBenchmarkGoalRecord.ts";
import type { ITtscEvidenceBenchmarkRunState } from "../../../../../benchmarks/evidence/src/structures/ITtscEvidenceBenchmarkRunState.ts";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a review edit writes the new text as the agent sent it (#3673).
 *
 * 1. Author the files that a backend review covers.
 * 2. Read one whole round through the ledger and finish it with a finding.
 * 3. Replace a line by text with dollar signs and read the file.
 *
 * @evidence contracts/testing.md#behavioral-verification The case calls the tools as the measured agent does and reads the workspace.
 * @evidence contracts/testing.md#independent-expectations The tool promises the edit that its caller wrote, so the file must hold exactly that text.
 * @evidence contracts/testing.md#distinguishing-cases `$&`, `$1`, `$$` and a dollar with a backtick each expand to another text in a replacement string.
 * @evidence contracts/testing.md#execution-ownership The case owns the workspace and the run state, and requests no backend command.
 */
export async function test_benchmark_review_edits_keep_dollar_signs(): Promise<void> {
  const cwd = TestProject.tmpdir("review-");
  const source = "packages/backend/src/controllers/Price.ts";
  for (const file of [
    ".node-version",
    "config/lint.config.ts",
    "config/package.json",
    "config/tsconfig.json",
    "docs/analysis/price.md",
    "package.json",
    "packages/api/lint.config.ts",
    "packages/api/package.json",
    "packages/api/src/structures/IPrice.ts",
    "packages/api/tsconfig.json",
    "packages/backend/.env.example",
    "packages/backend/lint.config.ts",
    "packages/backend/nestia.config.ts",
    "packages/backend/package.json",
    "packages/backend/prisma.config.ts",
    "packages/backend/prisma/schema/price.prisma",
    "packages/backend/test/price.ts",
    "packages/backend/tsconfig.json",
    "pnpm-workspace.yaml",
    source,
  ]) {
    fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
    fs.writeFileSync(path.join(cwd, file), "before\nOLD\nafter\n");
  }

  const state = {} as ITtscEvidenceBenchmarkRunState;
  const goal = {
    index: 0,
    name: "backend-review",
  } as ITtscEvidenceBenchmarkGoalRecord;
  const call = async (tool: string, input: object) => {
    const result = await EvidenceBenchmarkReviewLedger.handle({
      cwd,
      state,
      goal,
      call: { tool, arguments: input, callId: "call", turnId: "turn" },
    });
    assert.ok(result.success, result.contentItems[0]?.text);
  };
  await call("review_start_round", {});
  const round = state.reviewLedgers![0]!.rounds[0]!;
  for (const entry of round.manifest)
    await call("review_read_file", { path: entry.path });
  await call("review_finish_round", {
    result: "findings",
    findings: ["The price has no currency."],
  });

  const newText = "const price = `$${amount}`; // $& $1 $$ $` $'";
  await call("review_edit_file", {
    operation: "replace",
    phase: "correction",
    path: source,
    expectedSha256: round.manifest.find((entry) => entry.path === source)!
      .sha256,
    replacements: [{ oldText: "OLD", newText }],
  });
  assert.equal(
    fs.readFileSync(path.join(cwd, source), "utf8"),
    `before\n${newText}\nafter\n`,
    "the edit expanded the agent's text",
  );
}
