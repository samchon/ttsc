import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  deliverWatchEvent,
  recordWatchers,
} from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a declared project input is heard as soon as the compiler no longer
 * emits it, and passed over as soon as it does (samchon/ttsc#3765).
 *
 * A build reads such a file once its source left the Program. Its deletion was
 * told to nobody, because the watch had never matched it.
 *
 * 1. Let a build report that the source of an output left. The report starts no
 *    build, an edit beside the file reports that edit alone, and the deletion
 *    of the file is reported. A glob and an exact declaration answer alike.
 * 2. Edit the file while it is an output, after the build that frees it began: the
 *    report of that build tells the edit.
 * 3. Let a build report a source whose output was data. Nothing is told, and a new
 *    file beside it is reported by its own name.
 * 4. Fail the scan of a report: the watch tells the loss, and the next report
 *    admits the file.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology applies reported memberships and decides recorded notifications over real files.
 * @evidence contracts/testing.md#independent-expectations The authored project emits `src/<name>.js` beside each `src/<name>.ts`, which fixes what is an output after each report.
 * @evidence contracts/testing.md#distinguishing-cases A freed file by glob and by name, one that changed before and after the build began, an input that becomes an output, and a scan that fails once.
 * @evidence contracts/testing.md#execution-ownership This source unit owns its temporary projects and recorded watchers; the compiler-input operation is supplied, so no compiler or OS subscription starts.
 */
export async function test_watch_topology_hears_an_output_nothing_emits_any_more(): Promise<void> {
  // 1.
  for (const declared of ["glob", "file"] as const) {
    const watch = open();
    try {
      const { at, changes, deliver, report, topology, write } = watch;
      const [main, extra] = [write("src/main.ts"), write("src/extra.ts")];
      const output = write("src/extra.js");
      const data = write("src/data.js");
      await report([main, extra]);
      topology.setProjectInputs({
        files: declared === "file" ? [output, data] : [],
        globs: declared === "glob" ? [at("src/*.js")] : [],
        root: at(""),
      });
      await topology.whenIdle();

      fs.rmSync(extra);
      changes.length = 0;
      await report([main]);
      assert.deepEqual(changes, [], `${declared}: the report starts a build`);
      write("src/data.js", "export const data = 2;\n");
      assert.deepEqual(
        await deliver(data, "change"),
        [{ kind: "project", path: data }],
        `${declared}: an edit beside the freed file`,
      );
      fs.rmSync(output);
      assert.deepEqual(
        await deliver(output, "rename"),
        [{ invalidate: true, kind: "project", path: output }],
        `${declared}: the deletion of a freed output is not heard`,
      );
    } finally {
      close(watch);
    }
  }

  // 2.
  const edited = open();
  try {
    const { at, changes, deliver, report, topology, write } = edited;
    const [main, extra] = [write("src/main.ts"), write("src/extra.ts")];
    const output = write("src/extra.js");
    await report([main, extra]);
    topology.setProjectInputs({
      files: [],
      globs: [at("src/*.js")],
      root: at(""),
    });
    await topology.whenIdle();
    fs.rmSync(extra);
    const began = Date.now();
    write("src/extra.js", "export const extra = 2;\n");
    assert.deepEqual(await deliver(output, "change"), []);
    changes.length = 0;
    await report([main], began);
    assert.deepEqual(
      changes,
      [{ invalidate: true, kind: "project", path: output }],
      "an edit during the build that freed the file",
    );
  } finally {
    close(edited);
  }

  // 3.
  const claimed = open();
  try {
    const { at, changes, deliver, report, topology, write } = claimed;
    const main = write("src/main.ts");
    write("src/extra.js");
    await report([main]);
    topology.setProjectInputs({
      files: [],
      globs: [at("src/*.js")],
      root: at(""),
    });
    await topology.whenIdle();
    changes.length = 0;
    await report([main, write("src/extra.ts")]);
    assert.deepEqual(changes, []);
    const added = write("src/added.js");
    assert.deepEqual(
      await deliver(added, "rename"),
      [{ invalidate: true, kind: "project", path: added }],
      "the input that became an output is told as a change",
    );
  } finally {
    close(claimed);
  }

  // 4.
  const failing = open();
  try {
    const { at, changes, deliver, errors, fail, report, topology, write } =
      failing;
    const [main, extra] = [write("src/main.ts"), write("src/extra.ts")];
    const output = write("src/extra.js");
    write("docs/guide.md");
    await report([main, extra]);
    topology.setProjectInputs({
      files: [],
      globs: [at("src/*.js"), at("docs/*.md")],
      root: at(""),
    });
    await topology.whenIdle();
    fs.rmSync(extra);
    fail("docs");
    await report([main]);
    assert.deepEqual(errors, [at("")]);
    assert.equal(topology.covered, false);
    fail(undefined);
    await report([main]);
    assert.deepEqual(errors, [at("")]);
    changes.length = 0;
    fs.rmSync(output);
    assert.deepEqual(
      await deliver(output, "rename"),
      [{ invalidate: true, kind: "project", path: output }],
      "the report after a failed scan admits no freed output",
    );
  } finally {
    close(failing);
  }
}

function close({ topology, watchers }: ReturnType<typeof open>): void {
  topology.close();
  assert.ok(watchers.every((watcher) => !watcher.active));
}

/** Watch a project that emits beside its sources. */
function open() {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-freed-output-"),
  );
  const at = (name: string): string => path.join(root, name);
  const write = (name: string, text = "export const value = 1;\n"): string => {
    fs.mkdirSync(path.dirname(at(name)), { recursive: true });
    fs.writeFileSync(at(name), text);
    return at(name);
  };
  const tsconfig = write("tsconfig.json", '{"include":["src"]}');
  let members: string[] = [];
  let refused: string | undefined;
  const changes: WatchInputChange[] = [];
  const errors: string[] = [];
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const topology = new WatchTopology(
    { cwd: root, files: [], projectRoot: root, tsconfig },
    {
      onError: (location) => errors.push(location),
      onInputChange: (change) => changes.push(change),
      onTopologyChange: () => undefined,
    },
    recorder.openDirectoryWatch,
    recorder.openFileWatch,
    ((location: fs.PathLike, options?: unknown) => {
      if (refused !== undefined && String(location) === at(refused))
        throw Object.assign(new Error("refused"), { code: "EACCES" });
      return fs.readdirSync(location, options as never);
    }) as typeof fs.readdirSync,
    () => members,
  );
  return {
    at,
    changes,
    /** What one notification is reported as. */
    deliver: async (
      file: string,
      event: "change" | "rename",
    ): Promise<WatchInputChange[]> => {
      changes.length = 0;
      deliverWatchEvent(recorder.watchers, file, event);
      await topology.whenIdle();
      return [...changes];
    },
    errors,
    fail: (folder: string | undefined): void => {
      refused = folder;
    },
    /**
     * Report the members of a build. Without its start, the build began after
     * every file was written: file times are coarse, so it lies ahead.
     */
    report: async (
      files: string[],
      began: number = Date.now() + 60_000,
    ): Promise<void> => {
      members = files;
      topology.refresh(true, files, undefined, began, began);
      await topology.whenIdle();
    },
    topology,
    watchers: recorder.watchers,
    write,
  };
}
