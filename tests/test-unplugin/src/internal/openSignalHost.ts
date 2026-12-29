import assert from "node:assert/strict";
import fs from "node:fs";

import type { HostWatchBridge } from "../../../../packages/unplugin/src/core/bridge/HostWatchBridge";
import { openHostWatchBridge } from "../../../../packages/unplugin/src/core/bridge/openHostWatchBridge";
import { registerProjectRecord } from "../../../../packages/unplugin/src/core/bridge/registerProjectRecord";
import { createScriptedTimers } from "./createScriptedTimers";
import type { createSignalProject } from "./createSignalProject";

type Project = ReturnType<typeof createSignalProject>;
type Module = Project["modules"][number];

/**
 * One host over a project of `createSignalProject`: a bridge, its clock and its
 * deliveries. Each delivery is required to hand over the signals the host
 * declares, after one look at each.
 *
 * @param operations Replaces single operations of the bridge.
 */
export function openSignalHost(
  project: Project,
  host: NonNullable<Parameters<typeof openHostWatchBridge>[4]>,
  operations: Parameters<typeof openHostWatchBridge>[1] = {},
  announce?: Parameters<typeof openHostWatchBridge>[3],
) {
  const timers = createScriptedTimers();
  const bridge: HostWatchBridge = openHostWatchBridge(
    project.root,
    {
      caseSensitive: () => true,
      later: timers.later,
      poll: () => ({ close: () => undefined }),
      watch: () => ({ close: () => undefined }),
      ...operations,
    },
    false,
    announce,
    host,
  );
  let startedAt = 0;
  let generation = project.compile();
  const deliver = (name: Module, failed = false): string | undefined => {
    const handed: string[] = [];
    const looked: string[] = [];
    const existing = new Set(
      [...project.watched.values()].filter((file) => fs.existsSync(file)),
    );
    const state = registerProjectRecord({
      addWatchFile: () => assert.fail("a module host takes no record"),
      bridge: { instance: bridge, startedAt },
      look: (file) => {
        looked.push(file);
        return fs.lstatSync(file, { throwIfNoEntry: false });
      },
      module: {
        file: project.source(name),
        ...(host.modules === true
          ? { watchModule: (file: string) => void handed.push(file) }
          : {}),
        watchProject: (file) => void handed.push(file),
      },
      registration: {
        affected: generation.affected,
        failed,
        inputs: () => generation.inputs,
        record: project.record,
      },
    });
    assert.deepEqual(
      handed,
      host.modules === true
        ? [project.watched.get("project"), project.watched.get(name)]
        : [project.watched.get("project")],
    );
    if (handed.every((file) => existing.has(file)))
      assert.deepEqual(looked, handed, "one look at each signal it hands over");
    return state;
  };
  const advance = (milliseconds: number): string[] => {
    timers.advance(milliseconds);
    return project.moved();
  };
  return {
    advance,
    begin: (): void => {
      startedAt = bridge.begin();
      generation = project.compile();
    },
    bridge,
    /** One build that delivers `names` and reports its end. */
    build: (...names: Module[]): Map<Module, string | undefined> => {
      startedAt = bridge.begin();
      generation = project.compile();
      const states = new Map(names.map((name) => [name, deliver(name)]));
      bridge.compiled(host.modules === true ? () => true : undefined);
      return states;
    },
    /**
     * Compile the files as they are now, inside the build that runs, or take
     * the generation another compiler of the process has.
     */
    compile: (shared = project.compile()): typeof generation =>
      (generation = shared),
    deliver,
    hear: (name: string): string[] => {
      bridge.changed(project.edit(name));
      return project.moved();
    },
    /** The files that move by themselves, however long the host waits. */
    overdue: (): string[] => advance(3_600_000),
    owes: (name: Module, state: string | undefined): boolean =>
      bridge.owes(project.record, { file: project.source(name), state }),
  };
}
