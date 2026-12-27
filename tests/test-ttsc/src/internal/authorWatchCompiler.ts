import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { ResidentCheckResult } from "../../../../packages/ttsc/src/compiler/internal/ResidentCheckResult";
import type { ResidentCheckWatchChange } from "../../../../packages/ttsc/src/compiler/internal/build/ResidentCheckWatchChange";
import { ResidentCheckWatchSession } from "../../../../packages/ttsc/src/compiler/internal/build/ResidentCheckWatchSession";
import type { RunBuildOptions } from "../../../../packages/ttsc/src/compiler/internal/build/RunBuildOptions";
import type { TtscBuildResult } from "../../../../packages/ttsc/src/structures/internal/TtscBuildResult";
import { TestProject } from "../../../utils/src/TestProject";

/** An installed compiler whose host, fallback and listing answer separately. */
export function authorWatchCompiler() {
  const platform = `typescript-${process.platform}-${process.arch}`;
  const suffix = process.platform === "win32" ? ".exe" : "";
  const installed = `node_modules/@typescript/${platform}`;
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "package.json": "{}",
      "tsconfig.json": '{"compilerOptions":{"outDir":"dist"},"files":["a.ts"]}',
      "a.ts": "export {};",
      "b.ts": "export {};",
      "node_modules/typescript/package.json": JSON.stringify({
        name: "typescript",
        version: "7.1.2",
        gitHead: "0123456789abcdef",
      }),
      [`${installed}/package.json`]: "{}",
      [`${installed}/lib/tsc${suffix}`]: "",
      [`bin/ttsc-compile${suffix}`]: "",
    }),
  );
  const binary = path.join(root, installed, "lib", `tsc${suffix}`);
  const a = path.join(root, "a.ts");
  const b = path.join(root, "b.ts");
  const answer = {
    host: {} as Partial<ResidentCheckResult> | Error,
    fallback: [a],
    listing: [a, b],
    status: 1,
  };
  const launches: string[] = [];
  const active = new Set<symbol>();
  const concurrent: number[] = [];
  const requests: boolean[] = [];
  const runs: string[] = [];
  const states: { file: string; reused: boolean }[] = [];
  let reads = 0;
  const session = new ResidentCheckWatchSession(undefined, {
    resident: ({ env }) => {
      launches.push(`host ${env.TTSC_TEST_LAUNCH}`);
      const id = Symbol();
      active.add(id);
      const exit = async () => {
        active.delete(id);
      };
      return {
        request: async () => {
          const state = states.at(-1);
          requests.push(state !== undefined && fs.existsSync(state.file));
          if (answer.host instanceof Error) throw answer.host;
          return {
            diagnostics: [],
            status: 0,
            stderr: "",
            stdout: "",
            telemetry: {
              pid: 1,
              programLoads: 1,
              programUpdates: 0,
              reused: true,
            },
            ...answer.host,
          };
        },
        close: exit,
        dispose: () => {},
        waitForExit: exit,
      };
    },
    spawn: (command, args, options) => {
      assert.equal(command, binary);
      const list = args.includes("--listFilesOnly");
      const name = list
        ? "list"
        : args.includes("--noEmitOnError")
          ? "emit"
          : "check";
      runs.push(name);
      concurrent.push(active.size);
      launches.push(`${name} ${options.env?.TTSC_TEST_LAUNCH}`);
      const index = args.indexOf("--tsBuildInfoFile");
      if (index !== -1) {
        const file = args[index + 1]!;
        states.push({ file, reused: fs.existsSync(file) });
        fs.writeFileSync(file, "{}");
      }
      const files = list ? answer.listing : answer.fallback;
      return {
        output: [],
        pid: 1,
        signal: null,
        status: list ? 0 : answer.status,
        stderr: "",
        stdout: files.map((file) => `${file}\n`).join(""),
      };
    },
  });
  return {
    a,
    b,
    answer,
    binary,
    concurrent,
    launches,
    reads: () => reads,
    requests,
    root,
    runs,
    states,
    close: () => session.close(),
    run: (
      change: ResidentCheckWatchChange = { complete: true },
      options: RunBuildOptions = {},
    ): Promise<TtscBuildResult> => {
      runs.length = 0;
      return session.run(
        {
          binary,
          cwd: root,
          emit: true,
          env: {
            TTSC_BINARY: path.join(root, "bin", "ttsc"),
            get TTSC_TEST_LAUNCH() {
              return String(++reads);
            },
          },
          plugins: false,
          quiet: true,
          tsconfig: path.join(root, "tsconfig.json"),
          ...options,
        },
        change,
      );
    },
  };
}
