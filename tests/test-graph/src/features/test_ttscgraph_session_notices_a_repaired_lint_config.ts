import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { ITtscCapabilityPlugin } from "ttsc";

import { ArtifactFreshness } from "../../../../packages/graph/src/model/ArtifactFreshness";
import { ArtifactPublication } from "../../../../packages/graph/src/model/ArtifactPublication";
import { TtscGraphSession } from "../../../../packages/graph/src/model/TtscGraphSession";
import { TestProject } from "../../../utils/src/TestProject";
import { serveContract } from "./internal/graphContract";
import {
  type ISuppliedAnswer,
  SuppliedChild,
  suppliedGraphHost,
} from "./internal/suppliedGraphHost";

/**
 * Verifies the documents of a project return to its graph once a broken lint
 * configuration is repaired.
 *
 * The sidecar fails while it cannot read its configuration, and names the files
 * whose repair can change that. A session that dropped these names kept an
 * empty set until something else moved, and asked by a new process per question
 * from then on.
 *
 * 1. Open a session over a configuration that imports a broken file. The set is
 *    empty, stands without another question, and a changed source asks none.
 * 2. Repair the file. The next request starts a sidecar again and serves the set.
 *    Break and repair it once more under the running sidecar.
 * 3. Publish once without a session over the same two states, and give every
 *    failed answer that names nothing.
 *
 * @evidence contracts/testing.md#behavioral-verification The public session and the one-shot publication run whole over a supplied machine; the log holds every start, question, run and server request in the order they happened.
 * @evidence contracts/testing.md#independent-expectations The failing answer is the record that the real command prints with status 2, and the state of a real file decides which answer the machine gives. Each log is written out.
 * @evidence contracts/testing.md#distinguishing-cases A standing failure contrasts with a repaired one, a configuration broken from the start with one that broke later, and a failure that names its files with those that name none, are cut, never started or belong to the other verb.
 * @evidence contracts/testing.md#execution-ownership Supplied programs and streams in this process over one temporary directory; nothing is started. The session is closed and the directory removed.
 */
export async function test_ttscgraph_session_notices_a_repaired_lint_config(): Promise<void> {
  const { steps } = serveContract();
  const temporary = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-graph-repair-"),
  );
  const cwd = path.join(temporary, "project");
  const shared = path.join(cwd, "shared.json");
  fs.mkdirSync(cwd);
  const lint: ITtscCapabilityPlugin = {
    binary: "/plugin/lint",
    manifest: "[]",
  };
  const set = [{ address: "docs/sale.md" }];
  const log: string[] = [];
  /** The recorded steps the server answers with; none is no change. */
  const generations = [0];

  const write = (repaired: boolean) =>
    fs.writeFileSync(shared, repaired ? '{"rules":{}}' : '{"rules":');
  const broken = () => !fs.readFileSync(shared, "utf8").endsWith("}");
  // The command lists its configuration files among all files as well.
  const inputs = (globs: string[]) => ({
    root: cwd,
    files: [shared],
    globs,
    reloadFiles: [shared],
  });
  const supplied = suppliedGraphHost({
    temporary,
    plugins: () => [lint],
    current: () => true,
    spawn: ({ binary }) => {
      const name = path.basename(binary);
      const child = new SuppliedChild();
      log.push(`start ${name}`);
      child.onWrite = (line) => {
        const request = JSON.parse(line);
        let reply: object;
        if (name === "ttscgraph") {
          log.push(request.artifacts === "" ? "serve nothing" : "serve a set");
          const step = steps[generations.shift() ?? 1]!;
          reply = { ...step.response, id: request.id };
        } else {
          log.push(`ask ${request.verb === "" ? "release" : request.verb}`);
          if (request.verb === "") reply = { code: 0 };
          else if (broken()) reply = { code: 2, error: "shared.json" };
          else if (request.verb === "project-inputs")
            reply = { code: 0, result: inputs([]) };
          else reply = { code: 0, result: set, pendingSources: null };
        }
        child.stdout.write(`${JSON.stringify(reply)}\n`);
      };
      child.onEnd = () => setImmediate(() => child.close(0));
      return child;
    },
    run: ({ args }) => {
      log.push(`run ${args[0]}`);
      if (args[0] !== "project-inputs")
        return broken()
          ? { status: 2, stdout: "" }
          : { stdout: JSON.stringify(set) };
      return broken()
        ? { status: 2, stdout: JSON.stringify({ recovery: inputs([]) }) }
        : { stdout: JSON.stringify(inputs([])) };
    },
  });
  write(false);
  const session = new TtscGraphSession(
    { cwd, tsconfig: "tsconfig.json", binary: "/producer/ttscgraph" },
    supplied.host,
  );
  const ask = async (label: string, expected: string[]) => {
    log.length = 0;
    await session.graph();
    assert.deepEqual(log, expected, label);
  };
  const failing = [
    "ask project-inputs",
    "run project-inputs",
    "run graph-nodes",
  ];
  const answering = ["ask project-inputs", "ask graph-nodes", "ask release"];
  try {
    // 1. A failure that nobody repaired is asked about once.
    await ask("broken", [
      "start lint",
      ...failing,
      "start ttscgraph",
      "serve nothing",
    ]);
    await ask("still broken", ["serve nothing"]);
    generations.push(2);
    await ask("a changed source", ["serve nothing"]);

    // 2. The repair brings the set and a sidecar that stays.
    write(true);
    await ask("repaired", ["start lint", ...answering, "serve a set"]);
    await ask("still repaired", ["serve a set"]);
    write(false);
    await ask("broken again", [...failing, "serve nothing"]);
    write(true);
    await ask("repaired again", ["start lint", ...answering, "serve a set"]);

    // 3. A caller without a session learns the same.
    const options = { cwd, tsconfig: "tsconfig.json" };
    write(false);
    const published = ArtifactPublication.publish(options, supplied.host);
    assert.deepEqual(
      [published.file, published.inputs],
      [null, { directories: [], files: [shared] }],
    );
    assert.equal(ArtifactFreshness.isStale(published), false);
    write(true);
    assert.equal(ArtifactFreshness.isStale(published), true);

    const record = JSON.stringify({ recovery: inputs([]) });
    for (const [name, verb, answer] of [
      ["no record", "project-inputs", { status: 2, stdout: "" }],
      [
        "a cut record",
        "project-inputs",
        { status: 2, stdout: record.slice(0, -1) },
      ],
      [
        "an empty record",
        "project-inputs",
        { status: 2, stdout: '{"recovery":null}' },
      ],
      ["another shape", "project-inputs", { status: 2, stdout: "null" }],
      [
        "not started",
        "project-inputs",
        { error: new Error("spawnSync"), stdout: record },
      ],
      ["the other verb", "graph-nodes", { status: 2, stdout: record }],
    ] as [string, string, ISuppliedAnswer][]) {
      const failed = ArtifactPublication.publish(
        options,
        suppliedGraphHost({
          temporary,
          plugins: () => [lint],
          run: ({ args }) =>
            args[0] === verb
              ? answer
              : { stdout: args[0] === "graph-nodes" ? "[]" : "{}" },
        }).host,
      );
      assert.deepEqual(
        [failed.file, failed.inputs],
        [null, { directories: [], files: [] }],
        name,
      );
    }
  } finally {
    await session.close().catch(() => undefined);
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}
