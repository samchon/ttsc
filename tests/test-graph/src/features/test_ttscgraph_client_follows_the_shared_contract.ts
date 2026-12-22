import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { TtscGraphMemory } from "../../../../packages/graph/src/model/TtscGraphMemory";
import { TtscGraphSession } from "../../../../packages/graph/src/model/TtscGraphSession";
import { loadGraph } from "../../../../packages/graph/src/model/loadGraph";
import { TestProject } from "../../../utils/src/TestProject";
import { SuppliedChild, suppliedGraphHost } from "./internal/suppliedGraphHost";

interface IContract {
  serve: string[];
  dump: string[];
  steps: {
    name: string;
    edit?: Record<string, string | null>;
    request: string;
    response: { mode: string; changed: boolean; error?: string };
    dump?: { nodes: unknown[] };
  }[];
}

/**
 * Verifies the client asks the graph server exactly what the shared contract
 * records, and reads each recorded answer as the graph of that moment.
 *
 * `contract/serve.json` is the exchange of one session. The Go case
 * `TestServeSpeaksTheSharedContract` holds the real server to the same file, so
 * a change of either side that the other does not follow fails a unit case.
 *
 * 1. Start a session and give every request the recorded answer: a first
 *    generation, no change, a body and a signature edit, a new and a deleted
 *    source, a broken and a repaired config, and published and withdrawn
 *    artifacts.
 * 2. Compare the server's arguments and each request with the recorded ones. The
 *    artifacts come from a lint sidecar asked over its resident protocol.
 * 3. At each step that records a dump, load it as a one-shot graph and require the
 *    session's graph to equal it.
 *
 * @evidence contracts/testing.md#behavioral-verification The public session and loader build every argument, request line and artifact file themselves and decode the server's own bytes; only the programs are supplied.
 * @evidence contracts/testing.md#independent-expectations The answers and dumps are what the real server and dump command printed, held current by the Go case; the dump is a separate projection of the same project, not one the client made.
 * @evidence contracts/testing.md#distinguishing-cases Every answer mode, an error with recovery and both artifact states follow each other in one session, so a delta applied wrongly or a flag kept too long makes a later graph differ from its dump.
 * @evidence contracts/testing.md#execution-ownership Runs in this process with supplied programs, so nothing is started. The session is closed and its temporary directory removed.
 */
