import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { pluginSourceProofStorage } from "../../../../../packages/ttsc/src/plugin/internal/source/pluginSourceProofStorage";
import { hostToolDirectory } from "../../../../../packages/unplugin/src/core/bridge/hostToolDirectory";
import type { InputEntry } from "../../../../../packages/unplugin/src/core/observer/InputEntry";
import { createInputObserver } from "../../../../../packages/unplugin/src/core/observer/createInputObserver";
import { createOwnWriteFilter } from "../../../../../packages/unplugin/src/core/observer/createOwnWriteFilter";
import { TestProject } from "../../../../utils/src/TestProject";
import { observerWaves } from "../../internal/observerWaves";

/**
 * Verifies the input observer passes over the writes ttsc itself makes for a
 * project, and still hears every input (samchon/ttsc#1952).
 *
 * Every native event rechecks the scope's inputs, and proving a plugin source
 * writes a clock reference, identities and answers into the source-build cache
 * inside the project, while the bridge moves records below the adapter's own
 * directory. Hearing those writes made each check schedule the next, and an
 * idle watch session kept a CPU core busy.
 *
 * 1. Register a project input, change it on disk without its own event, and emit
 *    events for a clock probe in the cache and a record move: neither rechecks,
 *    so the change stays unreported.
 * 2. Emit the input's own event: its owner reloads.
 * 3. Register an input that lies inside the cache, change it, and emit its event:
 *    a directory holding an input is still heard.
 * 4. Open over a cache that cannot be named, remove what blocks it, and emit a
 *    write there before and after: only the later one is passed over.
 * 5. Ask the filter itself for each place an input's two spellings can lie, and
 *    count its visits of the inputs.
 *
 * @evidence contracts/testing.md#behavioral-verification Drives the actual createInputObserver through its watch seam over real temporary files, and reads the owners it reports.
 * @evidence contracts/testing.md#independent-expectations A change can only be reported by a recheck, so an unreported change proves the passed-over events rechecked nothing, and the input's own event proves the observer still hears it.
 * @evidence contracts/testing.md#distinguishing-cases Writes in the source-build cache and in the record directory, an input outside both, and an input inside the cache.
 * @evidence contracts/testing.md#execution-ownership A source unit with a capturing watch double and no polling tick; disposal in finally owns every handle.
 */
export async function test_input_observer_passes_over_ttsc_own_writes(): Promise<void> {
  const root = TestProject.createProject({
    "input.ts": "export const value = 1;\n",
  });
  const input = path.join(root, "input.ts");
  const cache = pluginSourceProofStorage(root);
  const records = path.join(hostToolDirectory(root), "records");
  const reports: string[][] = [];
  const emits: ((eventType: string, file: string | null) => void)[] = [];
  const observer = createInputObserver(
    ({ reload, invalidate }) => reports.push([...reload, ...invalidate]),
    {
      caseSensitive: () => process.platform !== "win32",
      poll: () => ({ close: () => undefined }),
      watch: (_root, listener) => {
        emits.push(listener);
        return { close: () => undefined };
      },
    },
  );
  const emit = (eventType: string, file: string): void => {
    for (const listener of emits) listener(eventType, file);
  };
  const settled = async (): Promise<string[][]> => {
    await observerWaves();
    return reports.splice(0);
  };
  try {
    observer.open(root, false);
    observer.replace(path.join(root, "owner"), [{ file: input }]);
    assert.deepEqual(await settled(), []);
    assert.ok(emits.length !== 0, "the project scope is watched");

    // 1. ttsc's own writes recheck nothing.
    fs.writeFileSync(input, "export const value = 2;\n");
    emit("rename", path.join(cache, "identities", "clock-1-a.probe"));
    emit("change", path.join(cache, "identities", "0123.json"));
    emit("change", path.join(records, "0123.json"));
    assert.deepEqual(
      await settled(),
      [],
      "a write of ttsc's own reports nothing, even with an input changed",
    );

    // 2. The input's own event is heard.
    emit("change", input);
    assert.deepEqual(await settled(), [[path.join(root, "owner")]]);

    // 3. A directory holding an input is still heard.
    const inside = path.join(cache, "answers", "input.json");
    fs.mkdirSync(path.dirname(inside), { recursive: true });
    fs.writeFileSync(inside, "1\n");
    // Answered for the inputs of now, which the next registration changes.
    emit("change", path.join(cache, "identities", "clock-1-c.probe"));
    assert.deepEqual(await settled(), []);
    observer.replace(path.join(root, "inside-owner"), [{ file: inside }]);
    assert.deepEqual(await settled(), []);
    fs.writeFileSync(inside, "2\n");
    emit("change", path.join(cache, "identities", "clock-1-b.probe"));
    assert.deepEqual(
      await settled(),
      [[path.join(root, "inside-owner")]],
      "the cache holding an input is not passed over",
    );
  } finally {
    await observer.dispose();
  }
  await assertLateCacheIsNamed();
  assertEitherSpellingHoldsADirectory();
}

