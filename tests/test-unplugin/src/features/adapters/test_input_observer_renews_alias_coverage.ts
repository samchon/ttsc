import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { hostToolDirectory } from "../../../../../packages/unplugin/src/core/bridge/hostToolDirectory";
import { createInputObserver } from "../../../../../packages/unplugin/src/core/observer/createInputObserver";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { observerWaves } from "../../internal/observerWaves";

/**
 * Verifies aliases keep coverage when an input's condition stays true (#3350).
 *
 * 1. Turn an external parent into a link to an empty directory.
 * 2. Replace an input by a hard link or file symlink and edit its target.
 * 3. Create a missing target behind a dangling link or in a record directory.
 * 4. Check owner withdrawal, native handle counts and fallback retirement.
 *
 * @evidence contracts/testing.md#behavioral-verification Real files change while the observer receives only the authored event or poll tick. The observer decides which scopes to open and which owners to report.
 * @evidence contracts/testing.md#independent-expectations Empty targets preserve absence. A link to an existing file preserves existence. Writing through a second name changes the original bytes. Only the retained owner should hear the change.
 * @evidence contracts/testing.md#distinguishing-cases External siblings share one target across a burst and a ready replay. A healthy target needs no poll. Real hard links and directory links run on all hosts. File symlinks run outside Windows where they need no special permission.
 * @evidence contracts/testing.md#execution-ownership The test owns its temporary paths, captured watch and poll callbacks and observer. No native watcher, process or adapter runs.
 */
export async function test_input_observer_renews_alias_coverage(): Promise<void> {
  const base = fs.realpathSync.native(TestProject.tmpdir("ttsc-alias-"));
  const project = path.join(base, "project");
  const external = path.join(base, "external");
  const target = path.join(base, "target");
  const records = path.join(hostToolDirectory(project), "records");
  for (const directory of [external, target, records])
    fs.mkdirSync(directory, { recursive: true });
  const kind = process.platform === "win32" ? "junction" : "dir";
  const owner = path.join(project, "owner");
  const other = path.join(project, "other");
  const exists = (file: string, present = false) => ({
    file,
    evidence: {
      identity: file,
      missing: !present,
      state: {
        codec: "predicates" as const,
        observation: { fileExists: present },
      },
    },
  });
  const watches = new Map<string, (type: string, key: string | null) => void>();
  const reports: string[] = [];
  let opens = 0;
  let poll!: () => void;
  let pollers = 0;
  const observer = createInputObserver(
    ({ reload }) => reports.push(...reload),
    {
      caseSensitive: () => true,
      watch(directory, notify) {
        assert.ok(!watches.has(directory));
        ++opens;
        watches.set(directory, notify);
        return {
          close() {
            watches.delete(directory);
          },
        };
      },
      poll(listener) {
        poll = listener;
        ++pollers;
        return {
          close() {
            --pollers;
          },
        };
      },
    },
  );
  try {
    observer.open(project, false);
    const ledger = new TestFailureLedger();
    for (const event of ["rename", "anonymous", "change"]) {
      await ledger.rowAsync(`external link ${event}`, async () => {
        const link = path.join(external, "sub");
        const actual = path.join(target, "a.ts");
        const files = ["a.ts", "b.ts"].map((name) =>
          exists(path.join(link, name)),
        );
        try {
          observer.replace(other, [exists(path.join(external, "other.ts"))]);
          if (event !== "rename") fs.mkdirSync(link);
          observer.replace(owner, files);
          observer.replace(other, files);
          if (event !== "rename") fs.rmdirSync(link);
          fs.symlinkSync(target, link, kind);
          const notify = watches.get(external)!;
          const before = opens;
          for (let i = 0; i < 100; ++i)
            notify(
              event === "change" ? "change" : "rename",
              event === "anonymous" ? null : "sub",
            );
          await observerWaves();
          assert.ok(
            watches.has(target),
            "external link target stayed unwatched",
          );
          assert.equal(opens - before, 1, "one target for both siblings");
          assert.equal(watches.get(external), notify);
          assert.equal(pollers, 1);
          assert.deepEqual(reports, []);
          observer.forget(other);
          fs.writeFileSync(actual, "created");
          poll();
          assert.deepEqual(reports, [], "the healthy target was polled");
          watches.get(target)!("rename", "a.ts");
          await observerWaves();
          assert.deepEqual(reports.splice(0), [owner]);
          assert.ok(watches.has(target), "the second sibling needs coverage");
          observer.forget(owner);
          assert.equal(watches.size, 1);
          assert.equal(pollers, 0);
        } finally {
          observer.forget(other);
          observer.forget(owner);
          reports.length = 0;
          fs.rmSync(actual, { force: true });
          fs.rmSync(link, { force: true, recursive: true });
        }
      });
    }
    ledger.throwIfFailed("external link renewal event rows failed");

    const leaf = path.join(project, "leaf.ts");
    const remote = path.join(target, "remote.ts");
    const notify = watches.get(project)!;
    fs.writeFileSync(leaf, "before");
    fs.writeFileSync(remote, "before");
    observer.replace(owner, [{ file: leaf }]);
    fs.unlinkSync(leaf);
    fs.linkSync(remote, leaf);
    notify("change", "leaf.ts");
    await observerWaves();
    assert.deepEqual(reports, []);
    fs.writeFileSync(remote, "after");
    poll();
    assert.deepEqual(reports.splice(0), [owner], "hard link coverage");
    fs.unlinkSync(leaf);

    if (process.platform !== "win32") {
      fs.writeFileSync(leaf, "after");
      observer.replace(owner, [exists(leaf, true)]);
      fs.unlinkSync(leaf);
      fs.symlinkSync(remote, leaf);
      notify("rename", null);
      await observerWaves();
      assert.deepEqual(reports, []);
      assert.ok(watches.has(target), "file link target stayed unwatched");
      fs.unlinkSync(remote);
      watches.get(target)!("rename", "remote.ts");
      await observerWaves();
      assert.deepEqual(reports.splice(0), [owner]);
      observer.replace(owner, [exists(leaf)]);
      fs.writeFileSync(remote, "restored");
      poll();
      assert.deepEqual(reports.splice(0), [owner], "dangling file link");
      fs.unlinkSync(leaf);
    }

    const alias = path.join(project, "alias");
    fs.symlinkSync(records, alias, kind);
    observer.replace(owner, [exists(path.join(alias, "input.ts"))]);
    const input = path.join(records, "input.ts");
    fs.writeFileSync(input, "created");
    notify("rename", input);
    await observerWaves();
    assert.deepEqual(reports.splice(0), [owner], "filtered target event");
    fs.unlinkSync(alias);
  } finally {
    await observer.dispose();
  }
  assert.equal(watches.size, 0);
  assert.equal(pollers, 0);
}
