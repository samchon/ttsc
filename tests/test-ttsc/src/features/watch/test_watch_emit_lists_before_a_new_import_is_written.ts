import assert from "node:assert/strict";
import fs from "node:fs";

import { authorWorkspaceEmits } from "../../internal/authorWorkspaceEmits";

/**
 * Verifies an edit that may bring a source into the Program lists it before
 * anything is written, and any other edit does not.
 *
 * The compile reports a joined source only after it wrote it without its
 * package's transform (samchon/ttsc#2585). An import remembered across an edit
 * nobody read hides one that came back (samchon/ttsc#2848).
 *
 * 1. Import a member: nothing is listed. Import a package with a transform: the
 *    listing comes first, and its host alone writes.
 * 2. Import what no member answers: it lists once, and a later edit with the same
 *    import does not. An import of Node's own never does.
 * 3. Lose the Program, and change a path nobody knows: each lists. A rule's
 *    document does not.
 * 4. Bring an import back after an edit nobody read or named: a host's, a cut or a
 *    failed listing's, one of a source outside the Program, and one the watch
 *    did not vouch for. Each lists again.
 *
 * @evidence contracts/testing.md#behavioral-verification The production session, plan and compiler lane run whole cycles over real sources; the compiler, the host and the plugin load are supplied and recorded.
 * @evidence contracts/testing.md#independent-expectations Whether an edit lists follows from the authored import, the authored members and who read the source last.
 * @evidence contracts/testing.md#distinguishing-cases Imports that are new, known, answered or builtin; a document beside an unknown path; and each way an edit stays unread.
 * @evidence contracts/testing.md#execution-ownership One in-process unit owns its temporary workspace; no compiler, host or plugin build starts.
 */
export async function test_watch_emit_lists_before_a_new_import_is_written(): Promise<void> {
  const watch = authorWorkspaceEmits();
  const { at, certified, edit, engine, entry, helper, state, steps } = watch;
  const uncertified = { changed: [entry] };
  const listing = ["list", "compile"];
  try {
    // 1. An import tells before the compile writes.
    state.program = [entry, helper];
    assert.deepEqual(await steps(), listing);
    assert.deepEqual(await steps(), ["compile"]);
    assert.deepEqual(await edit('import "./helper";'), ["compile"]);
    state.program = [engine, entry, helper];
    assert.deepEqual(await edit('import "../packages/engine";', uncertified), [
      "list",
      "load engine",
      "host engine",
    ]);
    state.program = [entry, helper];
    assert.deepEqual(await edit("export {};", uncertified), ["host engine"]);

    // 2.
    for (const text of [
      'import "./absent";',
      'export * from "absent";',
      '/// <reference path="./absent.ts" />',
    ]) {
      assert.deepEqual(await edit(text), listing, text);
      assert.deepEqual(await edit(`${text}\n`), ["compile"], text);
    }
    assert.deepEqual(await edit('import "node:fs";'), ["compile"]);

    // 3.
    const document = at("rules.md");
    assert.deepEqual(await steps({ invalidate: true }), listing);
    assert.deepEqual(await steps({ changed: [document] }), listing);
    assert.deepEqual(
      await steps({ changed: [document], external: [document] }),
      ["compile"],
    );

    // 4. What the entry imported before a host took its edits is no longer
    // known.
    assert.deepEqual(await edit('import "absent";'), listing);
    // Nor is one that left in an edit the listing after a cut report took.
    state.compile = { reports: false, status: 1 };
    assert.deepEqual(await steps(certified), ["compile"]);
    state.compile = { reports: true, status: 0 };
    assert.deepEqual(await edit("export {};"), listing);
    assert.deepEqual(await edit('import "absent";'), listing);
    // Nor one whose listing failed.
    state.listStatus = 1;
    await assert.rejects(
      edit('import "./absent";'),
      /before its list of files was whole/,
    );
    state.listStatus = 0;
    assert.deepEqual(await steps(certified), listing);
    // Nor one of a source that left, was edited outside and returned.
    const editHelper = (text: string): Promise<string[]> => {
      fs.writeFileSync(helper, text, "utf8");
      return steps({ changed: [helper], complete: true });
    };
    assert.deepEqual(await editHelper('import "./absent";'), listing);
    state.program = [entry];
    assert.deepEqual(await steps(certified), ["compile"]);
    assert.deepEqual(await editHelper("export {};"), listing);
    state.program = [entry, helper];
    assert.deepEqual(await steps(certified), ["compile"]);
    assert.deepEqual(await editHelper('import "./absent";'), listing);
    // Nor one of a source whose edit the change may not have named.
    for (const change of [{ invalidate: true }, uncertified]) {
      fs.writeFileSync(helper, "export {};", "utf8");
      assert.deepEqual(await steps(change), listing);
      assert.deepEqual(await editHelper('import "./absent";'), listing);
      assert.deepEqual(await editHelper('import "./absent";\n'), ["compile"]);
    }
    // Nor one of the entry once a host took its edits.
    state.program = [engine, entry, helper];
    assert.deepEqual(await steps(), ["list", "load engine", "host engine"]);
    state.program = [entry, helper];
    assert.deepEqual(await steps(), ["host engine"]);
    assert.deepEqual(await steps(certified), listing);
  } finally {
    await watch.close();
  }
}
