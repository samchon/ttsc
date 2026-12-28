import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";

import { ResidentCheckProcessPool } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcessPool";
import { CompilerProjectSelection } from "../../../../../packages/ttsc/src/compiler/internal/project/CompilerProjectSelection";
import { runSingleFileEmit } from "../../../../../packages/ttsc/src/compiler/internal/runSingleFileEmit";
import { parseTtscBuildArgs } from "../../../../../packages/ttsc/src/launcher/internal/parseTtscBuildArgs";
import type { WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { runWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/runWatch";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";
import { answerCommands } from "../../internal/answerCommands";

/**
 * Verifies a single-file watch cannot lose a new member after a cut list. A
 * compiler stopped after the old last file can exit like a type error.
 *
 * 1. Add a root and cut the failed build's list at the old end (#3540).
 * 2. Repeat a stable failure, then change the prefix or invalidate the Program.
 * 3. Cut the listing too. Recover and replace the compiler at its old path.
 * 4. Add an import and lose event coverage. Check each report and command.
 *
 * @evidence contracts/testing.md#behavioral-verification The loop builds through single-file emit. The topology records the files each build hands back.
 * @evidence contracts/testing.md#independent-expectations The configured roots and authored import determine membership. Only the listing names the missing source. Command order distinguishes reuse from another listing.
 * @evidence contracts/testing.md#distinguishing-cases An old end, a changed prefix, a lost report and an incomplete batch require listings. A certified edit with the same members needs one command.
 * @evidence contracts/testing.md#execution-ownership The unit runner calls this export. A temporary project, supplied notifications and in-process command answers require no native watcher, thread or compiler.
 */
export async function test_watch_loop_rechecks_single_file_membership(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "package.json": '{"dependencies":{"typescript":"^7"}}',
      "tsconfig.json": '{"files":["a.ts"]}',
      "a.ts": "export {};",
      "b.ts": "export {};",
      "c.ts": "export {};",
    }),
  );
  const { binary } = new AuthoredCompiler(root);
  const config = path.join(root, "tsconfig.json");
  const a = path.join(root, "a.ts");
  const b = path.join(root, "b.ts");
  const c = path.join(root, "c.ts");
  const commands: string[] = [];
  const reports: (readonly string[] | undefined)[] = [];
  let build = [a];
  let listing: string[] | undefined = [a];
  let finished = Promise.withResolvers<void>();
  const stopped = Promise.withResolvers<void>();
  const host = Object.assign(new EventEmitter(), {
    connected: true,
    disconnect: () => stopped.resolve(),
    env: {},
    stderr: Object.assign(new EventEmitter(), { write: () => true }),
    stdout: Object.assign(new EventEmitter(), {
      write: (text: string) => {
        if (text.startsWith("[ttsc] watch build ")) finished.resolve();
      },
    }),
  });
  type Edges = NonNullable<Parameters<typeof runWatch>[3]>;
  let hearing!: Parameters<Edges["topology"]>[1];
  const topology = {
    membershipRevision: 0,
    beginBuild: () => 0,
    endBuild: () => {},
    close: async () => {},
    flushNotifications: async () => {},
    followUnresolvedImports: async () => {},
    refresh: async (notify: boolean, files?: readonly string[]) => {
      if (notify) reports.push(files);
    },
  };
  runWatch(
    parseTtscBuildArgs(["--cwd", root, "--watch", "a.ts"]),
    false,
    async (request) => {
      answerCommands(
        ({ args }) => {
          const list = args.includes("--listFilesOnly");
          commands.push(
            list ? "list" : args.includes("--listFiles") ? "emit" : "other",
          );
          const files = list && listing ? listing : build;
          const count = list && listing ? `Files: ${files.length}\n` : "";
          return { status: 1, stdout: files.join("\n") + "\n" + count };
        },
        () =>
          runSingleFileEmit(
            {
              ...request,
              binary,
              file: a,
              plugins: false,
              onDescriptorInputs: undefined,
              onProjectInputs: undefined,
              onWatchInputs: undefined,
            },
            CompilerProjectSelection.read(request),
          ),
      );
      return 0;
    },
    {
      delay: (run) => setTimeout(run, 0),
      hold: () => () => {},
      host: host as unknown as Edges["host"],
      now: () => 0,
      waited: () => 60,
      pool: () => new ResidentCheckProcessPool(),
      session: () => assert.fail("unexpected session"),
      workspace: () => assert.fail("unexpected workspace"),
      topology: (_, callbacks) => {
        hearing = callbacks;
        return topology as unknown as ReturnType<Edges["topology"]>;
      },
    },
  );
  const edit: WatchInputChange = { kind: "compiler", path: a };
  const check = async (
    reason: string,
    change?: WatchInputChange,
    reuse = false,
  ) => {
    if (change) hearing.onInputChange(change);
    await finished.promise;
    finished = Promise.withResolvers<void>();
    assert.deepEqual(reports.splice(0), [listing], reason);
    assert.deepEqual(
      commands.splice(0),
      reuse ? ["emit"] : ["emit", "list"],
      reason,
    );
  };
  try {
    await check("first failure");
    fs.writeFileSync(config, '{"files":["a.ts","b.ts"]}');
    listing = [a, b];
    await check("single-file watch accepted a cut list after config reload", {
      kind: "config",
      path: config,
    });
    build = [a, b];
    await check("stable failure after reload", edit, true);
    build = [b];
    await check("same end with a missing prefix", edit);
    build = [a, b];
    await check("invalidated membership", { ...edit, invalidate: true });
    listing = undefined;
    await check("neither list is whole", { kind: "project" });
    listing = [a, b];
    await check("a failed listing left no proof", edit);
    await check("the recovery list stands", edit, true);
    fs.appendFileSync(binary, "replacement");
    await check("a replaced compiler", edit);
    await check("the replacement's whole list stands", edit, true);
    fs.writeFileSync(a, 'import "./c";');
    listing = [a, b, c];
    await check("a source can join through an import", edit);
    build = [a, b, c];
    hearing.onError(root, new Error("lost source watch"));
    await check("lost coverage", edit);
    await check("coverage is still lost", edit);
  } finally {
    host.emit("disconnect");
    await stopped.promise;
  }
}
