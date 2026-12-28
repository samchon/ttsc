import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createCaseSensitivityObservations } from "../../../../packages/ttsc/src/internal/pathIdentity/createCaseSensitivityObservations";
import { WatchTopology } from "../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  type IRecordedWatcher,
  deliverWatchEvent,
  recordWatchers,
} from "../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../utils/src/TestProject";

/**
 * Open the watches of `app`, a project with two members, and of plugin sources
 * beside it. The case names the folder whose letter case cannot be asked for,
 * as on a drive that is gone, and ends watches as the system does.
 *
 * @param project.backend Whose rules the watches follow.
 * @param project.plugins The plugin sources below the root.
 * @param project.prepare Adds what the plugin sources need beyond the files
 *   that every case has.
 */
export async function openRefusingWatch(project: {
  backend: NonNullable<ConstructorParameters<typeof WatchTopology>[10]>;
  plugins: readonly string[];
  prepare?: (at: (name: string) => string) => void;
}) {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-refused-"),
  );
  const at = (name: string): string => path.join(root, ...name.split("/"));
  TestProject.writeFiles(root, {
    "app/src/one.ts": "export {};\n",
    "app/src/two.ts": "export {};\n",
    "app/tsconfig.json": '{"files":["src/one.ts","src/two.ts"]}',
    "plugin/main.go": "package main\n",
    "tools/plugin/main.go": "package main\n",
  });
  project.prepare?.(at);
  const cwd = at("app");
  const members = [at("app/src/one.ts"), at("app/src/two.ts")];
  const state = {
    /** Told of every plugin folder that the watch lists. */
    listed: undefined as ((directory: string) => void) | undefined,
    /** The folder whose letter case cannot be asked for. */
    refused: undefined as string | undefined,
  };
  const changes: string[] = [];
  const told: string[] = [];
  /** Ends the watch of a location, as the system does. */
  const ends = new Map<string, (error: Error) => void>();
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const endable = (
    location: string,
    watcher: { close(): void },
  ): ReturnType<typeof recorder.openDirectoryWatch> => ({
    close: () => watcher.close(),
    on: (_event, report) => ends.set(location, report),
  });
  const topology = new WatchTopology(
    { cwd, files: [], projectRoot: cwd, tsconfig: at("app/tsconfig.json") },
    {
      onError: (_location, error, reload) =>
        told.push(
          `${(error as Error).message}${reload === true ? " (reload)" : ""}`,
        ),
      onInputChange: ({ kind, path: file }) =>
        changes.push(
          `${kind} ${file && path.relative(root, file).split(path.sep).join("/")}`,
        ),
      onTopologyChange: () => undefined,
    },
    (location, recursive, listener) =>
      endable(
        location,
        recorder.openDirectoryWatch(location, recursive, listener),
      ),
    ((location: fs.PathLike, ...rest: unknown[]) =>
      endable(
        path.resolve(String(location)),
        Reflect.apply(recorder.openFileWatch, undefined, [location, ...rest]),
      )) as unknown as typeof fs.watch,
    ((location: fs.PathLike, options: { withFileTypes: true }) => {
      const entries = fs.readdirSync(location, options);
      state.listed?.(String(location));
      return entries;
    }) as typeof fs.readdirSync,
    () => members,
    (operations) => {
      const observe = createCaseSensitivityObservations(operations);
      return (directory) => {
        if (
          state.refused !== undefined &&
          path.relative(state.refused, directory) === ""
        )
          throw new Error("the drive is gone");
        return observe(directory);
      };
    },
    undefined,
    async () => members,
    undefined,
    project.backend,
  );
  topology.refresh(false, members, undefined, Number.MAX_SAFE_INTEGER);
  topology.setExtraInputs(project.plugins.map(at));
  await topology.whenIdle();
  assert.deepEqual([changes, told], [[], []]);
  return {
    at,
    changes,
    close: (): void => {
      state.refused = undefined;
      topology.close();
      assert.ok(recorder.watchers.every((watcher) => !watcher.active));
    },
    /** End the open watch of a location with an error of the system. */
    end: (location: string): void => {
      const report = ends.get(location);
      assert.ok(report, `nothing watches ${location}`);
      report(new Error("the watch ended"));
    },
    state,
    /** Write a file and let its watches name it. */
    tell: (file: string, text: string): void => {
      fs.writeFileSync(file, text);
      deliverWatchEvent(recorder.watchers, file, "change");
    },
    told,
    topology,
    /** The one open watch of a location. */
    watchAt: (location: string): IRecordedWatcher => {
      const open = recorder.watchers.filter(
        (watcher) => watcher.active && watcher.location === location,
      );
      assert.equal(open.length, 1, `open watches of ${location}`);
      return open[0]!;
    },
  };
}
