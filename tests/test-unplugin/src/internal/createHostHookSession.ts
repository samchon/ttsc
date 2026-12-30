import assert from "node:assert/strict";
import path from "node:path";

import type { HostWatchBridge } from "../../../../packages/unplugin/src/core/bridge/HostWatchBridge";
import { hostToolDirectory } from "../../../../packages/unplugin/src/core/bridge/hostToolDirectory";
import { projectRecordFile } from "../../../../packages/unplugin/src/core/bridge/projectRecordFile";
import { projectSignals } from "../../../../packages/unplugin/src/core/bridge/projectSignals";
import { createTtscPluginOptions } from "../../../../packages/unplugin/src/core/createTtscPluginOptions";
import type { ViteServeInputWatch } from "../../../../packages/unplugin/src/core/vite/ViteServeInputWatch";
import { createSuppliedCompilerProject } from "./transform-project-cache/createSuppliedCompilerProject";

export const ROLLUP_HOST_META = { rollupVersion: "4.0.0" };
export const ROLLDOWN_HOST_META = {
  rolldownVersion: "1.0.0",
  rollupVersion: "4.0.0",
};

export interface IHostHookSession {
  asked(): number;
  calls(): string[];
  context(meta: object): {
    addWatchFile(file: string): void;
    meta: object;
  };
  project: ReturnType<typeof createSuppliedCompilerProject>;
  qualified(): string[];
  raw: Record<string, unknown> & {
    buildStart?: unknown;
    name: string;
    transform?: unknown;
  };
  record: string;
  signals(name: string): [string, string];
  state: { owed: boolean; stuck: boolean };
  transform(
    self: unknown,
    name: string,
  ): Promise<Record<string, unknown> | undefined>;
  watched(): string[];
}

/** One plugin instance of a framework, and the ledger of what it asks for. */
export function createHostHookSession(
  framework: "farm" | "rolldown" | "rollup" | "rspack" | "vite" | "webpack",
  environment: NodeJS.ProcessEnv = {},
): IHostHookSession {
  const project = createSuppliedCompilerProject();
  const calls: string[] = [];
  const qualified: string[] = [];
  const state = { owed: false, stuck: false };
  let sequence = 0;
  const begin = (owner: string) => (): number => {
    sequence += 1;
    calls.push(`${owner} begin ${sequence}`);
    return sequence;
  };
  const record = projectRecordFile(
    hostToolDirectory(project.root),
    path.join(project.root, "tsconfig.json"),
  );
  const bridge: HostWatchBridge = {
    begin: begin("bridge"),
    changed: (file) => void calls.push(`bridge changed ${path.basename(file)}`),
    close: async () => {
      calls.push("bridge close");
      if (state.stuck) throw new Error("supplied refusal");
    },
    compiled: (depends, completed) =>
      void calls.push(
        depends === undefined
          ? `bridge compiled${completed === false ? " failed" : ""}`
          : `bridge compiled ${depends(record)} ${depends("other")}`,
      ),
    owes: (file, module) => {
      assert.equal(file, record);
      assert.deepEqual(module, {
        file: project.file("a.ts"),
        state: "a.ts delivered",
      });
      return state.owed;
    },
    register: (file, _inputs, failed, startedAt, _private, _must, delivery) => {
      assert.equal(file, record);
      calls.push(`bridge register ${startedAt}${failed ? " failed" : ""}`);
      return `${path.basename(delivery!.file)} delivered`;
    },
  };
  const serve: ViteServeInputWatch = {
    attach: () => void calls.push("serve attach"),
    begin: begin("serve"),
    dispose: async () => void calls.push("serve dispose"),
    forget: (file) => void calls.push(`serve forget ${path.basename(file)}`),
    replace: (file, _inputs, failed, startedAt) =>
      void calls.push(
        `serve replace ${path.basename(file)} ${startedAt}${failed ? " failed" : ""}`,
      ),
  };
  const raw = createTtscPluginOptions(
    { project: path.join(project.root, "tsconfig.json") },
    { framework } as never,
    {
      createCache: () => project.cache,
      createServeInputs: () => serve,
      cwd: () => project.root,
      environment,
      farmFallback: (root) => {
        qualified.push(root);
        return undefined;
      },
      openBridge: (root, _operations, polling, announce, host) => {
        assert.equal(root, project.root);
        assert.deepEqual(host, {
          modules: ["farm", "rspack", "webpack"].includes(framework),
          passes: framework !== "farm",
        });
        calls.push(
          `bridge open${polling ? " polling" : ""}${announce ? " announcing" : ""}`,
        );
        return bridge;
      },
    },
  );
  const watched: string[] = [];
  return {
    asked: () => project.asked().length,
    /** Calls since the last look. */
    calls: () => calls.splice(0),
    /** The context of a host with one file channel. */
    context: (meta: object) => ({
      addWatchFile: (file: string) => void watched.push(file),
      meta,
    }),
    project,
    /** Farm roots whose fallback storage was qualified since the last look. */
    qualified: () => qualified.splice(0),
    raw: raw as IHostHookSession["raw"],
    record,
    /** The file that runs every module, and the one that runs `name`. */
    signals: (name: string): [string, string] => [
      projectSignals.ofProject(record),
      projectSignals.ofModule(record, project.file(name)),
    ],
    state,
    transform: async (self: unknown, name: string) => {
      const result = (await runHostHook(
        raw.transform,
        self,
        project.read(name),
        project.file(name),
      )) as { code: string; meta?: Record<string, unknown> };
      assert.equal(result.code, `/* compiled */ ${project.read(name)}`);
      return result.meta;
    },
    /** Files handed to the host since the last look. */
    watched: () => watched.splice(0),
  };
}

/** Call a hook on its host's context. */
export function runHostHook(
  hook: unknown,
  self: unknown,
  ...values: unknown[]
): unknown {
  assert.equal(typeof hook, "function");
  return (hook as (...values: unknown[]) => unknown).call(self, ...values);
}
