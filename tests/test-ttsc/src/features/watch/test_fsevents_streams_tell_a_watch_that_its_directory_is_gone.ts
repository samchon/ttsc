import assert from "node:assert/strict";
import path from "node:path";

import { FseventsStreams } from "../../../../../packages/ttsc/src/launcher/internal/watch/FseventsStreams";
import { FakeFseventsBinding } from "../../internal/FakeFseventsBinding";

/**
 * Verifies a watch hears that its own directory was removed or moved.
 *
 * FSEvents names a removed tree by its top alone. Only the watches above got
 * that event, so an import that ended at a file of a removed package started no
 * build on macOS (samchon/ttsc#2906).
 *
 * 1. Open one stream with watches on a package, on a directory below it, on a
 *    sibling whose name starts alike and on the directory of packages.
 * 2. Remove the package and move it: the watches on it and below hear the names of
 *    their own directories, and the sibling hears nothing. Remove the stream's
 *    own root: every watch hears it.
 * 3. Create and edit the package, then remove and rename a file at its path: only
 *    the watch above hears each.
 * 4. Create the package again with a removal flag that FSEvents kept: its watches
 *    are told once more and stay open.
 * 5. Close the deeper watch from the listener of the other one: it hears nothing.
 *
 * @evidence contracts/testing.md#behavioral-verification FseventsStreams dispatches injected native flags to real subscriptions, and the whole order of heard events is compared.
 * @evidence contracts/testing.md#independent-expectations The authored tree fixes which directories a removal takes along; the flags are the literal ones FSEvents documents.
 * @evidence contracts/testing.md#distinguishing-cases A removal and a move against a creation and an edit, a directory against a file, the lost directories against a sibling, and a watch closed meanwhile. On the unrepaired code only the watch above hears anything.
 * @evidence contracts/testing.md#execution-ownership This source unit opens an injected FakeFseventsBinding stream; it loads no fsevents binding and opens no OS watch.
 */
export const test_fsevents_streams_tell_a_watch_that_its_directory_is_gone =
  (): void => {
    const root = path.resolve("fsevents-gone", "node_modules");
    const gone = path.join(root, "gone");
    const binding = new FakeFseventsBinding();
    const registry = new FseventsStreams(binding);
    let events: Array<[string, string, string | null]> = [];
    let onDirectory = (): void => undefined;
    const open = (title: string, location: string, recursive: boolean) =>
      registry.open(location, recursive, (event, name) => {
        events.push([title, event, name]);
        if (title === "itself") onDirectory();
      });
    const watches = [
      open("above", root, false),
      open("itself", gone, false),
      open("sibling", path.join(root, "gone-not"), false),
    ];
    const below = open("below", path.join(gone, "lib"), true);
    assert.equal(binding.streams.length, 1);
    const heard = (location: string, flags: number): typeof events => {
      events = [];
      binding.emit(0, location, flags);
      return events;
    };
    const above = (event: string): typeof events => [["above", event, "gone"]];
    const all: typeof events = [
      ...above("rename"),
      ["itself", "rename", "gone"],
      ["below", "rename", "lib"],
    ];

    // 2.
    assert.deepEqual(heard(gone, 0x20000 | 0x200), all, "removed");
    assert.deepEqual(heard(gone, 0x20000 | 0x800), all, "moved");
    assert.deepEqual(
      heard(root, 0x20000 | 0x200)
        .map(([title, event, name]) => `${title} ${event} ${name}`)
        .sort(),
      [
        "above rename node_modules",
        "below rename lib",
        "itself rename gone",
        "sibling rename gone-not",
      ],
    );

    // 3.
    assert.deepEqual(heard(gone, 0x20000 | 0x100), above("rename"), "created");
    assert.deepEqual(heard(gone, 0x20000 | 0x400), above("change"), "edited");
    assert.deepEqual(heard(gone, 0x10000 | 0x200), above("rename"), "a file");
    assert.deepEqual(heard(gone, 0x10000 | 0x800), above("rename"), "saved");

    // 4.
    assert.deepEqual(heard(gone, 0x20000 | 0x100 | 0x200), all, "a kept flag");
    assert.equal(binding.streams[0]!.stops, 0);

    // 5.
    onDirectory = () => below.close();
    assert.deepEqual(heard(gone, 0x20000 | 0x200), all.slice(0, 2));
    for (const watch of watches) watch.close();
    assert.equal(binding.streams[0]!.stops, 1);
  };
