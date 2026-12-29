import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import type { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies an E2E run allocates below one physical, Gitignored folder of the
 * checkout, whatever temporary folder it inherited, and hides the checkout from
 * Git discovery there.
 *
 * 1. Inherit an ignored folder, a link to it, and every folder that must be
 *    replaced, and compare the bound names and each question to Git.
 * 2. Extend caller ceilings without repeating or rewriting an entry.
 * 3. Refuse a fallback that is not ignored, one that leaves the checkout, and a
 *    Git that cannot answer.
 *
 * @evidence contracts/testing.md#behavioral-verification The real selection runs on real folders and links of an owned checkout; the case answers for Git.
 * @evidence contracts/testing.md#independent-expectations Git documents `check-ignore --quiet` as exit 0 for an ignored path, 1 for another and 128 for a fatal error, gitignore a pattern with a trailing slash as one that matches folders only, and GIT_CEILING_DIRECTORIES as a list of absolute folders with forward slashes.
 * @evidence contracts/testing.md#distinguishing-cases An ignored folder keeps its place, while the checkout itself, a tracked folder, a missing one, a file, a path below a file and a link out of the checkout do not. An absent, an empty, a foreign and a repeated ceiling differ.
 * @evidence contracts/testing.md#execution-ownership An in-process unit; TestProject owns the folders and no Git runs.
 */
export function test_testproject_binds_an_ignored_temporary_parent(): void {
  const parent = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-temporary-parent-"),
  );
  const root = path.join(parent, "checkout");
  const fallback = path.join(root, ".cache");
  const actual = path.join(fallback, "actual");
  const outside = path.join(parent, "outside");
  TestProject.writeFiles(root, {
    ".cache/actual/input.txt": "",
    ".cache/file": "",
    "tests/input.txt": "",
  });
  fs.mkdirSync(outside);
  const alias = path.join(fallback, "alias");
  const escaped = path.join(fallback, "escaped");
  fs.symlinkSync(actual, alias, "junction");
  fs.symlinkSync(outside, escaped, "junction");

  type Answer = Partial<ReturnType<typeof spawnSync>>;
  const bind = (
    inherited: string,
    ceiling?: string,
    checkout = root,
    answer = (relative: string): Answer => ({
      // The rule is `.cache/`, which matches a folder only. Git takes a name
      // without a file for no folder unless it ends with a slash.
      status: /^\.cache[\\/]/.test(relative) ? 0 : 1,
    }),
  ) => {
    const asked: string[] = [];
    const env: NodeJS.ProcessEnv = { TEMP: "before", OWN: "1" };
    if (ceiling !== undefined) env.GIT_CEILING_DIRECTORIES = ceiling;
    const git = (command: string, args: string[], options: object): Answer => {
      const relative = args.pop()!;
      assert.deepEqual(
        [command, args, options],
        [
          "git",
          ["--no-optional-locks", "check-ignore", "--quiet", "--"],
          { cwd: checkout, encoding: "utf8", windowsHide: true },
        ],
      );
      asked.push(relative);
      return { stderr: "", ...answer(relative) } as Answer;
    };
    const selected = TestProject.configureTemporaryEnvironment(env, inherited, {
      root: checkout,
      git: git as unknown as typeof spawnSync,
    });
    return { asked, env, selected };
  };
  const posix = (location: string): string =>
    location.split(path.sep).join("/");

  const own = path.join(".cache", "actual") + "/";
  const replacing = [".cache/", ".cache/", ".cache/"];
  const ledger = new TestFailureLedger();
  for (const [inherited, selected, asked] of [
    [actual, actual, [own]],
    [alias, actual, [own]],
    [path.join(root, "tests"), fallback, ["tests/", ...replacing]],
    // Git is never asked about a path that is not below the checkout.
    [root, fallback, replacing],
    [parent, fallback, replacing],
    [outside, fallback, replacing],
    [escaped, fallback, replacing],
    [path.join(fallback, "missing"), fallback, replacing],
    [path.join(fallback, "file"), fallback, replacing],
    [path.join(fallback, "file", "child"), fallback, replacing],
  ] as const)
    ledger.row(`inherits ${inherited}`, () => {
      const bound = bind(inherited);
      assert.equal(bound.selected, selected);
      assert.deepEqual(bound.asked, asked);
      assert.deepEqual(bound.env, {
        OWN: "1",
        TEMP: selected,
        TMP: selected,
        TMPDIR: selected,
        GIT_CEILING_DIRECTORIES: posix(selected),
      });
    });
  ledger.row("no missing folder is created", () =>
    assert.equal(fs.existsSync(path.join(fallback, "missing")), false),
  );

  const entry = posix(actual);
  const foreign = ["/first", "", "/second"].join(path.delimiter);
  for (const [ceiling, expected] of [
    ["", path.delimiter + entry],
    [foreign, foreign + path.delimiter + entry],
    [entry + path.delimiter + foreign, entry + path.delimiter + foreign],
    [`${entry}/deeper`, `${entry}/deeper${path.delimiter}${entry}`],
  ] as const)
    ledger.row(`ceiling "${ceiling}"`, () =>
      assert.equal(bind(actual, ceiling).env.GIT_CEILING_DIRECTORIES, expected),
    );
  ledger.throwIfFailed("a run was bound to the wrong folder");

  // A fresh checkout gets its cache folder; a tracked or foreign one is refused.
  const fresh = path.join(parent, "fresh");
  fs.mkdirSync(fresh);
  assert.throws(
    () => bind(outside, undefined, fresh, () => ({ status: 1 })),
    /must be Gitignored/,
  );
  assert.equal(fs.existsSync(path.join(fresh, ".cache")), false);
  assert.equal(
    bind(outside, undefined, fresh).selected,
    path.join(fresh, ".cache"),
  );
  const linked = path.join(parent, "linked");
  fs.mkdirSync(linked);
  fs.symlinkSync(outside, path.join(linked, ".cache"), "junction");
  assert.throws(
    () => bind(outside, undefined, linked),
    /escapes ignored checkout storage/,
  );

  assert.throws(
    () =>
      bind(actual, undefined, root, () => ({
        status: 128,
        stderr: "fatal: not a git repository",
      })),
    /ignore policy: fatal: not a git repository/,
  );
  const absent = Object.assign(new Error("spawnSync git ENOENT"), {
    code: "ENOENT",
  });
  assert.throws(
    () =>
      bind(actual, undefined, root, () => ({ status: null, error: absent })),
    absent,
  );
}