/**
 * An input linked into a written directory lies there under its physical
 * spelling only. Each directory's answer visits the inputs once until they
 * change.
 */
function assertEitherSpellingHoldsADirectory(): void {
  const root = path.resolve("/project");
  const cache = path.join(root, "cache");
  const records = path.join(root, "records");
  const written = path.join(cache, "answer.json");
  const outside = path.join(root, "input.json");
  const inside = path.join(cache, "input.json");
  let entries: { file: string; physical?: string }[] = [];
  let visits = 0;
  const filter = createOwnWriteFilter(() => {
    visits += 1;
    return entries as InputEntry[];
  });
  for (const [label, inputs, passed] of [
    ["no input", [], true],
    ["outside", [{ file: outside }], true],
    ["outside twice", [{ file: outside, physical: outside }], true],
    ["a sibling name", [{ file: `${cache}-other` }], true],
    ["inside", [{ file: inside }], false],
    ["linked from inside", [{ file: inside, physical: outside }], false],
    ["linked into it", [{ file: outside, physical: inside }], false],
    ["the second input", [{ file: outside }, { file: inside }], false],
  ] as const) {
    entries = [...inputs];
    filter.inputsChanged();
    visits = 0;
    for (let event = 0; event < 3; ++event) {
      assert.equal(filter.passesOver([records, cache], written), passed, label);
      assert.equal(
        filter.passesOver([records, cache], path.join(records, "a.json")),
        true,
        `${label}: the other directory`,
      );
      assert.equal(filter.passesOver([records, cache], outside), false, label);
    }
    assert.equal(visits, 2, `${label}: one visit per written directory`);
  }
}

/**
 * A file stands where the cache belongs while the observer opens, so the cache
 * has no name yet. It has one once the file is gone, and no reopening says so.
 */
async function assertLateCacheIsNamed(): Promise<void> {
  const root = fs.realpathSync.native(
    TestProject.createProject({
      "input.ts": "1",
      "node_modules/.cache": "",
      "package.json": "{}",
    }),
  );
  const input = path.join(root, "input.ts");
  const owner = path.join(root, "owner");
  const blocked = path.join(root, "node_modules", ".cache");
  const written = path.join(blocked, "ttsc", "identities", "0123.json");
  assert.throws(() => pluginSourceProofStorage(root), /unsafe/);
  const reports: string[][] = [];
  let emit!: (eventType: string, file: string | null) => void;
  const observer = createInputObserver(
    ({ reload }) => reports.push([...reload]),
    {
      caseSensitive: () => process.platform !== "win32",
      poll: () => ({ close: () => undefined }),
      watch: (_root, listener) => {
        emit = listener;
        return { close: () => undefined };
      },
    },
  );
  try {
    observer.open(root, false);
    for (const [text, named] of [
      ["2", false],
      ["3", true],
    ] as const) {
      if (named) fs.rmSync(blocked);
      observer.replace(owner, [{ file: input }]);
      fs.writeFileSync(input, text);
      emit("change", written);
      await observerWaves();
      assert.deepEqual(reports.splice(0), named ? [] : [[owner]]);
    }
    emit("change", input);
    await observerWaves();
    assert.deepEqual(reports, [[owner]]);
  } finally {
    await observer.dispose();
  }
}
