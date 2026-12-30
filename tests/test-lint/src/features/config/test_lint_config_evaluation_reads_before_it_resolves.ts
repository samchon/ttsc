import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { LintConfigCase } from "../internal/LintConfigCase";

/**
 * Verifies that a config evaluation withdraws the proof of an answer whose
 * places changed while the resolver ran.
 *
 * The evaluation read those places after the answer. A module that appeared in
 * between was recorded as if the resolver had passed it over, so the record
 * matched the disk and the stale result stood until something else changed. A
 * test that waits for this race would need time, so the resolver is authored
 * here and makes the change itself.
 *
 * A place that is new changes the way to it as well: once a missing folder is
 * there, a walk after the answer no longer names the directory that lacked it.
 *
 * 1. Resolve one authored request per kind of place, with nothing changing.
 *    Require every record to keep its proof.
 * 2. Repeat each in a tree of its own, and change the place during the request.
 *    Require a record without a proof.
 * 3. Resolve a package by its `index.json`. Require the missing `index.js`, which
 *    Node asks for first, among the records.
 *
 * @evidence contracts/testing.md#behavioral-verification Drives the resolve hook an evaluation registers and reads the records it hands to its caller.
 * @evidence contracts/testing.md#independent-expectations Each change makes Node's LOAD_AS_FILE, LOAD_AS_DIRECTORY, LOAD_NODE_MODULES, PACKAGE_IMPORTS_RESOLVE or PACKAGE_EXPORTS_RESOLVE choose another file, so no record of the answer before it may stand.
 * @evidence contracts/testing.md#distinguishing-cases Each request runs without its change as well. Failed and answered requests differ, as do a created, an edited and a retargeted place, and a new level, an installation that gains a package and a package that gains a folder.
 * @evidence contracts/testing.md#execution-ownership Runs in the test process over trees of its own. The authored resolver replaces every wait, and nothing is imported or started.
 */
export function test_lint_config_evaluation_reads_before_it_resolves(): void {
  const failures = new TestFailureLedger();
  const standing: string[] = [];
  for (const race of RACES) {
    failures.row(`${race.name}, undisturbed`, () =>
      assert.deepEqual(
        unproven(race, false),
        [],
        "a request that nothing disturbed lost its proof",
      ),
    );
    failures.row(`${race.name}, moved`, () => {
      if (unproven(race, true).length === 0) standing.push(race.name);
    });
  }
  failures.row("the moved requests", () =>
    assert.deepEqual(
      standing,
      [],
      `an answer stands although its request moved: ${standing.join(", ")}`,
    ),
  );

  failures.row("an index.json", () => {
    const root = LintConfigCase.tree({
      "lint.config.cjs": "",
      "node_modules/data/index.json": "{}\n",
    });
    const missing = path.join(root, "node_modules/data/index.js");
    assert.equal(
      record(
        root,
        "lint.config.cjs",
        "data",
        "node_modules/data/index.json",
      ).find((dependency) => dependency.path === missing)?.digest,
      LintConfigCase.sha256("missing\0"),
      "the index that Node asks for first is no input",
    );
  });
  failures.throwIfFailed("Records of one request were judged wrongly.");
}

interface IRace {
  name: string;
  files: Record<string, string>;
  request: string;
  /** The file the resolver answers, or nothing when the request fails. */
  answer?: string;
  /** Prepares what a tree of texts cannot hold. */
  prepare?: (root: string) => void;
  /** Happens after the resolver decided and before the request returns. */
  change: (root: string) => void;
}

const CONFIG = "project/lint.config.cjs";

