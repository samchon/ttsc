import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import path from "node:path";

import { ResidentCheckProcess } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcess";
import { ResidentCheckWatchSession } from "../../../../../packages/ttsc/src/compiler/internal/build/ResidentCheckWatchSession";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that a watch learns when its resident compiler withdraws a list
 * (samchon/ttsc#3522).
 *
 * A failed load and a withdrawal both leave the current cycle without a
 * listing. Only the withdrawal ends reuse in the topology.
 *
 * 1. Report a Program, omit a report and reuse the original list.
 * 2. Withdraw twice and omit once. Require the watch to tell them apart.
 * 3. Supply a replacement and reuse it on the next edit.
 *
 * @evidence contracts/testing.md#behavioral-verification The resident client and session serve serialized edits from replies supplied at the owner thread.
 * @evidence contracts/testing.md#independent-expectations The owner sends the decoded host fields and the watch must receive the authored files, no report or an explicit empty list.
 * @evidence contracts/testing.md#distinguishing-cases Omission preserves reuse, withdrawal ends it and the next nonempty list starts it again.
 * @evidence contracts/testing.md#execution-ownership One in-process unit owns its project and closes its session. No worker or compiler starts.
 */
export async function test_resident_check_process_passes_withdrawal_to_the_watch(): Promise<void> {
  const platform = `typescript-${process.platform}-${process.arch}`;
  const suffix = process.platform === "win32" ? ".exe" : "";
  const installed = `node_modules/@typescript/${platform}`;
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "package.json": "{}",
      "tsconfig.json": "{}",
      "index.ts": "export {};",
      "helper.ts": "export {};",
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
  const source = path.join(root, "index.ts");
  let answer: object = {};
  const owner = Object.assign(new EventEmitter(), {
    postMessage(command: { kind: string; id?: number }) {
      if (command.kind === "request")
        owner.emit("message", {
          id: command.id,
          kind: "result",
          result: {
            diagnostics: [],
            status: 0,
            stderr: "",
            stdout: "",
            telemetry: {
              pid: 7,
              programLoads: 1,
              programUpdates: 0,
              reused: true,
            },
            ...answer,
          },
        });
      else if (command.kind === "retire") {
        owner.emit("message", { kind: "terminal" });
        owner.emit("exit", 0);
      }
    },
    unref() {},
  });
  const session = new ResidentCheckWatchSession(undefined, {
    resident: (options) => new ResidentCheckProcess(options, owner as never),
    spawn: () => assert.fail("the resident compiler serves every edit"),
  });
  const edit = async (fields: object) => {
    answer = fields;
    const result = await session.run(
      {
        binary: path.join(root, installed, "lib", `tsc${suffix}`),
        cwd: root,
        emit: false,
        env: { TTSC_BINARY: path.join(root, "bin", "ttsc") },
        plugins: false,
        quiet: true,
        tsconfig: path.join(root, "tsconfig.json"),
      },
      { changed: [source] },
    );
    return result.programFiles;
  };
  try {
    const first = [source];
    const next = [source, path.join(root, "helper.ts")];
    assert.equal(await edit({ programFiles: first }), first);
    assert.equal(await edit({}), undefined);
    assert.equal(await edit({ programFilesHeld: true }), first);
    assert.deepEqual(
      await edit({ programFilesHeld: false }),
      [],
      "resident withdrawal disappeared before reaching the watch",
    );
    assert.deepEqual(await edit({ programFilesHeld: false }), []);
    assert.equal(await edit({}), undefined);
    assert.equal(await edit({ programFiles: next }), next);
    assert.equal(await edit({ programFilesHeld: true }), next);
  } finally {
    await session.close();
  }
}
