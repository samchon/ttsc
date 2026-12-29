import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { CapabilityPluginResolver } from "ttsc";

import { ArtifactPublication } from "../../../../packages/graph/src/model/ArtifactPublication";
import { TestProject } from "../../../utils/src/TestProject";
import { abandonTempDirectory } from "../../../utils/src/abandonTempDirectory";
import { suppliedGraphHost } from "./internal/suppliedGraphHost";

/**
 * Verifies positive publications under different compiler contexts stay
 * independent, because a publication that overwrote another context's exchange
 * file or read an environment edited during discovery served the wrong graph.
 *
 * 1. Publish with explicit permission true, then false, under one argument cwd
 *    whose environment discovery edits: both phases and the direct fallback
 *    receive the environment captured before discovery, and the second
 *    publication leaves the first one's file intact.
 * 2. Publish under another argument cwd: its exchange file differs. The set a
 *    killed process left there is gone.
 * 3. Sweep the directory and publish the first context again: the file has its
 *    first name and the new set, and each discovery proof is released.
 * 4. Publish that context for another session: the first file is untouched. Run
 *    what the process does when it exits: nothing is left.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the real resident publication owner with authored dependency ports and reads its actual exchange files. Both phases must share the captured environment, fallback must receive that same object, and a second context must not overwrite the first publication.
 * @evidence contracts/testing.md#independent-expectations Literal argv, cwd, node records and an environment edit during discovery define expected behavior independently of the implementation's hash or serialization helpers.
 * @evidence contracts/testing.md#distinguishing-cases Explicit true and false override inherited true, changed argument cwd separates otherwise identical publications, and an unchanged context reuses its file name. A directory that is reused, swept, abandoned by a killed owner and left at exit is told apart. Positive artifacts distinguish accidental overwrites from legitimate empty output.
 * @evidence contracts/testing.md#execution-ownership Runs source publication code with explicit SDK and daemon contracts; no compiler or native product process is launched. Every discovery proof is released, and the exit tasks run by hand on the case's own temporary directory.
 */
export async function test_graph_publications_isolate_compiler_context(): Promise<void> {
  const cwd = TestProject.tmpdir("graph-publication-context-");
  const temporary = fs.realpathSync.native(
    TestProject.tmpdir("graph-publication-storage-"),
  );
  const supplied = suppliedGraphHost({ temporary });
  abandonTempDirectory("ttsc-graph-artifacts-1-", temporary);
  const plugin = { binary: "publisher", manifest: "manifest" };
  const records: string[] = [];
  try {
    for (const [index, permission, argumentCwd] of [
      [0, true, "first"],
      [1, false, "first"],
      [2, true, "second"],
      [3, true, "first"],
      [4, true, "first"],
    ] as const) {
      const inherited = {
        TTSC_TSGO_ARGS: '["--runExternalCode=true"]',
        TTSC_TSGO_ARGS_CWD: path.join(cwd, argumentCwd),
      };
      const expectedArgs = [
        "--runExternalCode=true",
        "--runExternalCode",
        String(permission),
      ];
      const expectedCwd = inherited.TTSC_TSGO_ARGS_CWD;
      let captured: NodeJS.ProcessEnv | undefined;
      const verbs: string[] = [];
      let released = false;
      const proof: CapabilityPluginResolver.Resolution = {
        status: "resolved",
        plugins: [plugin],
        isCurrent: async () => true,
        release: async () => {
          released = true;
        },
      };
      const nodes = [
        {
          id: "docs/choice.md",
          kind: "markdown_document",
          name: `publication ${index}`,
          file: "docs/choice.md",
          external: false,
          evidence: { startLine: 1 },
        },
      ];
      const published = await ArtifactPublication.publishResident(
        {
          cwd,
          tsconfig: "tsconfig.json",
          runExternalCode: permission,
          environment: inherited,
          exchange: index === 4 ? "another session" : undefined,
        },
        (_plugin, environment) => {
          captured ??= environment;
          assert.equal(environment, captured);
          assert.deepEqual(
            JSON.parse(environment.TTSC_TSGO_ARGS!),
            expectedArgs,
          );
          assert.equal(environment.TTSC_TSGO_ARGS_CWD, expectedCwd);
          return undefined;
        },
        {
          resolve: async () => {
            inherited.TTSC_TSGO_ARGS_CWD = "changed during discovery";
            return proof;
          },
          runCommand: async (_command, args, options) => {
            assert.equal(options.env, captured);
            verbs.push(args[0]!);
            return {
              pid: 1,
              output: [],
              stdout:
                args[0] === "project-inputs" ? "{}" : JSON.stringify(nodes),
              stderr: "",
              status: 0,
              signal: null,
            };
          },
        },
        supplied.host,
      );
      try {
        assert.deepEqual(verbs, ["project-inputs", "graph-nodes"]);
        assert.ok(published.file);
        records.push(published.file);
        assert.deepEqual(
          JSON.parse(fs.readFileSync(published.file, "utf8")),
          nodes,
        );
        // Another permission, then another session, leaves the file before it.
        if (index === 1 || index === 4) {
          const before = index - 1;
          assert.notEqual(records[before], records[index]);
          assert.equal(
            JSON.parse(fs.readFileSync(records[before]!, "utf8"))[0].name,
            `publication ${before}`,
          );
        }
      } finally {
        await published.discovery.release();
      }
      assert.equal(released, true);
      const directory = path.dirname(records[index]!);
      assert.equal(path.dirname(directory), temporary);
      assert.deepEqual(fs.readdirSync(temporary), [path.basename(directory)]);
      // The system sweeps its temporary directory before the last one.
      if (index === 2) fs.rmSync(directory, { recursive: true });
    }
    // Only the project tells which temporary directory lies outside it.
    assert.deepEqual(
      supplied.placed,
      records.map(() => cwd),
    );
    const names = records.map((file) => path.basename(file));
    assert.notEqual(names[0], names[2]);
    assert.equal(names[0], names[3]);
    assert.equal(records[0], path.join(path.dirname(records[2]!), names[0]!));
    for (const task of supplied.leaving) task();
    assert.deepEqual(fs.readdirSync(temporary), [], "left a publication");
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}