export async function test_ttscgraph_client_follows_the_shared_contract(): Promise<void> {
  const contract: IContract = JSON.parse(
    fs.readFileSync(
      path.join(process.cwd(), "contract", "serve.json"),
      "utf8",
    ),
  );
  const temporary = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-graph-contract-"),
  );
  const steps = contract.steps;
  const publisher = {
    binary: "/plugin/ttsc-lint",
    manifest: '[{"name":"@ttsc/lint"}]',
    projectContext: '{"physicalProjectRoot":"/project"}',
  };
  let index = 0;
  const published = () => steps[index]!.edit?.["artifacts.json"] ?? null;
  const verb = (name: string) => (name === "graph-nodes" ? published()! : "{}");
  const asked: string[] = [];
  const sidecar: string[] = [];
  const supplied = suppliedGraphHost({
    temporary,
    plugins: () => (published() === null ? [] : [publisher]),
    spawn: ({ binary }) => {
      const child = new SuppliedChild();
      child.onWrite = (line) => {
        if (binary === publisher.binary) {
          sidecar.push(line);
          const answer = verb(JSON.parse(line).verb);
          child.stdout.write(`{"code":0,"result":${answer}}\n`);
        } else {
          asked.push(line);
          child.stdout.write(`${JSON.stringify(steps[index]!.response)}\n`);
        }
      };
      child.onEnd = () => child.close(0);
      return child;
    },
    run: ({ binary, args }) => ({
      stdout:
        binary === publisher.binary
          ? verb(args[0]!)
          : JSON.stringify(steps[index]!.dump),
    }),
  });
  const project = {
    cwd: "/project",
    tsconfig: "tsconfig.json",
    binary: "/producer/ttscgraph",
  };
  const session = new TtscGraphSession(project, supplied.host);
  /** The recorded exchange names the published file as `/project` does. */
  const recorded = (text: string): string => {
    const file = fs
      .readdirSync(temporary)
      .find((name) => name.startsWith("ttsc-graph-artifacts-"));
    return file === undefined
      ? text
      : text.replace(
          JSON.stringify(path.join(temporary, file)),
          '"/project/artifacts.json"',
        );
  };
  try {
    let previous: TtscGraphMemory | undefined;
    for (; index < steps.length; index++) {
      const step = steps[index]!;
      const answer = session.graph();
      if (step.response.error !== undefined) {
        await assert.rejects(answer, {
          message: `@ttsc/graph: ${step.response.error}`,
        });
        continue;
      }
      const graph = await answer;
      assert.deepEqual(asked.map(recorded).splice(index), [
        `${step.request}\n`,
      ]);
      if (!step.response.changed)
        assert.equal(graph, previous, `${step.name} rebuilt the graph`);
      previous = graph;
      if (published() !== null) {
        const file = JSON.parse(asked.at(-1)!).artifacts;
        assert.equal(fs.readFileSync(file, "utf8"), published());
      }
      if (step.dump === undefined) continue;

      const once = loadGraph(project, supplied.host);
      const { binary, args } = supplied.ran.at(-1)!;
      assert.equal(binary, project.binary);
      assert.deepEqual(
        JSON.parse(recorded(JSON.stringify(args))),
        published() === null
          ? contract.dump
          : [...contract.dump, "--artifacts", "/project/artifacts.json"],
      );
      assertSameGraph(step.name, graph, once);
    }

    // One server and one sidecar answered the whole session.
    assert.deepEqual(
      supplied.started.map(({ binary, args }) => [binary, ...args]),
      [
        [project.binary, ...contract.serve],
        [
          publisher.binary,
          "lsp-serve",
          "--cwd=/project",
          "--tsconfig=tsconfig.json",
          `--plugins-json=${publisher.manifest}`,
          `--project-context-json=${publisher.projectContext}`,
        ],
      ],
    );
    assert.deepEqual(sidecar, [
      '{"invalidate":true,"verb":"project-inputs"}\n',
      '{"invalidate":false,"verb":"graph-nodes"}\n',
    ]);
    // The one-shot path asks the same sidecar the same verbs directly.
    assert.deepEqual(
      supplied.ran
        .filter(({ binary }) => binary === publisher.binary)
        .map(({ args }) => args),
      ["project-inputs", "graph-nodes"].map((name) => [
        name,
        "--cwd",
        "/project",
        "--tsconfig",
        "tsconfig.json",
        `--plugins-json=${publisher.manifest}`,
        `--project-context-json=${publisher.projectContext}`,
      ]),
    );
  } finally {
    await session.close();
    fs.rmSync(temporary, { recursive: true, force: true });
  }
  assert.equal(supplied.released.resolvers, 1);
}

/** Compare the facts and every index a graph answers from. */
function assertSameGraph(
  step: string,
  actual: TtscGraphMemory,
  expected: TtscGraphMemory,
): void {
  assert.deepEqual(actual.nodes, expected.nodes, step);
  assert.deepEqual(actual.edges, expected.edges, step);
  assert.deepEqual(actual.exported(), expected.exported(), step);
  for (const node of expected.nodes) {
    const at = `${step}: ${node.id}`;
    assert.deepEqual(actual.node(node.id), node, at);
    assert.deepEqual(actual.named(node.name), expected.named(node.name), at);
    assert.deepEqual(actual.incoming(node.id), expected.incoming(node.id), at);
    assert.deepEqual(actual.outgoing(node.id), expected.outgoing(node.id), at);
    assert.deepEqual(actual.citing(node.id), expected.citing(node.id), at);
  }
}
