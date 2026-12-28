import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { describeLintPlugin } from "../../../../../packages/lint/src/createTtscPlugin";
import { pruneConfigCache } from "../../../../../packages/lint/src/internal/pruneConfigCache";
import { withoutSystemTemp } from "../../../../utils/src/withoutSystemTemp";
import { LintConfigCase } from "../internal/LintConfigCase";

/**
 * Verifies the evaluated-config cache drops the entries of old config versions.
 *
 * An entry is named by its config's content, so every edit added a file that no
 * later run asked for, and nothing removed one.
 *
 * 1. Prune a directory whose entries lie a second on each side of thirty days,
 *    with temporary files a second on each side of an hour, and keep every
 *    other name and a directory.
 * 2. Evaluate a new config: the write drops an old entry beside it.
 * 3. Load the same config again: the stored entry answers, and an old entry put
 *    there in between stays, so the directory was not looked through.
 *
 * @evidence contracts/testing.md#behavioral-verification The pass runs over real files with real stamps, and the factory runs with a counted evaluator over its own cache directory.
 * @evidence contracts/testing.md#independent-expectations The ages are set by the case and the names follow the documented `<sha256>.json` and `<sha256>.<writer>.tmp` forms.
 * @evidence contracts/testing.md#distinguishing-cases Both sides of both ages, foreign names, a directory, a writing load and a reading load separate the rules.
 * @evidence contracts/testing.md#execution-ownership Runs in the test process with a supplied evaluation and a supplied clock, and starts nothing.
 */
export function test_lint_config_cache_drops_entries_nobody_wrote_for_a_month(): void {
  const root = LintConfigCase.tree({
    "cache/kept.txt": "",
    "installed/lint.config.mjs": "export default {};\n",
    "installed/node_modules/dep/package.json": "{}\n",
    "installed/source/entry.txt": "",
  });
  const hour = 60 * 60 * 1000;
  const month = 30 * 24 * hour;
  const now = 1_800_000_000_000;
  const key = (digit: string): string => digit.repeat(64);
  const write = (directory: string, name: string, stamp: number): void => {
    const file = path.join(directory, name);
    fs.writeFileSync(file, "{}");
    fs.utimesSync(file, new Date(stamp), new Date(stamp));
  };

  const cache = path.join(root, "cache");
  write(cache, `${key("a")}.json`, now - month);
  write(cache, `${key("b")}.json`, now - month + 1000);
  write(cache, `${key("c")}.71.0a1b-2c3d.tmp`, now - hour);
  write(cache, `${key("d")}.123456.tmp`, now - hour);
  write(cache, `${key("e")}.123456.tmp`, now - hour + 1000);
  write(cache, "other.json", 0);
  fs.mkdirSync(path.join(cache, `${key("f")}.json`));
  fs.utimesSync(
    path.join(cache, `${key("f")}.json`),
    new Date(1000),
    new Date(1000),
  );
  pruneConfigCache(cache, now);
  assert.deepEqual(fs.readdirSync(cache).sort(), [
    `${key("b")}.json`,
    `${key("e")}.123456.tmp`,
    `${key("f")}.json`,
    "kept.txt",
    "other.json",
  ]);
  pruneConfigCache(path.join(root, "missing"), now);

  const config = path.join(root, "installed/lint.config.mjs");
  const source = path.join(root, "installed/source");
  const stored = path.join(
    root,
    "installed/node_modules/.cache/ttsc/temp/ttsc-lint-config-cache",
  );
  let evaluations = 0;
  const load = (): void => {
    withoutSystemTemp(() =>
      describeLintPlugin(LintConfigCase.context(config), {
        cached: true,
        evaluate: () => {
          ++evaluations;
          return {
            dependencies: [LintConfigCase.fileRecord(config)],
            entries: [{ namespace: "demo", source }],
            environment: { reads: [] },
          };
        },
      }),
    );
  };
  fs.mkdirSync(stored, { recursive: true });
  const old = `${key("a")}.json`;
  write(stored, old, 1000);
  load();
  assert.equal(evaluations, 1);
  assert.equal(fs.readdirSync(stored).length, 1, "the write kept an old entry");
  assert.equal(fs.existsSync(path.join(stored, old)), false);

  write(stored, old, 1000);
  load();
  assert.equal(evaluations, 1, "an unchanged config was evaluated again");
  assert.equal(
    fs.existsSync(path.join(stored, old)),
    true,
    "a stored answer looked through the directory",
  );
}
