import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import { systemRuntimeRunCanChange } from "../../../../../packages/ttsc/src/launcher/internal/runtime/systemRuntimeRunCanChange";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a failed delivery cannot look like a new publication (#3546).
 *
 * 1. Age a record and damage a body without changing its index.
 * 2. Leave the pair alone or publish a peer's answer after the refusal.
 * 3. Require one replay per generation and a build only without a peer.
 *
 * @evidence contracts/testing.md#behavioral-verification The store validates and restores real files. A second producer runs synchronously between the failed delivery and admission.
 * @evidence contracts/testing.md#independent-expectations Producer names identify the two generations. A change to usage metadata cannot supply another answer.
 * @evidence contracts/testing.md#distinguishing-cases Both stores face an unchanged failure and a peer replacement. The seed document unit covers parse refusals.
 * @evidence contracts/testing.md#execution-ownership The unit runner discovers this export. Both producers run in process over private temporary trees.
 */
export function test_runtimebuildcache_replays_a_damaged_archive_once(): void {
  for (const managed of [false, true])
    for (const replace of [false, true]) {
      const root = TestProject.physicalPath(TestProject.tmpdir("ttsx-replay-"));
      const directory = path.join(root, "runtime-builds");
      const common = {
        directory,
        canChange: managed
          ? (folder: string) => systemRuntimeRunCanChange(folder, root, [])
          : undefined,
        identity: () => "same request",
        admit: () => true,
      };
      const emit = (name: string) => {
        const folder = path.join(root, "project", name, "fs");
        fs.mkdirSync(folder, { recursive: true });
        return folder;
      };
      const publish = (name: string) => {
        const emitDir = emit(name);
        RuntimeBuildCache.run({
          ...common,
          emitDir,
          replay: (stored) => (stored.stdout === name ? undefined : "old"),
          build: () => {
            fs.writeFileSync(path.join(emitDir, "main.js"), name);
            return {
              status: 0,
              diagnostics: [],
              stdout: name,
              stderr: "",
              compilerObservations: {},
            };
          },
        });
      };
      publish("original");
      const file = (suffix: string) =>
        path.join(
          directory,
          fs.readdirSync(directory).find((name) => name.endsWith(suffix))!,
        );
      const record = file(".json");
      fs.utimesSync(record, 1, 1);
      const bundle = file(".bundle");
      const bytes = fs.readFileSync(bundle);
      bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 1;
      fs.writeFileSync(bundle, bytes);

      const replayed: string[] = [];
      const emitDir = emit("reader");
      let builds = 0;
      let failures = 0;
      const result = RuntimeBuildCache.run({
        ...common,
        emitDir,
        replay: (stored) => {
          replayed.push(stored.stdout);
          return undefined;
        },
        onDecision: ({ reason }) => {
          if (reason !== "output-restoration-failed") return;
          if (++failures === 1 && replace) publish("peer");
        },
        build: () => {
          ++builds;
          return { status: 1, diagnostics: [], stdout: "reader", stderr: "" };
        },
      });
      assert.deepEqual(
        replayed,
        replace ? ["original", "peer"] : ["original"],
        "failed restoration replayed the same record at admission",
      );
      assert.equal(failures, 1);
      assert.equal(builds, replace ? 0 : 1);
      assert.equal(result.stdout, replace ? "peer" : "reader");
      if (replace) {
        const output = path.join(emitDir, "main.js");
        assert.equal(fs.readFileSync(output, "utf8"), "peer");
      } else assert.deepEqual(fs.readdirSync(emitDir), []);
    }
}
