import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { ArtifactFreshness } from "../../../../packages/graph/src/model/ArtifactFreshness";
import { TestProject } from "../../../utils/src/TestProject";

/**
 * Verifies a source change asks the publishers again only when it can add to
 * their set.
 *
 * Asking costs a sidecar its Program, so an unrelated edit must not ask. A
 * missed one leaves documents out of the graph until the session restarts, so a
 * pattern may only err by accepting too much.
 *
 * 1. Compare one changed file with patterns that cover it, that exclude it by a
 *    fixed end, and that hold classes or alternatives.
 * 2. Require a complete set to ignore every change, and an empty pattern list to
 *    accept any changed source but no change without one.
 * 3. Offer a complete generation, and require only a file written since the
 *    question to count.
 *
 * @evidence contracts/testing.md#behavioral-verification The real ArtifactFreshness.mayGrow must accept every pattern a lint glob could match src/events/[id]/SaleEvent.ts with, reject patterns whose fixed directory or file ending differs, and answer false without pending sources or without a changed source.
 * @evidence contracts/testing.md#independent-expectations Each pattern carries an authored verdict that follows from the glob's meaning, not from the matcher.
 * @evidence contracts/testing.md#distinguishing-cases Literal, deep, shallow, braced and bracketed patterns, letter case, a sigma whose lower case depends on its neighbor, a file reached through a directory link, a removed file, an old and a new file of a complete generation, and a virtual library source each decide alone.
 * @evidence contracts/testing.md#execution-ownership Runs the predicate in the test process over a temporary project of three files; no sidecar, compiler or session starts.
 */
export function test_ttscgraph_artifacts_grow_only_by_sources_that_can_add_to_them(): void {
  const project = fs.realpathSync.native(
    TestProject.tmpdir("graph-artifacts-grow-"),
  );
  const source = "src/events/[id]/SaleEvent.ts";
  const file = path.join(project, source);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "export interface SaleEvent {}\n");
  fs.symlinkSync(
    path.join(project, "src"),
    path.join(project, "linked"),
    "junction",
  );
  const base = project.replaceAll("\\", "/");
  const grows = (
    sources: string[] | undefined,
    changed: string[],
    since?: number,
  ): boolean =>
    ArtifactFreshness.mayGrow(
      sources === undefined
        ? {}
        : { pending: { sources, since: since ?? Number.POSITIVE_INFINITY } },
      [{ project, sources: changed, complete: since !== undefined }],
    );

  for (const [pattern, expected] of [
    ["src/events/[id]/SaleEvent.ts", true],
    ["src/**", true],
    ["src/events/**/*.ts", true],
    ["src/events/**/*Event.ts", true],
    ["SRC/events/**/SaleEvent.ts", true],
    ["src/*/*/Sale?vent.ts", true],
    ["src/**/*.{ts,tsx}", true],
    ["src/**/[A-Z]*.ts", true],
    ["src/orders/**/*.ts", false],
    ["src/events/**/*.tsx", false],
    ["src/events/**/*Command.ts", false],
    ["src/events/[id]/OrderEvent.ts", false],
    ["src/**/./SaleEvent.ts", true],
    ["src/**/[A-Z]aleEvent.ts", true],
    ["src/events/OrderEvent.ts", false],
  ] as [string, boolean][])
    assert.equal(grows([`${base}/${pattern}`], [source]), expected, pattern);

  const events = [`${base}/src/orders/*.ts`, `${base}/src/events/**`];
  assert.equal(grows(events, ["src/index.ts", source]), true);
  assert.equal(grows(events, ["linked/events/[id]/SaleEvent.ts"]), true);
  assert.equal(grows(events, ["src/events/Removed.ts"]), true);
  // The lower case of a sigma depends on whether a letter follows it.
  assert.equal(grows([`${base}/src/ΟΔΟΣ*.ts`], ["src/ΟΔΟΣΑ.ts"]), true);
  assert.equal(grows(undefined, [source]), false);
  assert.equal(grows([], ["src/index.ts"]), true);
  assert.equal(grows([], []), false);

  const written = fs.statSync(file).mtimeMs;
  const complete = [source, "src/Removed.ts", "bundled:///libs/lib.d.ts"];
  for (const patterns of [[], events]) {
    assert.equal(grows(patterns, complete, written - 1), true);
    assert.equal(grows(patterns, complete, written + 60_000), false);
  }
}
