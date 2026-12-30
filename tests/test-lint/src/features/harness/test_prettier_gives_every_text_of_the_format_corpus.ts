import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { type Options, format, version } from "prettier";

import type { PrettierConformanceCase } from "../internal/PrettierConformanceCase";

/**
 * Verifies that Prettier gives the texts which the Go unit
 * `TestFormatPrettierConformance` requires from `@ttsc/lint`.
 *
 * Both read one corpus. A text written from memory would otherwise pass for
 * Prettier's own, and a difference could outlive its reason. The texts judge a
 * new version of Prettier as well, so none is required by its number.
 *
 * 1. Give each source and its options to the installed Prettier.
 * 2. Require the recorded text, and one that a second format keeps.
 * 3. Require another text where the corpus names a difference.
 *
 * @evidence contracts/testing.md#behavioral-verification Prettier formats every source of the corpus under the options of its case, and the whole text decides.
 * @evidence contracts/testing.md#independent-expectations The recorded texts belong to the formatter of `@ttsc/lint`, which another unit runs. This one asks the program it follows.
 * @evidence contracts/testing.md#distinguishing-cases Cases that change, cases that stay and named differences each need an entry, so an emptied corpus fails. A difference that has gone fails as well.
 * @evidence contracts/testing.md#execution-ownership This test-lint unit reads one checked-in file and calls Prettier in process, without configuration files or plugins.
 */
export async function test_prettier_gives_every_text_of_the_format_corpus(): Promise<void> {
  const cases: PrettierConformanceCase[] = JSON.parse(
    fs.readFileSync(
      path.resolve(
        import.meta.dirname,
        "../../../../../packages/lint/test/testdata/prettier-conformance.json",
      ),
      "utf8",
    ),
  );
  const seen = { changed: 0, kept: 0, different: 0 };
  const failures: string[] = [];
  for (const c of cases) {
    const { jsDoc, sortImports, sortExports, ...options } = c.format ?? {};
    const print = (text: string): Promise<string> =>
      format(text, {
        ...(options as Options),
        filepath: `main${c.ext ?? ".ts"}`,
        plugins: [],
      });
    const expected = c.expected ?? c.source;
    const actual = await print(c.source);
    if (c.difference !== undefined) {
      ++seen.different;
      if (actual === expected)
        failures.push(`${c.name}: Prettier no longer differs`);
      continue;
    }
    ++seen[c.expected === undefined ? "kept" : "changed"];
    if (actual !== expected)
      failures.push(
        `${c.rule ?? "format"}/${c.name}:\nwant ${JSON.stringify(expected)}\ngot  ${JSON.stringify(actual)}`,
      );
    else if ((await print(actual)) !== actual)
      failures.push(`${c.name}: Prettier changes its own text`);
  }
  assert.deepEqual(
    failures,
    [],
    `Prettier ${version} differs:\n\n${failures.join("\n\n")}`,
  );
  for (const [kind, count] of Object.entries(seen))
    assert.notEqual(count, 0, `the corpus has no ${kind} case`);
}
