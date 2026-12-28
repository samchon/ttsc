import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { authorWorkspacePlans } from "../../internal/authorWorkspacePlans";

/**
 * Verifies an emit after an edit of known sources reuses who owns each source,
 * and that anything else asks the disk again.
 *
 * Deciding the owners walks every package of the workspace (samchon/ttsc#2716).
 * The text of a source moves no owner, so a config or a package that appears
 * unreported tells here whether the disk was asked.
 *
 * 1. Put a nearer config beside a source and report an edit of known sources: the
 *    owners and the inputs of the watch stay.
 * 2. Report a change that is not vouched for, another path, a member that is no
 *    file, or let a source join: each finds the nearer config. Without it, the
 *    package owns its source again. A source that leaves meanwhile is named by
 *    one more plan and by none after it.
 * 3. Add a package beside a project whose root reaches none, with and without a
 *    chain: only a change that is not vouched for finds it. Files that a check
 *    names are asked about wherever they lie.
 *
 * @evidence contracts/testing.md#behavioral-verification The production planner runs over a real workspace; the case reads who wrote each source and which inputs the watch received.
 * @evidence contracts/testing.md#independent-expectations Who owns a source follows from the configs on the disk at the moment the emit may look, which the case arranges itself.
 * @evidence contracts/testing.md#distinguishing-cases The same new config after a vouched edit and after each of four other changes; a root that reaches packages and one that does not.
 * @evidence contracts/testing.md#execution-ownership One in-process unit owns its temporary workspaces; no compiler or host starts.
 */
export async function test_an_edit_of_known_sources_asks_nothing_new_of_the_workspace(): Promise<void> {
  const ledger = new TestFailureLedger();
  type Workspace = ReturnType<typeof authorWorkspacePlans>;
  type State = ReturnType<Workspace["open"]>["state"];
  for (const [name, move] of [
    [
      "a change that is not vouched for",
      (state: State) => (state.edited = undefined),
    ],
    [
      "another path",
      (state: State, { entry }: Workspace, nearer: string) =>
        (state.edited = [entry, nearer]),
    ],
    // The library is a member, but no file lies there.
    [
      "a member that is no file",
      (state: State, { library }: Workspace) => (state.edited = [library]),
    ],
    [
      "a source that joined",
      (state: State, { engine, entry, helper, library }: Workspace) =>
        (state.program = [entry, engine, helper, library]),
    ],
  ] as const)
    await ledger.rowAsync(name, async () => {
      const workspace = authorWorkspacePlans();
      const {
        at,
        config,
        engine,
        entry,
        helper,
        library,
        linked,
        named,
        root,
      } = workspace;
      const nearer = at("packages", "engine", "src", "tsconfig.json");
      const both = named([entry, "entry"], [engine, "engine"]);
      const watch = workspace.open([linked]);
      await watch.save();
      assert.deepEqual(watch.written(), both);
      const asked = watch.inputs();
      assert.equal(asked[nearer], "missing");

      fs.writeFileSync(nearer, config("nearer"));
      watch.state.edited = [entry, engine];
      await watch.save();
      assert.deepEqual(watch.written(), both, "a known edit moved an owner");
      assert.deepEqual(watch.inputs(), asked, "the watch lost what decided it");

      move(watch.state, workspace, nearer);
      await watch.save();
      assert.equal(
        watch.written()?.[path.relative(root, engine)],
        "src",
        "the nearer config was not found",
      );

      // The plan is written from the Program of the last answer, so it names a
      // source that has just left once more. The driver passes over such a name.
      const left = watch.state.program.includes(helper)
        ? named([helper, "engine"])
        : {};
      fs.rmSync(nearer);
      watch.state.edited = undefined;
      watch.state.program = [entry, engine, library];
      await watch.save();
      assert.deepEqual(
        watch.written(),
        { ...both, ...left },
        "the removed config still owns",
      );
      await watch.save();
      assert.deepEqual(watch.written(), both, "a source that left is named");
    });

  // A project whose root reaches no package lists none for an edit.
  for (const [name, chained] of [
    ["a root without packages and a chain", true],
    ["a root without packages and no chain", false],
  ] as const)
    await ledger.rowAsync(name, async () => {
      const { at, engine, entry, library, linked, named, open } =
        authorWorkspacePlans();
      const extra = at("packages", "extra", "package.json");
      const watch = open(chained ? [linked] : [], "tsconfig.enclosed.json");
      watch.state.program = [entry, library];
      await watch.save();
      const asked = watch.inputs();
      assert.equal(asked[extra], undefined);
      fs.mkdirSync(path.dirname(extra));
      fs.writeFileSync(extra, "{}");
      watch.state.edited = [entry];
      await watch.save();
      assert.deepEqual(watch.inputs(), asked);
      watch.state.edited = undefined;
      await watch.save();
      assert.equal(watch.inputs()[extra], "file");

      // Files that a check names are asked about, wherever they lie.
      watch.state.edited = [entry];
      watch.state.program = [entry, engine, library];
      watch.state.checked = true;
      await watch.save();
      assert.deepEqual(
        watch.written(),
        named([entry, "entry"], [engine, "engine"]),
      );
    });
  ledger.throwIfFailed("an edit of known sources asked the disk");
}
