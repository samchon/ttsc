import assert from "node:assert/strict";
import path from "node:path";

import { FseventsStreams } from "../../../../../packages/ttsc/src/launcher/internal/watch/FseventsStreams";
import { FakeFseventsBinding } from "../../internal/FakeFseventsBinding";

/**
 * Verifies a watch of the disk's root for its own entries leaves every other
 * stream alone.
 *
 * A plugin named through a link such as `/var` has the directory of that link
 * watched, which is the root of the disk. A stream there hears every change on
 * the disk, and it took over the project's own stream (samchon/ttsc#2962).
 *
 * 1. Watch a project, then the disk's root without what lies deeper: one native
 *    stream serves the project, and nothing took it over.
 * 2. Edit a file: the project hears it, and the root's watch does not.
 * 3. Close the root's watch twice and edit again: the project still hears it.
 * 4. Watch the root with everything below it: that stream opens and takes over.
 *
 * @evidence contracts/testing.md#behavioral-verification FseventsStreams.open serves both watches over an injected binding, and the opened roots, the stops and the whole event vectors are compared.
 * @evidence contracts/testing.md#independent-expectations The authored project and the native root of the working directory fix which streams may exist; literal flags stand for the edits.
 * @evidence contracts/testing.md#distinguishing-cases The same root is opened for its entries and then recursively, so depth alone decides whether a stream opens. Without the exception the second watch opens a stream on the root and stops the project's.
 * @evidence contracts/testing.md#execution-ownership This source unit injects FakeFseventsBinding, delivers its callbacks and opens no OS watch.
 */
export const test_fsevents_streams_open_no_stream_for_the_entries_of_the_disk_root =
  (): void => {
    const project = path.resolve("fsevents-disk-root", "project");
    const root = path.parse(project).root;
    const file = path.join(project, "main.go");
    const binding = new FakeFseventsBinding();
    const registry = new FseventsStreams(binding);
    let events: Array<[string, string, string | null]> = [];
    const opened = (): Array<[string, number]> =>
      binding.streams.map((stream) => [stream.root, stream.stops]);

    // 1.
    const projectWatch = registry.open(project, false, (event, name) => {
      events.push(["project", event, name]);
    });
    const entries = registry.open(root, false, (event, name) => {
      events.push(["entries", event, name]);
    });
    assert.deepEqual(opened(), [[project, 0]]);

    // 2.
    binding.emit(0, file, 0x1000);
    assert.deepEqual(events, [["project", "change", "main.go"]]);

    // 3.
    events = [];
    entries.close();
    entries.close();
    binding.emit(0, file, 0x1000);
    assert.deepEqual(events, [["project", "change", "main.go"]]);

    // 4.
    events = [];
    const whole = registry.open(root, true, (event, name) => {
      events.push(["whole", event, name]);
    });
    assert.deepEqual(opened(), [
      [project, 1],
      [root, 0],
    ]);
    binding.emit(1, file, 0x1000);
    assert.deepEqual(events, [
      ["project", "change", "main.go"],
      ["whole", "change", path.relative(root, file)],
    ]);

    whole.close();
    projectWatch.close();
    assert.deepEqual(opened(), [
      [project, 1],
      [root, 1],
    ]);
  };
