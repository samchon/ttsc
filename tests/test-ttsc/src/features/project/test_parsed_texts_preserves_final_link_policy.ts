import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { ParsedTexts } from "../../../../../packages/ttsc/src/internal/ParsedTexts";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies cached reads retain their final link policy (#3184).
 *
 * 1. Request regular files in both orders and require one shared buffer.
 * 2. On POSIX compare a cold refusal with a request after parsing a link.
 * 3. Replace the link with a file and compare the old and new observations.
 *
 * @evidence contracts/testing.md#behavioral-verification The byte reader and parser receive native files and links in a private directory. Both request orders use the public methods.
 * @evidence contracts/testing.md#independent-expectations A regular file qualifies for both policies. Reading a link target cannot establish a guarded read of the original entry.
 * @evidence contracts/testing.md#distinguishing-cases A path-only key accepts a followed link. Consulting only the current disk accepts the replacement for an older observation.
 * @evidence contracts/testing.md#execution-ownership All files and links belong to the unit. No platform or filesystem function is replaced.
 */
export function test_parsed_texts_preserves_final_link_policy(): void {
  const root = TestProject.tmpdir("ttsc-text-links-");
  const file = path.join(root, "source.json");
  fs.writeFileSync(file, "original");
  for (const guarded of [false, true]) {
    const texts = new ParsedTexts();
    const bytes = texts.bytes(file, guarded);
    assert.equal(bytes?.toString(), "original");
    assert.equal(texts.bytes(file, !guarded), bytes);
  }

  if (process.platform !== "win32" && fs.constants.O_NOFOLLOW !== undefined) {
    const link = path.join(root, "alias.json");
    fs.symlinkSync(file, link);
    const cold = new ParsedTexts();
    const refuse = (texts: ParsedTexts) =>
      assert.throws(
        () => texts.bytes(link, true),
        { code: "ELOOP" },
        "accepted a followed link",
      );
    refuse(cold);
    assert.equal(cold.bytes(link)?.toString(), "original");
    refuse(cold);

    const parsed = new ParsedTexts();
    const grammar = (_file: string, text: string) => text;
    assert.equal(parsed.of(link, grammar), "original");
    refuse(parsed);
    fs.unlinkSync(link);
    fs.writeFileSync(link, "replacement");
    refuse(parsed);
    assert.equal(parsed.bytes(link)?.toString(), "original");
    assert.equal(
      new ParsedTexts().bytes(link, true)?.toString(),
      "replacement",
    );
  }
}
