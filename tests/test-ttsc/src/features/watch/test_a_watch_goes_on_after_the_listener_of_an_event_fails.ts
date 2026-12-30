import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { expireAllTimers } from "../../../../utils/src/internal/expireAllTimers";
import { openRefusingWatch } from "../../internal/openRefusingWatch";

const LINUX = { platform: "linux", streams: () => false } as const;
const LOST = "the drive is gone (reload)";

/**
 * Verifies a watch tells what fails while the system delivers an event or ends
 * a watch, and goes on (samchon/ttsc#3978).
 *
 * The system calls these listeners, so nothing above them catches an error. The
 * question how a folder compares letter case can fail there, and the error
 * ended `ttsc --watch`.
 *
 * 1. Refuse that question while an event names a plugin source, by text or by
 *    bytes, or a file in a new folder. The loss is told, together with the word
 *    that everything has to be loaded again.
 * 2. Refuse it while the system ends the watch of a plugin source or of a member.
 *    The loss is told in the same way, and the watch is opened again.
 * 3. Answer the question again. The next edit is reported in each row.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology hears over real files. The case reads what it tells its owner.
 * @evidence contracts/testing.md#independent-expectations The case makes each edit and refuses the question itself, so it knows which event is lost.
 * @evidence contracts/testing.md#distinguishing-cases An error that escapes ends its row at the delivery. One that is swallowed is not told, and one told as a lost member alone leaves an edited plugin unloaded.
 * @evidence contracts/testing.md#execution-ownership A source unit with its own temporary projects, recorded watches and a supplied question. It ends the timers itself and starts no process.
 */
export async function test_a_watch_goes_on_after_the_listener_of_an_event_fails(): Promise<void> {
  const failures = new TestFailureLedger();
  await failures.rowAsync("an event of a plugin source", pluginEvent);
  await failures.rowAsync("an event named in bytes", byteEvent);
  await failures.rowAsync("an event in a new folder", folderEvent);
  await failures.rowAsync("an ended watch of a plugin source", pluginEnded);
  await failures.rowAsync("an ended watch of a member", memberEnded);
  failures.throwIfFailed("a failed listener did more than lose its event");
}

async function pluginEvent(): Promise<void> {
  const watch = await openRefusingWatch({
    backend: LINUX,
    plugins: ["tools/plugin"],
  });
  const { at, changes, state, told, topology } = watch;
  try {
    // 1.
    state.refused = at("tools");
    watch.tell(at("tools/plugin/main.go"), "package first\n");
    assert.deepEqual(told, [LOST]);
    // 3.
    state.refused = undefined;
    watch.tell(at("tools/plugin/main.go"), "package second\n");
    await topology.whenIdle();
    assert.deepEqual(changes, ["plugin tools/plugin/main.go"]);
    assert.equal(told.length, 1);
  } finally {
    watch.close();
  }
}

/** Only a POSIX system names a folder that no text can spell. */
async function byteEvent(): Promise<void> {
  if (process.platform === "win32") return;
  let raw = undefined as Buffer | undefined;
  const watch = await openRefusingWatch({
    backend: LINUX,
    plugins: ["tools/link/src"],
    prepare: (at) => {
      const folder = Buffer.concat([
        Buffer.from(`${at("tools")}/`),
        Buffer.from([0xff, 0x2d, 0x72, 0x61, 0x77]),
      ]);
      try {
        fs.mkdirSync(folder);
      } catch (error) {
        // macOS refuses such a name.
        if ((error as NodeJS.ErrnoException).code !== "EILSEQ") throw error;
        return;
      }
      raw = folder;
      fs.mkdirSync(Buffer.concat([folder, Buffer.from("/src")]));
      fs.symlinkSync(folder, at("tools/link"), "dir");
      fs.writeFileSync(at("tools/link/src/main.go"), "package main\n");
    },
  });
  const { at, changes, state, told, topology } = watch;
  const main = at("tools/link/src/main.go");
  try {
    if (raw === undefined) return;
    const { listener } = watch.watchAt(path.resolve(`${String(raw)}/src`));
    const tell = (text: string): void => {
      fs.writeFileSync(main, text);
      listener("change", Buffer.from("main.go") as unknown as string);
    };
    // 1.
    state.refused = at("tools");
    tell("package first\n");
    assert.deepEqual(told, [LOST]);
    // 3.
    state.refused = undefined;
    tell("package second\n");
    await topology.whenIdle();
    assert.deepEqual(changes, ["plugin tools/link/src/main.go"]);
    assert.equal(told.length, 1);
  } finally {
    watch.close();
    if (raw !== undefined) {
      // Removing a tree by its text cannot reach these names.
      fs.unlinkSync(main);
      fs.unlinkSync(at("tools/link"));
      fs.rmdirSync(Buffer.concat([raw, Buffer.from("/src")]));
      fs.rmdirSync(raw);
    }
  }
}

async function folderEvent(): Promise<void> {
  const watch = await openRefusingWatch({
    // One watch hears the whole project, so an event can name a new folder.
    backend: { platform: "win32", streams: () => true },
    plugins: [],
  });
  const { at, changes, state, told, topology } = watch;
  try {
    // 1.
    fs.mkdirSync(at("app/src/fresh"));
    state.refused = at("app/src/fresh");
    watch.tell(at("app/src/fresh/new.ts"), "export {};\n");
    assert.deepEqual(told, [LOST]);
    // 3.
    state.refused = undefined;
    watch.tell(at("app/src/one.ts"), "export const heard = 1;\n");
    await topology.whenIdle();
    assert.deepEqual(changes, ["compiler app/src/one.ts"]);
    assert.equal(told.length, 1);
  } finally {
    watch.close();
  }
}

async function pluginEnded(): Promise<void> {
  const watch = await openRefusingWatch({
    backend: LINUX,
    plugins: ["tools/plugin"],
  });
  const { at, changes, state, told, topology } = watch;
  try {
    // 2.
    state.refused = at("tools");
    watch.end(at("tools/plugin"));
    assert.deepEqual(told, [LOST]);
    state.refused = undefined;
    expireAllTimers();
    await topology.whenIdle();
    // 3.
    changes.length = 0;
    watch.tell(at("tools/plugin/main.go"), "package next\n");
    await topology.whenIdle();
    assert.deepEqual(changes, ["plugin tools/plugin/main.go"]);
    assert.equal(told.length, 1);
  } finally {
    watch.close();
  }
}

async function memberEnded(): Promise<void> {
  const watch = await openRefusingWatch({
    // Without streams each member has a watch of its own there.
    backend: { platform: "darwin", streams: () => false },
    plugins: [],
  });
  const { at, changes, state, told, topology } = watch;
  const one = at("app/src/one.ts");
  try {
    // 2. A folder that may have been replaced is asked for its letter case again.
    watch.watchAt(at("app")).listener("rename", "src");
    state.refused = at("app/src");
    watch.end(one);
    // Opening the watch again failed, and so did the question what was lost.
    assert.deepEqual(told, ["the drive is gone", LOST]);
    state.refused = undefined;
    await topology.whenIdle();
    expireAllTimers();
    await topology.whenIdle();
    // 3.
    changes.length = 0;
    fs.writeFileSync(one, "export const heard = 1;\n");
    watch.watchAt(one).listener("change", "one.ts");
    await topology.whenIdle();
    assert.deepEqual(changes, ["compiler app/src/one.ts"]);
    assert.equal(told.length, 2);
  } finally {
    watch.close();
  }
}
