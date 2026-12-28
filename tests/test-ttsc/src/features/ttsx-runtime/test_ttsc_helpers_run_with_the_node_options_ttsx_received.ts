import assert from "node:assert/strict";
import path from "node:path";

import { TtsxNodeOptions } from "../../../../../packages/ttsc/src/internal/TtsxNodeOptions";
import { javascriptRuntimeCapabilities } from "../../../../../packages/ttsc/src/internal/javascriptRuntimeCapabilities";
import { TestProject } from "../../../../utils/src/TestProject";
import { answerCommands } from "../../internal/answerCommands";

/**
 * Verifies ttsc's helper processes run with the `NODE_OPTIONS` a ttsx run
 * received, not with the preloads ttsx appended, and that a descendant which
 * set its own `NODE_OPTIONS` keeps it (samchon/ttsc#1740).
 *
 * Ttsx appends its runtime preloads to the program's `NODE_OPTIONS`. The
 * runtime capability probe and the descriptor evaluator refuse their caches for
 * any non-empty value, so inside a ttsx run every plugin load re-probed Node
 * and re-evaluated descriptors, each helper also running ttsx's preloads. The
 * record of the received value reaches every descendant of the program, so it
 * applies only while the value ttsx gave is still in force.
 *
 * 1. Append an option to values Node reads to their end and to values it stops in.
 * 2. Assert the projections: the received value is restored while the given value
 *    holds, a nested run records the outermost received value, a descendant's
 *    own value is kept, and an environment without a record is unchanged.
 * 3. Probe Node with a preload given by a ttsx-like record over an empty received
 *    value: the probe must not receive it.
 * 4. Probe with that preload as the user's own received value: every probe gets
 *    it, so the cache stays refused for a user preload.
 *
 * @evidence contracts/testing.md#behavioral-verification The production projections and capability probe run, and the environment of each probe command is read.
 * @evidence contracts/testing.md#independent-expectations Literal option strings and the number of probes set every expectation.
 * @evidence contracts/testing.md#distinguishing-cases A record in force, a nested record, a descendant's own value, no record, ttsx-like preloads, a user's own preload and values that Node reads whole or in part are separate rows.
 * @evidence contracts/testing.md#execution-ownership The probe is answered in this process, so nothing starts.
 */
export function test_ttsc_helpers_run_with_the_node_options_ttsx_received(): void {
  // Node stops at a token of blanks, so nothing after one would be read.
  for (const [value, expected] of [
    [undefined, "--ttsx"],
    [" \n", "--ttsx"],
    ["--title 'a", "--title 'a --ttsx"],
    ["--user\n", "--user\n --ttsx"],
    ["--user \n", '"--user" --ttsx'],
    ["--title C:\\a \t --ignored", '"--title" "C:\\\\a" --ttsx'],
    ['--title "a \n b"', '--title "a \n b" --ttsx'],
    ['"--unterminated \n', '"--unterminated \n --ttsx'],
  ] as const)
    assert.equal(TtsxNodeOptions.append(value, "--ttsx"), expected);

  const given = TtsxNodeOptions.give(
    { NODE_OPTIONS: "--user" },
    "--user --ttsx",
  );
  assert.equal(given.NODE_OPTIONS, "--user --ttsx");
  assert.equal(TtsxNodeOptions.received(given), "--user");
  assert.equal(TtsxNodeOptions.forHelpers(given).NODE_OPTIONS, "--user");
  const nested = TtsxNodeOptions.give(given, "--user --ttsx --ttsx");
  assert.equal(
    TtsxNodeOptions.received(nested),
    "--user",
    "a nested run records the outermost received value",
  );
  const descendant = { ...given, NODE_OPTIONS: "--descendant" };
  assert.equal(
    TtsxNodeOptions.forHelpers(descendant),
    descendant,
    "a descendant's own value reaches its helpers",
  );
  assert.equal(TtsxNodeOptions.received(descendant), "--descendant");
  for (const record of ["[", "{}", '["--user"]', '["--user", 1]']) {
    const torn = { ...given, [TtsxNodeOptions.RECORD]: record };
    assert.equal(
      TtsxNodeOptions.forHelpers(torn),
      torn,
      `a record of ${record} tells nothing`,
    );
  }
  const outside = { NODE_OPTIONS: "--user" };
  assert.equal(
    TtsxNodeOptions.forHelpers(outside),
    outside,
    "outside a ttsx run the environment is unchanged",
  );
  assert.equal(
    TtsxNodeOptions.forHelpers(TtsxNodeOptions.give({}, "--ttsx")).NODE_OPTIONS,
    undefined,
  );

  const root = TestProject.tmpdir("ttsc-helper-node-options-");
  const received = (env: NodeJS.ProcessEnv): (string | undefined)[] => {
    const options: (string | undefined)[] = [];
    for (let probe = 0; probe < 2; probe++)
      answerCommands(
        () => assert.fail("only Node is probed"),
        () => {
          const found = javascriptRuntimeCapabilities(
            process.execPath,
            env,
            root,
          );
          assert.equal(found.executable, path.resolve(process.execPath));
        },
        (command) => {
          options.push(command.env.NODE_OPTIONS);
          return {
            stdout: JSON.stringify({
              bun: false,
              executable: process.execPath,
              registerHooks: true,
            }),
          };
        },
      );
    return options;
  };
  const option = `--require ${JSON.stringify(path.join(root, "preload.cjs"))}`;
  // An earlier case of this process may have probed the same Node.
  assert.deepEqual(
    received(TtsxNodeOptions.give({}, option)).filter(
      (value) => value !== undefined,
    ),
    [],
    "ttsx's preloads do not run in the probe",
  );
  assert.deepEqual(
    received(TtsxNodeOptions.give({ NODE_OPTIONS: option }, option)),
    [option, option],
    "a user's own preload reaches every probe, so it is never cached",
  );
}
