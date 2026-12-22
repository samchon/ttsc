import assert from "node:assert/strict";
import path from "node:path";

import type { InputEntry } from "../../../../../packages/unplugin/src/core/observer/InputEntry";
import type { WatchScope } from "../../../../../packages/unplugin/src/core/observer/WatchScope";
import { createOwnWriteFilter } from "../../../../../packages/unplugin/src/core/observer/createOwnWriteFilter";
import { createPendingInputs } from "../../../../../packages/unplugin/src/core/observer/createPendingInputs";

/**
 * Verifies a burst of events visits each registered input once, not once per
 * event (samchon/ttsc#2339).
 *
 * A checkout or a plugin build sends thousands of events in one turn. Each one
 * walked every input of its scope, or of the project when ttsc itself had
 * written the file, and the server answered nothing meanwhile.
 *
 * 1. Mark a scope 1,000 times: no input is visited until the wave is taken, which
 *    holds each input once, also one that was owed by itself.
 * 2. Remove an input, register another and close a second scope before the wave:
 *    it holds the inputs of that moment, and nothing stays owed.
 * 3. Ask about 1,000 writes of ttsc's own: the inputs are walked once. An input
 *    registered there changes the answer, and its removal restores it.
 *
 * @evidence contracts/testing.md#behavioral-verification Runs the two collections the observer decides events with and reads the inputs they return and the decisions they make.
 * @evidence contracts/testing.md#independent-expectations Visits are counted by the test's own iterables, and the expected waves are the authored entries.
 * @evidence contracts/testing.md#distinguishing-cases Marked, singly owed, removed, late and released inputs; an empty scope; writes inside, outside and beside an input, under both spellings.
 * @evidence contracts/testing.md#execution-ownership A source unit over plain objects; no file, watcher or timer. The observer cases cover the wiring over real files.
 */
export function test_input_observer_event_burst_visits_each_input_once(): void {
  // 1. Events mark the scope alone.
  const inputs = Array.from({ length: 50 }, (_, i) => entryOf(`input-${i}.ts`));
  const scope = scopeOf(inputs);
  const pending = createPendingInputs();
  assert.equal(pending.empty(), true);
  for (let event = 0; event < 1_000; ++event) pending.mark(scope);
  pending.add(inputs[3]!);
  assert.equal(scope.entries.visits, 0, "an event visits no input");
  assert.equal(pending.empty(), false);
  const wave = pending.take();
  assert.equal(scope.entries.visits, inputs.length);
  assert.equal(wave.length, inputs.length, "each input is owed once");
  assert.deepEqual(new Set(wave), new Set(inputs));
  assert.equal(pending.empty(), true, "a taken wave leaves nothing owed");

  // 2. The wave holds what the observer holds when it starts.
  const removed = inputs[0]!;
  const late = entryOf("late.ts");
  const closed = scopeOf([entryOf("closed.ts")]);
  pending.mark(scope);
  pending.mark(closed);
  pending.add(removed);
  scope.entries.delete(removed);
  pending.remove(removed);
  scope.entries.add(late);
  pending.release(closed);
  assert.deepEqual(
    new Set(pending.take()),
    new Set([...inputs.slice(1), late]),
  );
  pending.mark(scopeOf([]));
  assert.equal(pending.empty(), true, "a scope without inputs owes nothing");
  pending.mark(scope);
  pending.add(late);
  pending.clear();
  assert.equal(pending.empty(), true);

  // 3. The answer about ttsc's own directory is kept until the inputs change.
  const own = [path.resolve("project/cache"), path.resolve("project/records")];
  const registered = new CountedSet(inputs);
  const filter = createOwnWriteFilter(() => registered);
  for (let event = 0; event < 1_000; ++event)
    assert.equal(
      filter.passesOver(own, path.join(own[0]!, `object-${event}`)),
      true,
    );
  assert.equal(registered.visits, inputs.length, "one walk answers a burst");
  assert.equal(
    filter.passesOver(own, path.resolve("project/cached.ts")),
    false,
    "a path outside the directories is heard",
  );
  const linked = entryOf("elsewhere/input.ts");
  linked.physical = path.join(own[0]!, "input.ts");
  for (const inside of [entryOf("cache/input.ts"), linked]) {
    registered.add(inside);
    filter.inputsChanged();
    assert.equal(
      filter.passesOver(own, path.join(own[0]!, "object")),
      false,
      "a directory holding an input is heard",
    );
    assert.equal(
      filter.passesOver(own, path.join(own[1]!, "record")),
      true,
      "each directory has its own answer",
    );
    registered.delete(inside);
    filter.inputsChanged();
    assert.equal(filter.passesOver(own, path.join(own[0]!, "object")), true);
  }
}

/** A set that counts the elements its iterations yield. */
class CountedSet<T> extends Set<T> {
  public visits = 0;

  public override *[Symbol.iterator](): SetIterator<T> {
    for (const value of super.values()) {
      ++this.visits;
      yield value;
    }
  }
}

function entryOf(name: string): InputEntry {
  return {
    admittedAt: 0,
    aliases: new Set(),
    conditions: new Map(),
    fallback: false,
    file: path.resolve("project", name),
    links: new Set(),
    renameAliases: new Set(),
    scopeDirectories: new Map(),
    scopes: new Set(),
  };
}

function scopeOf(
  entries: InputEntry[],
): WatchScope & { entries: CountedSet<InputEntry> } {
  return {
    directories: new Map(),
    entries: new CountedSet(entries),
    failed: false,
    lastEventAt: 0,
    pinned: true,
    root: path.resolve("project"),
    startedAt: 0,
  };
}
