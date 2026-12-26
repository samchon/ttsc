import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createInputObserver } from "../../../../../packages/unplugin/src/core/observer/createInputObserver";
import { projectMembershipDigest } from "../../../../../packages/unplugin/src/core/transform/project/projectMembershipDigest";
import { walkProjectInputs } from "../../../../../packages/unplugin/src/core/transform/project/walkProjectInputs";
import type { TtscWatchInput } from "../../../../../packages/unplugin/src/core/transform/watch/TtscWatchInput";
import { readProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";
import { TestProject } from "../../../../utils/src/TestProject";
import { observerWaves } from "../../internal/observerWaves";

/**
 * Verifies each owner releases all conditions sharing a spelling (#3253).
 *
 * 1. Register a membership and a directory predicate in both orders.
 * 2. Replace one owner and forget the other, checking admission and polling.
 * 3. Keep one shared membership through a failed delivery by another owner.
 *
 * @evidence contracts/testing.md#behavioral-verification A real project walk supplies the membership. The observer decides directory admission, poll lifetime and which owners hear the new file.
 * @evidence contracts/testing.md#independent-expectations A directory predicate alone never asks to watch descendants. The last owner releases polling. Only a current membership owner hears a root addition.
 * @evidence contracts/testing.md#distinguishing-cases Both orders expose last-key replacement. A shared owner, a duplicate and an omitted recovery input distinguish exact release from blanket deletion.
 * @evidence contracts/testing.md#execution-ownership This unit owns its temporary files, supplied callbacks and disposal. It runs no host or native watcher.
 */
export async function test_input_observer_releases_overlapping(): Promise<void> {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-overlapping-conditions-"),
  );
  TestProject.writeFiles(root, {
    "src/main.ts": "before",
    "tsconfig.json": JSON.stringify({ include: ["src"] }),
  });
  const source = path.join(root, "src");
  const file = path.join(source, "main.ts");
  const policy = readProjectMembershipPolicy(path.join(root, "tsconfig.json"));
  const { directories } = walkProjectInputs(root, undefined, policy);
  const membership: TtscWatchInput = {
    file: root,
    evidence: {
      identity: root,
      missing: false,
      state: {
        codec: "membership",
        digest: projectMembershipDigest(policy, directories),
        directories: directories.map((entry) => entry.path),
        policy,
      },
    },
  };
  const predicate: TtscWatchInput = {
    file: root,
    evidence: {
      identity: root,
      missing: false,
      state: { codec: "predicates", observation: { directoryExists: true } },
    },
  };
  const a = path.join(root, "a");
  const b = path.join(root, "b");
  let admits!: (directory: string) => boolean;
  let emit!: (event: string, file: string | null) => void;
  let pollers = 0;
  const reloaded: string[] = [];
  const invalidated: string[] = [];
  const trees: string[] = [];
  const observer = createInputObserver(
    ({ reload, invalidate }) => {
      reloaded.push(...reload);
      invalidated.push(...invalidate);
    },
    {
      caseSensitive: () => true,
      poll() {
        ++pollers;
        return {
          close() {
            --pollers;
          },
        };
      },
      watch(_scope, listener, _fail, admit) {
        emit = listener;
        admits = admit!;
        return {
          close() {},
          track(name, subtree) {
            if (subtree) trees.push(name);
          },
        };
      },
    },
  );
  try {
    observer.open(root, false);
    observer.replace(a, [membership, predicate]);
    assert.equal(admits(source), true);
    observer.replace(a, [predicate]);
    assert.equal(
      admits(source),
      false,
      "withdrawn membership still admitted a directory",
    );
    assert.equal(pollers, 1);
    observer.forget(a);
    assert.equal(pollers, 0);

    observer.replace(b, [predicate, membership]);
    observer.forget(b);
    assert.equal(pollers, 0, "withdrawn predicate still held the poller");

    observer.open(root, true);
    observer.replace(a, [membership, predicate, membership, { file }]);
    observer.replace(b, [membership]);
    observer.replace(a, [], true);
    trees.length = 0;
    observer.open(root, false);
    assert.deepEqual(trees, [root]);
    await observerWaves();
    assert.deepEqual(invalidated, []);
    assert.deepEqual(reloaded, []);
    const added = path.join(source, "another.ts");
    fs.writeFileSync(added, "new root");
    emit("rename", added);
    await observerWaves();
    assert.deepEqual(invalidated, [b]);
    assert.deepEqual(reloaded, []);
    fs.writeFileSync(file, "recovered");
    emit("change", file);
    await observerWaves();
    assert.deepEqual(reloaded, [a]);
    observer.forget(a);
    observer.forget(b);
    assert.equal(pollers, 0);
  } finally {
    await observer.dispose();
  }
}
