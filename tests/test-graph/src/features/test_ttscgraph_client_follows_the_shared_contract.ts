import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { TtscGraphMemory } from "../../../../packages/graph/src/model/TtscGraphMemory";
import { TtscGraphSession } from "../../../../packages/graph/src/model/TtscGraphSession";
import { loadGraph } from "../../../../packages/graph/src/model/loadGraph";
import { TestProject } from "../../../utils/src/TestProject";
import { serveContract, sidecarContract } from "./internal/graphContract";
import { SuppliedChild, suppliedGraphHost } from "./internal/suppliedGraphHost";

/**
 * Verifies the client asks the graph server exactly what the shared contract
 * records, and reads each recorded answer as the graph of that moment.
 *
 * `contract/serve.json` is the exchange of one session. The Go case
 * `TestServeSpeaksTheSharedContract` holds the real server to the same file, so
 * a change of either side that the other does not follow fails a unit case.
 *
 * `contract/sidecar.json` is the same for the lint sidecar that publishes
 * documents, held by `TestLSPServeSpeaksTheGraphContract`.
 *
 * 1. Start a session and give every request the recorded answer: a first
 *    generation, no change, a body and a signature edit, a new and a deleted
 *    source, a broken and a repaired config, and published and withdrawn
 *    artifacts.
 * 2. Compare the server's arguments and each request with the recorded ones. The
 *    artifacts come from the lint sidecar, asked over its resident protocol and
 *    by its direct commands.
 * 3. At each step that records a dump, load it as a one-shot graph and require the
 *    session's graph to equal it.
 * 4. The session's artifact file is its own, and is gone once the set is withdrawn
 *    or the session is closed.
 *
 * @evidence contracts/testing.md#behavioral-verification The public session and loader build every argument, request line and artifact file themselves and decode the server's own bytes; only the programs are supplied.
 * @evidence contracts/testing.md#independent-expectations The answers and dumps are what the real server and dump command printed, held current by the Go case; the dump is a separate projection of the same project, not one the client made.
 * @evidence contracts/testing.md#distinguishing-cases Every answer mode, an error with recovery and both artifact states follow each other in one session, so a delta applied wrongly or a flag kept too long makes a later graph differ from its dump.
 * @evidence contracts/testing.md#execution-ownership Runs in this process with supplied programs, so nothing is started. The session is closed and its temporary directory removed.
 */
export async function test_ttscgraph_client_follows_the_shared_contract(): Promise<void> {
  const contract = serveContract();
  const lint = sidecarContract();
  const temporary = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-graph-contract-"),
  );
  const steps = contract.steps;
  const publisher = {
    binary: "/plugin/ttsc-lint",
    manifest: lint.serve[3]!.replace("--plugins-json=", ""),
    projectContext: lint.serve[4]!.replace("--project-context-json=", ""),
  };
  let index = 0;
  const published = () => steps[index]!.edit?.["artifacts.json"] ?? null;
  const exchange = (verb: string) =>
    lint.exchange.find(({ request }) => JSON.parse(request).verb === verb)!
      .reply;
  const asked: string[] = [];
  const sidecar: string[] = [];
  const spawn = ({ binary }: { binary: string }) => {
    const child = new SuppliedChild();
    child.onWrite = (line) => {
      if (binary === publisher.binary) {
        sidecar.push(line);
        const reply = exchange(JSON.parse(line).verb);
        child.stdout.write(`${JSON.stringify(reply)}\n`);
      } else {
        asked.push(line);
        child.stdout.write(`${JSON.stringify(steps[index]!.response)}\n`);
      }
    };
    child.onEnd = () => child.close(0);
    return child;
  };
  const supplied = suppliedGraphHost({
    temporary,
    plugins: () => (published() === null ? [] : [publisher]),
    spawn,
    run: ({ binary, args }) => ({
      stdout:
        binary === publisher.binary
          ? JSON.stringify(exchange(args[0]!).result)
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
    const directory = fs
      .readdirSync(temporary)
      .find((name) => name.startsWith("ttsc-graph-artifacts-"));
    if (directory === undefined) return text;
    // The session and the one-shot loads write a file each.
    return fs
      .readdirSync(path.join(temporary, directory))
      .reduce(
        (replaced, file) =>
          replaced.replace(
            JSON.stringify(path.join(temporary, directory, file)),
            '"/project/artifacts.json"',
          ),
        text,
      );
  };
  let exchanged: string | undefined;
  try {
    let previous: TtscGraphMemory | undefined;
    for (; index < steps.length; index++) {
      const step = steps[index]!;
      const answer = session.graph();
      const { error } = step.response;
      if (error !== undefined)
        await assert.rejects(answer, { message: `@ttsc/graph: ${error}` });
      else await answer;
      assert.deepEqual(asked.map(recorded).slice(index), [`${step.request}\n`]);
      if (error !== undefined) continue;
      const graph = await answer;
      if (!step.response.changed)
        assert.equal(graph, previous, `${step.name} rebuilt the graph`);
      previous = graph;
      if (published() !== null) {
        exchanged = JSON.parse(asked.at(-1)!).artifacts as string;
        assert.equal(fs.readFileSync(exchanged, "utf8"), published());
      } else if (exchanged !== undefined)
        assert.ok(!fs.existsSync(exchanged), `${step.name} left its file`);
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
        [publisher.binary, ...lint.serve],
      ],
    );
    assert.deepEqual(
      sidecar,
      lint.exchange.map(({ request }) => `${request}\n`),
    );
    // The one-shot path asks the same sidecar the same verbs directly.
    assert.deepEqual(
      supplied.ran
        .filter(({ binary }) => binary === publisher.binary)
        .map(({ args }) => args),
      lint.exchange.flatMap(({ command }) =>
        command === undefined ? [] : [[...command, ...lint.serve.slice(3)]],
      ),
    );

    // A session that closes with a published set takes its file along.
    index = 0;
    const second = new TtscGraphSession(
      project,
      suppliedGraphHost({ temporary, plugins: () => [publisher], spawn }).host,
    );
    try {
      await second.graph();
      const file = JSON.parse(asked.at(-1)!).artifacts as string;
      assert.notEqual(file, exchanged);
      assert.ok(fs.existsSync(file));
      await second.close();
      assert.ok(!fs.existsSync(file), "a closed session left its file");
    } finally {
      await second.close();
    }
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
