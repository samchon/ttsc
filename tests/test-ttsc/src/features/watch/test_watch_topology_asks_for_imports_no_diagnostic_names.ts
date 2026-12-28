import assert from "node:assert/strict";
import path from "node:path";

import { deliverWatchEvent } from "../../../../utils/src/RecordedWatchers";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import {
  UNTYPED_BINDING,
  authorSilentImports,
} from "../../internal/authorSilentImports";

/**
 * Verifies the watch asks again for a silent import only when an edit moves the
 * imports, and waits for the declarations until they are a member.
 *
 * The compiler tells nobody of such an import, so `@types/name` installed later
 * started no build (samchon/ttsc#2449).
 *
 * 1. Write a source right after a report: it starts a build as any edit does,
 *    and is read as it is then, since the report waits for no reading.
 * 2. Report an edit that adds no import: nothing is asked again. One that adds a
 *    silent import asks once. Changing its importer asks again (#3072).
 * 3. Install the declarations: their event starts one build.
 * 4. Report the declarations as a member: the import is answered and the places
 *    are given up.
 *
 * @evidence contracts/testing.md#behavioral-verification The production topology reads real sources and configs, and an authored event reaches it through a watcher it holds.
 * @evidence contracts/testing.md#independent-expectations The case writes every import, so it knows which edit moves them.
 * @evidence contracts/testing.md#distinguishing-cases A body edit beside one that adds, moves or removes an import, and declarations that appear beside ones that are a member. Which imports are silent has units of its own.
 * @evidence contracts/testing.md#execution-ownership In-process topologies over test-owned directories with recorded subscriptions; the compiler's answer is authored and no process starts.
 */
export async function test_watch_topology_asks_for_imports_no_diagnostic_names(): Promise<void> {
  const { declarations, install, installed, open, write } =
    authorSilentImports();
  install("typed", "index.d.ts");
  const ledger = new TestFailureLedger();

  // The build is reported once the call returns, so no source is read before.
  await ledger.rowAsync("a source written after the report", async () => {
    const later = open("later", { strict: false }, "main.ts", "export {};\n");
    try {
      later.tell();
      write(later.main, UNTYPED_BINDING);
      // The watchers just opened announce nothing older than themselves, so
      // their registration reads each member once more, after this turn, and
      // reports it.
      assert.deepEqual(await later.settled(), [
        { kind: "compiler", path: later.main },
      ]);
      assert.equal(later.asked(), 1, "the sources are read after the report");
    } finally {
      later.topology.close();
    }
  });

  await ledger.rowAsync("another importer", async () => {
    const effect = 'import "untyped";\n';
    const origins = open("origins", {}, "nested/main.ts", effect);
    try {
      assert.deepEqual(await origins.report(), []);
      assert.equal(origins.asked(), 1);
      const update = async (file: string, value: string): Promise<void> => {
        write(file, value);
        deliverWatchEvent(origins.recorder.watchers, file, "change");
        assert.equal((await origins.settled()).length, 1);
        assert.deepEqual(await origins.report(), []);
      };
      await update(origins.own, effect);
      assert.equal(
        origins.asked(),
        2,
        "a second importer needs its own lookup",
      );
      await update(origins.main, "export {};\n");
      assert.equal(origins.asked(), 3, "the first importer left");
      await update(origins.own, `${effect}export const n = 1;\n`);
      assert.equal(origins.asked(), 3, "a body edit keeps the same lookup");
    } finally {
      origins.topology.close();
    }
  });

  await ledger.rowAsync("edits until the declarations join", async () => {
    const typed = 'import "typed";\n';
    const watch = open("edits", { strict: false }, "main.ts", typed);
    const edit = async (text: string): Promise<void> => {
      write(watch.main, text);
      deliverWatchEvent(watch.recorder.watchers, watch.main, "change");
      assert.equal((await watch.settled()).length, 1, "an edit builds");
      assert.deepEqual(await watch.report(), []);
    };
    try {
      assert.deepEqual(await watch.report(), []);
      assert.equal(watch.asked(), 0);
      await edit(`${typed}export const one = 1;\n`);
      assert.equal(watch.asked(), 0);
      await edit(UNTYPED_BINDING);
      assert.equal(watch.asked(), 1);
      await edit(`${UNTYPED_BINDING}export const two = 2;\n`);
      assert.equal(watch.asked(), 1, "the same imports ask nothing");
      await edit(`${UNTYPED_BINDING}import "another";\n`);
      assert.equal(watch.asked(), 2, "one more import asks beside the first");
      await edit(UNTYPED_BINDING);
      assert.equal(watch.asked(), 3, "one import less asks for the rest");

      write(declarations, "declare const value: 1;\nexport default value;\n");
      deliverWatchEvent(watch.recorder.watchers, declarations, "rename");
      assert.deepEqual(await watch.settled(), [
        { invalidate: true, kind: "compiler", path: declarations },
      ]);

      watch.members.push(
        write(
          path.join(installed, "@types", "untyped", "index.d.ts"),
          "export {};\n",
        ),
      );
      assert.deepEqual(await watch.report(), []);
      assert.equal(watch.asked(), 3, "a member answers the import");
      assert.ok(
        watch.recorder.watchers.every(
          ({ active, location }) =>
            !active || location !== path.dirname(declarations),
        ),
        "nothing is left to wait for",
      );
    } finally {
      watch.topology.close();
    }
  });
  ledger.throwIfFailed("a silent import was asked for wrongly");
}
