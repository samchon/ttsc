import assert from "node:assert/strict";

import { parseFlags } from "../../../../../packages/ttsc/src/flags/parseFlags";

/**
 * Verifies the predicate of the caller keeps the value of an unknown option
 * from becoming the entry of ttsx.
 *
 * Only the compiler's option table tells that an option takes a value. Behind
 * an option that it does not know, the value would become the first positional
 * and the real entry would fall into the arguments of the program, so ttsx
 * would fail with "entry file is required".
 *
 * 1. Parse two options that no table knows, each with a spaced value, then the
 *    entry and an argument of the program. The predicate accepts the entry
 *    only.
 * 2. Require the entry as the only positional, both pairs in their order for the
 *    compiler, and the last argument for the program.
 *
 * @evidence contracts/testing.md#behavioral-verification The parser of the launchers reads the command line with the options of ttsx.
 * @evidence contracts/testing.md#independent-expectations The documented order of a ttsx command line, options, entry, arguments of the program, gives the three lists.
 * @evidence contracts/testing.md#distinguishing-cases A parser that ignores the predicate takes `left` for the entry. Two pairs show that it also asks behind the first one. `test_parseflags_reads_a_compiler_option_arity_from_the_compiler_table` covers known options and an unknown one without a predicate.
 * @evidence contracts/testing.md#execution-ownership The case calls one pure function with authored arguments.
 */
export const test_parseflags_keeps_the_ttsx_entry_after_a_spaced_flag_value =
  (): void => {
    const { passthrough, positional, tail } = parseFlags({
      argv: [
        "--futureAlpha",
        "left",
        "--futureBeta",
        "right",
        "entry.ts",
        "generate",
      ],
      errorPrefix: "ttsx:",
      forwardAfterFirstPositional: true,
      honorDoubleDashSeparator: true,
      isPositional: (token) => token.endsWith(".ts"),
      subcommand: "ttsx",
    });
    assert.deepEqual(
      { passthrough, positional, tail },
      {
        passthrough: ["--futureAlpha", "left", "--futureBeta", "right"],
        positional: ["entry.ts"],
        tail: ["generate"],
      },
    );
  };