const RACES: IRace[] = [
  {
    name: "a missing file",
    files: {},
    request: "./local.cjs",
    change: write("project/local.cjs"),
  },
  {
    name: "a missing installation",
    files: {},
    request: "absent",
    change: write("project/node_modules/absent/index.js"),
  },
  {
    name: "a package without an entry",
    files: { "project/node_modules/partial/readme.txt": "" },
    request: "partial",
    change: write("project/node_modules/partial/index.js"),
  },
  {
    name: "a missing target of an import",
    files: { "project/package.json": '{"imports":{"#own":"./own/entry.cjs"}}' },
    request: "#own",
    change: write("project/own/entry.cjs"),
  },
  {
    name: "a missing folder of an entry",
    files: {
      "project/node_modules/dep/package.json": '{"main":"./lib/entry.js"}',
    },
    request: "dep",
    change: write("project/node_modules/dep/lib/entry.js"),
  },
  {
    name: "a missing folder of a module",
    files: { "project/node_modules/dep/package.json": "{}" },
    request: "dep/lib/entry.js",
    change: write("project/node_modules/dep/lib/entry.js"),
  },
  {
    name: "a file before its directory",
    files: { "project/rules/index.js": "" },
    request: "./rules",
    answer: "project/rules/index.js",
    change: write("project/rules.js"),
  },
  {
    name: "a nearer level",
    files: { "node_modules/dep/index.js": "" },
    request: "dep",
    answer: "node_modules/dep/index.js",
    change: write("project/node_modules/dep/index.js"),
  },
  {
    name: "a nearer package",
    files: {
      "node_modules/dep/index.js": "",
      "project/node_modules/other/index.js": "",
    },
    request: "dep",
    answer: "node_modules/dep/index.js",
    change: write("project/node_modules/dep/index.js"),
  },
  {
    name: "a missing folder of a nearer package",
    files: {
      "node_modules/dep/index.js": "",
      "project/node_modules/dep/package.json": '{"main":"./lib/entry.js"}',
    },
    request: "dep",
    answer: "node_modules/dep/index.js",
    change: write("project/node_modules/dep/lib/entry.js"),
  },
  {
    name: "an edited manifest",
    files: {
      "project/node_modules/dep/package.json": '{"main":"./one.js"}',
      "project/node_modules/dep/one.js": "",
      "project/node_modules/dep/second.js": "",
    },
    request: "dep",
    answer: "project/node_modules/dep/one.js",
    change: write(
      "project/node_modules/dep/package.json",
      '{"main":"./second.js"}',
    ),
  },
  {
    name: "a retargeted link",
    files: {
      "project/node_modules/dep/package.json": '{"exports":"./dist/index.cjs"}',
      "project/node_modules/dep/builds/one/index.cjs": "",
      "project/node_modules/dep/builds/two/index.cjs": "",
    },
    request: "dep",
    answer: "project/node_modules/dep/builds/one/index.cjs",
    prepare: (root) => link(root, "one"),
    change: (root) => {
      const dist = path.join(root, "project/node_modules/dep/dist");
      if (process.platform === "win32") fs.rmdirSync(dist);
      else fs.unlinkSync(dist);
      link(root, "two");
    },
  },
];

/** The records that prove nothing after one request in a tree of its own. */
function unproven(race: IRace, changes: boolean): string[] {
  // The missing manifest of a project would be dated by its directory, which
  // some changes touch. Whether the date shows depends on the clock.
  const root = LintConfigCase.tree({
    [CONFIG]: "",
    "project/package.json": "{}\n",
    ...race.files,
  });
  race.prepare?.(root);
  return record(
    root,
    CONFIG,
    race.request,
    race.answer,
    changes ? () => race.change(root) : undefined,
  )
    .filter((dependency) => dependency.digest === "")
    .map((dependency) => path.relative(root, dependency.path));
}

/** The records of an evaluation that makes one request. */
function record(
  root: string,
  config: string,
  request: string,
  answer: string | undefined,
  change?: () => void,
): LintConfigCase.Dependency[] {
  const location = path.join(root, config);
  const graph = LintConfigCase.graph(location);
  const failure = new Error("the authored resolver found nothing");
  const resolve = () =>
    graph.resolve(
      request,
      {
        conditions: ["node", "require"],
        parentURL: pathToFileURL(location).href,
      },
      () => {
        change?.();
        if (answer === undefined) throw failure;
        return { url: pathToFileURL(path.join(root, answer)).href };
      },
    );
  if (answer === undefined)
    assert.throws(resolve, (error) => error === failure);
  else resolve();
  return graph.finalizeDependencies();
}

function write(relative: string, text = ""): (root: string) => void {
  return (root) => {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
}

function link(root: string, build: string): void {
  const directory = path.join(root, "project/node_modules/dep");
  fs.symlinkSync(
    path.join(directory, "builds", build),
    path.join(directory, "dist"),
    "junction",
  );
}
