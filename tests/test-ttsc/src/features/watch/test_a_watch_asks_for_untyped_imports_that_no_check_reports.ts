import assert from "node:assert/strict";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import {
  UNTYPED_BINDING,
  authorSilentImports,
} from "../../internal/authorSilentImports";

/**
 * Verifies the watch asks where an untyped import would get its declarations
 * exactly where the check of its source reports nothing (samchon/ttsc#2449).
 *
 * The compiler reports an untyped module only under `noImplicitAny`, and
 * nothing at all for a source it does not check. A watch that follows
 * diagnostics alone never hears of declarations installed for such an import.
 *
 * 1. Import the untyped package under one option, extension or comment per row,
 *    and report a build without a diagnostic.
 * 2. Require one question where the import stays silent, and none where the
 *    compiler reports it. A comment can suppress the report
 *    (samchon/ttsc#2541).
 *
 * @evidence contracts/testing.md#behavioral-verification The production topology reads real sources and configs, and the authored compiler counts its questions.
 * @evidence contracts/testing.md#independent-expectations TypeScript's documented options fix which imports are reported.
 * @evidence contracts/testing.md#distinguishing-cases Each silent row differs from a reported one in one option, extension or comment.
 * @evidence contracts/testing.md#execution-ownership In-process topologies over test-owned directories with recorded subscriptions; the compiler's answer is authored and no process starts.
 */
export async function test_a_watch_asks_for_untyped_imports_that_no_check_reports(): Promise<void> {
  const { open } = authorSilentImports();
  const binding = UNTYPED_BINDING;
  const rows: [
    name: string,
    asked: boolean,
    compilerOptions: object,
    file: string,
    text: string,
    passthrough?: string[],
  ][] = [
    ["reported by default", false, {}, "main.ts", binding],
    ...["ignore", "expect-error", "nocheck"].map(
      (comment): (typeof rows)[number] => [
        `suppressed by @ts-${comment}`,
        true,
        {},
        "main.ts",
        `// @ts-${comment}\n${binding}`,
      ],
    ),
    ["not strict", true, { strict: false }, "main.ts", binding],
    ["implicit any", true, { noImplicitAny: false }, "main.ts", binding],
    [
      "implicit any reported although not strict",
      false,
      { noImplicitAny: true, strict: false },
      "main.ts",
      binding,
    ],
    ["unchecked", true, { noCheck: true }, "main.ts", binding],
    [
      "strict on the command line",
      false,
      { strict: false },
      "main.ts",
      binding,
      ["--strict"],
    ],
    ...["js", "cjs", "mjs", "jsx"].map((extension): (typeof rows)[number] => [
      `an unchecked .${extension} script`,
      true,
      { allowJs: true },
      `main.${extension}`,
      binding,
    ]),
    [
      "a checked script",
      false,
      { allowJs: true, checkJs: true },
      "main.js",
      binding,
    ],
    ...["ts", "mts", "css.ts"].map((extension): (typeof rows)[number] => [
      `an unchecked .d.${extension} declaration`,
      true,
      { skipLibCheck: true },
      `main.d.${extension}`,
      binding,
    ]),
    ["a checked declaration", false, {}, "main.d.ts", binding],
  ];
  const ledger = new TestFailureLedger();
  for (const [index, [name, asked, ...row]] of rows.entries())
    await ledger.rowAsync(name, async () => {
      const watch = open(`row-${index}`, ...row);
      try {
        assert.deepEqual(await watch.report(), []);
        assert.equal(watch.asked(), asked ? 1 : 0);
      } finally {
        watch.topology.close();
      }
    });
  ledger.throwIfFailed("a silent import was judged wrongly");
}
