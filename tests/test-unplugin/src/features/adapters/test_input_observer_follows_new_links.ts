import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createInputObserver } from "../../../../../packages/unplugin/src/core/observer/createInputObserver";
import { TestProject } from "../../../../utils/src/TestProject";
import { observerWaves } from "../../internal/observerWaves";

/**
 * Verifies a new directory link covers a still-missing input (#3316).
 *
 * 1. Register two owners below an ordinary or absent directory.
 * 2. Introduce a link, remove it and introduce another empty target.
 * 3. Withdraw one owner and create the file behind the new link.
 * 4. Deliver only the target event or the fallback tick after a refusal.
 *
 * @evidence contracts/testing.md#behavioral-verification Real directory links change while the observer owns a false file-existence predicate. Watch acquisition, release and owner reports expose its coverage.
 * @evidence contracts/testing.md#independent-expectations Neither empty target changes the answer. Only the remaining owner depends on the created file. Another scope receives no event.
 * @evidence contracts/testing.md#distinguishing-cases Named and anonymous notifications exercise cached ordinary and absent parents. The idle poll distinguishes native coverage from unconditional polling. A refused watch still owes a report.
 * @evidence contracts/testing.md#execution-ownership Each case owns temporary directories, links, observer and callbacks. The unit drives the poll and waits for queued observer waves before disposal.
 */
export async function test_input_observer_follows_new_links(): Promise<void> {
  for (const anonymous of [false, true]) {
    const base = fs.realpathSync.native(TestProject.tmpdir("ttsc-new-link-"));
    const project = path.join(base, "project");
    const first = path.join(base, "first");
    const second = path.join(base, "second");
    const other = path.join(base, "other");
    for (const directory of [project, first, second, other])
      fs.mkdirSync(directory);
    const kind = process.platform === "win32" ? "junction" : "dir";
    const root = anonymous ? path.join(base, "alias") : project;
    const link = path.join(project, "linked");
    if (anonymous) fs.symlinkSync(project, root, kind);
    else fs.mkdirSync(link);
    const owner = path.join(project, "owner");
    const withdrawn = path.join(project, "withdrawn");
    const missing = (directory: string) => {
      const file = path.join(directory, "input.ts");
      return {
        file,
        evidence: {
          identity: file,
          missing: true,
          state: {
            codec: "predicates" as const,
            observation: { fileExists: false },
          },
        },
      };
    };
    const watches = new Map<string, (file: string | null) => void>();
    const reports: string[] = [];
    let poll!: () => void;
    const observer = createInputObserver(
      ({ reload }) => reports.push(...reload),
      {
        caseSensitive: () => true,
        watch(directory, notify) {
          if (anonymous && directory === second) throw new Error("refused");
          watches.set(directory, (file) => notify("rename", file));
          return {
            close() {
              watches.delete(directory);
            },
          };
        },
        poll(listener) {
          poll = listener;
          return { close() {} };
        },
      },
    );
    try {
      observer.open(root, false);
      observer.replace(owner, [missing(link)]);
      observer.replace(withdrawn, [missing(link)]);
      observer.replace(other, [missing(other)]);
      const unrelated = watches.get(other);
      assert.ok(unrelated);
      fs.writeFileSync(path.join(other, "input.ts"), "silent");
      const notify = async () => {
        watches.get(root)!(anonymous ? null : "linked");
        await observerWaves();
        assert.deepEqual(reports, []);
        assert.equal(watches.get(other), unrelated);
      };
      if (!anonymous) fs.rmdirSync(link);
      fs.symlinkSync(first, link, kind);
      await notify();
      assert.ok(watches.has(first), "a new link never covered its target");
      fs.unlinkSync(link);
      await notify();
      assert.ok(!watches.has(first), "a departed target stayed open");
      fs.symlinkSync(second, link, kind);
      await notify();
      assert.equal(watches.has(second), !anonymous);
      observer.forget(withdrawn);
      fs.writeFileSync(path.join(second, "input.ts"), "created");
      poll();
      if (!anonymous) {
        assert.deepEqual(reports, [], "a healthy target was polled");
        watches.get(second)!("input.ts");
        await observerWaves();
      }
      assert.deepEqual(reports, [owner]);
      assert.ok(!watches.has(second));
    } finally {
      await observer.dispose();
      if (fs.existsSync(link) && fs.lstatSync(link).isSymbolicLink())
        fs.unlinkSync(link);
      if (anonymous) fs.unlinkSync(root);
    }
    assert.equal(watches.size, 0);
  }
}
