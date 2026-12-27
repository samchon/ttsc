import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { ParsedTexts } from "../../../../../packages/ttsc/src/internal/ParsedTexts";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a refused configuration read never reaches the grammar (#3183).
 *
 * 1. Refuse the first observation even though the path is readable.
 * 2. Require an error identifying the input and no parse or fallback.
 * 3. Replace the file and verify a successful retry is shared.
 *
 * @evidence contracts/testing.md#behavioral-verification A controlled observation refuses a real file in the production parser. The grammar counts all invocations.
 * @evidence contracts/testing.md#independent-expectations Only the second observation admits bytes. The caller therefore sees the second text once and reuses that value.
 * @evidence contracts/testing.md#distinguishing-cases Reopening the path would parse the first text. Caching the refusal would prevent recovery.
 * @evidence contracts/testing.md#execution-ownership All reads and writes use one test-owned file. The unit opens no pipe and replaces no filesystem methods.
 */
export function test_parsed_texts_respects_refused_reads(): void {
  const file = path.join(TestProject.tmpdir("ttsc-refused-"), "config.json");
  fs.writeFileSync(file, "first");
  let attempts = 0;
  class Reader extends ParsedTexts {
    override bytes(location: string): Buffer | undefined {
      if (++attempts === 1) return undefined;
      return super.bytes(location);
    }
  }
  const reader = new Reader();
  const parsed: string[] = [];
  const grammar = (_location: string, text: string) => {
    parsed.push(text);
    return { text };
  };
  assert.throws(
    () => reader.of(file, grammar),
    (error: unknown) => error instanceof Error && error.message.includes(file),
    "reopened a refused input",
  );
  assert.deepEqual(parsed, []);
  fs.writeFileSync(file, "second");
  const value = reader.of(file, grammar);
  assert.equal(value.text, "second");
  assert.equal(reader.of(file, grammar), value);
  assert.equal(attempts, 2);
  assert.deepEqual(parsed, ["second"]);
}
