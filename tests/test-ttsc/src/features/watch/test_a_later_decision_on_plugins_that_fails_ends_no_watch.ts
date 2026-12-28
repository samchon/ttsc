import assert from "node:assert/strict";
import fs from "node:fs";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { openRefusingWatch } from "../../internal/openRefusingWatch";

const LINUX = { platform: "linux", streams: () => false } as const;

/**
 * Verifies a decision on plugin sources that a later turn takes tells its
 * failure and loses nothing else (samchon/ttsc#3978).
 *
 * The events of one delivery are decided together in a later turn. An error of
 * that turn ended the process, and the events it had taken were gone.
 *
 * 1. Edit two plugin sources, and refuse the question how the folder of one
 *    compares letter case. Its loss is told, with the word that everything has to
 *    be loaded again. The edit of the other source is still reported.
 * 2. Move a link to a plugin source while the source is listed, and refuse the
 *    question in the turn that looks at the link again. The loss is told in the
 *    same way.
 * 3. Answer the question again. The next event of the same source is reported.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology decides over real files and a real link. The case reads what it tells its owner.
 * @evidence contracts/testing.md#independent-expectations The case makes each edit and refuses the question itself, so it knows which source cannot be compared.
 * @evidence contracts/testing.md#distinguishing-cases An error that escapes ends the process. One that ends the whole decision hides the edit of the other source, and one told without the word to load again leaves an edited plugin unloaded.
 * @evidence contracts/testing.md#execution-ownership A source unit with its own temporary projects, recorded watches and a supplied question. It starts no process.
 */
export async function test_a_later_decision_on_plugins_that_fails_ends_no_watch(): Promise<void> {
  const failures = new TestFailureLedger();
  await failures.rowAsync("one of two sources", oneOfTwo);
  await failures.rowAsync("a link that moved", movedLink);
  failures.throwIfFailed("a failed decision lost more than its own source");
}

async function oneOfTwo(): Promise<void> {
  const watch = await openRefusingWatch({
    backend: LINUX,
    plugins: ["tools/plugin", "plugin"],
  });
  const { at, changes, state, told, topology } = watch;
  try {
    // 1.
    watch.tell(at("tools/plugin/main.go"), "package hidden\n");
    watch.tell(at("plugin/main.go"), "package heard\n");
    state.refused = at("tools");
    await topology.whenIdle();
    // The watches could not be compared, and neither could the source.
    assert.deepEqual(told, ["the drive is gone", "the drive is gone (reload)"]);
    assert.deepEqual(changes.splice(0), ["plugin plugin/main.go"]);
    // 3.
    state.refused = undefined;
    watch.tell(at("tools/plugin/main.go"), "package next\n");
    await topology.whenIdle();
    assert.deepEqual(changes, ["plugin tools/plugin/main.go"]);
    assert.equal(told.length, 2);
  } finally {
    watch.close();
  }
}

async function movedLink(): Promise<void> {
  const link = (at: (name: string) => string, target: string): void =>
    fs.symlinkSync(
      at(target),
      at("tools/link"),
      process.platform === "win32" ? "junction" : "dir",
    );
  const watch = await openRefusingWatch({
    backend: LINUX,
    plugins: ["tools/link"],
    prepare: (at) => {
      fs.mkdirSync(at("empty"));
      link(at, "tools/plugin");
    },
  });
  const { at, changes, state, told, topology } = watch;
  try {
    // 2.
    state.listed = (directory) => {
      if (directory !== at("tools/plugin")) return;
      state.listed = undefined;
      fs.unlinkSync(at("tools/link"));
      link(at, "empty");
    };
    topology.setExtraInputs([at("tools/link"), at("plugin")]);
    assert.equal(state.listed, undefined, "the source was listed");
    state.refused = at("tools");
    await topology.whenIdle();
    assert.deepEqual([changes, told], [[], ["the drive is gone (reload)"]]);
    // 3.
    state.refused = undefined;
    watch.watchAt(at("tools")).listener("rename", "link");
    await topology.whenIdle();
    assert.deepEqual(changes, ["plugin tools/link"]);
    assert.equal(told.length, 1);
  } finally {
    watch.close();
  }
}
