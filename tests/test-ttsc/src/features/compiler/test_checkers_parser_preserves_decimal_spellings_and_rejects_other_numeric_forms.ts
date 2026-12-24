import assert from "node:assert/strict";

import { TsgoArguments } from "../../../../../packages/ttsc/src/compiler/internal/build/TsgoArguments";
import { getNumber } from "../../../../../packages/ttsc/src/flags/getNumber";
import { parseFlags } from "../../../../../packages/ttsc/src/flags/parseFlags";
import { parseTtscBuildArgs } from "../../../../../packages/ttsc/src/launcher/internal/parseTtscBuildArgs";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies the launcher's checker-count decision independently of compilation.
 *
 * Go accepts signed decimal digits, not JavaScript scientific, hexadecimal or
 * fractional forms. These exact previous CLI inputs exercise the authored flag
 * parser before any project or compiler is needed.
 *
 * 1. Reject 0, 1e3, 0x10, 2.0, -1 and the empty string in the --checkers=<raw>
 *    spelling, and 0, 1e3, 0x10 and 2.0 in the separate-value spelling, with
 *    the exact message.
 * 2. Reject a separate dash-leading value (-1) and a missing value with their own
 *    messages.
 * 3. Accept +2, 02 and 2 in both spellings, require numeric value 2 and require
 *    the launcher/native argv owners to forward exactly --checkers 2 without
 *    leftovers.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls production parseFlags and getNumber for the checker option, asserting exact rejected diagnostics and numeric values. Calls parseTtscBuildArgs and TsgoArguments.createTsgoThreadingArgs for every accepted spelling and requires the exact canonical native argv without input or passthrough leftovers.
 * @evidence contracts/testing.md#independent-expectations Literal invalid strings and literal expected numbers define the oracle, with complete JSON-quoted diagnostics rather than recomputing validity through another parser.
 * @evidence contracts/testing.md#distinguishing-cases Rejected: zero, scientific, hexadecimal, fractional, negative and empty counts in the attached spelling (all but the negative and empty ones also in the separate spelling), plus a separate dash-leading value and a missing value; accepted: a signed, a zero-padded and a plain decimal in both spellings, all yielding 2 and identical native argv. test_compiler_shared_program_preserves_emit_and_diagnostic_boundaries owns actual canonical-option compilation and emitted CommonJS export.
 * @evidence contracts/testing.md#execution-ownership A unit test calling source parser, launcher option adapter and native argv composer directly with argv arrays; it needs no project, process or compiler. Signed and zero-padded lexical distinctions transfer from the duplicate CLI entry because neither raw spelling reaches the compiler after canonicalization.
 */
export function test_checkers_parser_preserves_decimal_spellings_and_rejects_other_numeric_forms(): void {
  const parse = (argv: string[]) =>
    parseFlags({ argv, errorPrefix: "ttsc:", subcommand: "build" });
  const ledger = new TestFailureLedger();
  for (const [argv, reason] of [
    [["--checkers=0"], 'expects a positive integer, got "0"'],
    [["--checkers=1e3"], 'expects a positive integer, got "1e3"'],
    [["--checkers=0x10"], 'expects a positive integer, got "0x10"'],
    [["--checkers=2.0"], 'expects a positive integer, got "2.0"'],
    [["--checkers=-1"], 'expects a positive integer, got "-1"'],
    [["--checkers="], 'expects a positive integer, got ""'],
    [["--checkers", "0"], 'expects a positive integer, got "0"'],
    [["--checkers", "1e3"], 'expects a positive integer, got "1e3"'],
    [["--checkers", "0x10"], 'expects a positive integer, got "0x10"'],
    [["--checkers", "2.0"], 'expects a positive integer, got "2.0"'],
    [
      ["--checkers", "-1"],
      'requires a value (next token "-1" starts with "-")',
    ],
    [["--checkers"], "requires a value"],
  ] as [string[], string][])
    ledger.row(`refuses ${argv.join(" ")}`, () =>
      assert.throws(() => parse(argv), {
        message: `ttsc: --checkers ${reason}`,
      }),
    );
  for (const raw of ["+2", "02", "2"])
    for (const argv of [["--checkers", raw], [`--checkers=${raw}`]])
      ledger.row(`accepts ${argv.join(" ")}`, () => {
        const parsed = parse(argv);
        assert.equal(getNumber(parsed, "--checkers"), 2);
        assert.deepEqual(parsed.passthrough, []);
        assert.deepEqual(parsed.positional, []);
        const options = parseTtscBuildArgs(argv);
        assert.equal(options.checkers, 2);
        assert.deepEqual(options.files, []);
        assert.deepEqual(options.passthrough, []);
        assert.deepEqual(TsgoArguments.createTsgoThreadingArgs(options), [
          "--checkers",
          "2",
        ]);
      });
  ledger.throwIfFailed("a checker count was read wrong");
}
