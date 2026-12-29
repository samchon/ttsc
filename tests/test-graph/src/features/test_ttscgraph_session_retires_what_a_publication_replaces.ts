import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { ITtscCapabilityPlugin } from "ttsc";

import { TtscGraphSession } from "../../../../packages/graph/src/model/TtscGraphSession";
import { TestProject } from "../../../utils/src/TestProject";
import { serveContract } from "./internal/graphContract";
import { SuppliedChild, suppliedGraphHost } from "./internal/suppliedGraphHost";

/**
 * Verifies a session keeps the sidecars and the discovery proof its published
 * set still stands on, and retires every other one before it goes on.
 *
 * A sidecar that outlives its configuration answers for the old one, and one
 * that is started beside its predecessor doubles the memory of a project.
 *
 * 1. Publish twice from one sidecar. It stays, the first proof is released and the
 *    set stands in the same file. Change the manifest, the project context and
 *    the compiler arguments of the sidecar, then the publisher itself.
 * 2. Cancel a request during a question, and another between a finished
 *    publication and its admission.
 * 3. Change sources that can add to the set, or cannot, while the set is filled,
 *    emptied or stays empty.
 * 4. Let replaced sidecars end by a signal, then the last one at the close, and a
 *    resolver fail to close.
 *
 * @evidence contracts/testing.md#behavioral-verification The public session drives its real publication, daemon, transport and state owners; the log holds every start, question, server request and end in the order they happened.
 * @evidence contracts/testing.md#independent-expectations Each log is written out from the rule it shows: a changed sidecar is gone before its successor starts, and a set is asked for once more only when a source that can add to it changed. The server's answers are the recorded ones of the shared contract.
 * @evidence contracts/testing.md#distinguishing-cases Each part of a sidecar's identity changes alone. A cancelled question contrasts with a cancelled admission and a cancellation during replaced-proof release, and a set that fills, empties, stays empty or cannot grow with the others.
 * @evidence contracts/testing.md#execution-ownership Supplied programs and streams in this process; nothing is started. Every session is closed and the temporary directory removed.
 */
export async function test_ttscgraph_session_retires_what_a_publication_replaces(): Promise<void> {
  const { steps } = serveContract();
  const temporary = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-graph-retirement-"),
  );
  const lint: ITtscCapabilityPlugin = {
    binary: "/plugin/lint",
    manifest: "[]",
    projectContext: "{}",
  };
  const docs: ITtscCapabilityPlugin = {
    binary: "/plugin/docs",
    manifest: "[]",
  };
  const env: NodeJS.ProcessEnv = {};
  const log: string[] = [];
  let plugins = [lint];
  let discoveries = 0;
  let exchanged = "";
  /** Called with each entry of the log, before the program goes on. */
  let notice: (entry: string) => void = () => undefined;
  /** How a sidecar ends. */
  let signal: NodeJS.Signals | null = null;
  /** The recorded steps the server answers with; none is no change. */
  const generations = [0];
  /** The sets a sidecar answers with; none is a complete one. */
  const sets: { filled: boolean; pending: string[] | null }[] = [];

  const record = (entry: string) => {
    log.push(entry);
    notice(entry);
  };
  const spawn = ({ binary }: { binary: string }) => {
    const name = path.basename(binary);
    const child = new SuppliedChild();
    record(`start ${name}`);
    child.onWrite = (line) => {
      const request = JSON.parse(line);
      let reply: object;
      if (name === "ttscgraph") {
        if (request.artifacts !== "") exchanged = request.artifacts;
        record(request.artifacts === "" ? "serve nothing" : "serve a set");
        const step = steps[generations.shift() ?? 1]!;
        reply = { ...step.response, id: request.id };
      } else {
        record(`${name} ${request.verb === "" ? "release" : request.verb}`);
        // This one refuses the release, and stays all the same.
        if (request.verb === "") reply = { code: 2, result: null };
        else if (request.verb === "project-inputs")
          reply = { code: 0, result: {} };
        else {
          const set = sets.shift() ?? { filled: true, pending: null };
          reply = {
            code: 0,
            result: set.filled ? [{ address: "docs/sale.md" }] : [],
            pendingSources: set.pending,
          };
        }
      }
      child.stdout.write(`${JSON.stringify(reply)}\n`);
    };
    // Its input ends first and the program later, as a real one does.
    child.onEnd = () => {
      setImmediate(() => {
        record(`gone ${name}`);
        if (name === "ttscgraph" || signal === null) child.close(0);
        else child.close(null, signal);
      });
    };
    return child;
  };
  let releasing: (() => Promise<void>) | undefined;
  let currentCalls = 0;
  const supplied = suppliedGraphHost({
    temporary,
    env,
    plugins: () => plugins,
    building: async () => {
      discoveries++;
    },
    current: () => {
      currentCalls++;
      return false;
    },
    releasing: async () => {
      await releasing?.();
    },
    spawn,
  });
  const project = {
    cwd: "/project",
    tsconfig: "tsconfig.json",
    binary: "/producer/ttscgraph",
  };
  const session = new TtscGraphSession(project, supplied.host);
  const ask = async (label: string, expected: string[]) => {
    log.length = 0;
    await session.graph();
    assert.deepEqual(log, expected, label);
    // Only the published set's file and its proof are left.
    if (expected.at(-1) === "serve a set")
      assert.deepEqual(
        fs.readdirSync(path.dirname(exchanged)),
        [path.basename(exchanged)],
        label,
      );
    assert.equal(supplied.released.proofs, discoveries - 1, label);
  };
  const questions = (name: string) => [
    `${name} project-inputs`,
    `${name} graph-nodes`,
    `${name} release`,
  ];
  try {
    // 1. One sidecar serves every publication of one configuration.
    await ask("first", [
      "start lint",
      ...questions("lint"),
      "start ttscgraph",
      "serve a set",
    ]);
    await ask("again", [...questions("lint"), "serve a set"]);

    // Another configuration needs another sidecar, after the old one.
    for (const [label, change] of [
      ["manifest", () => (plugins = [{ ...lint, manifest: "[{}]" }])],
      ["context", () => (plugins = [{ ...plugins[0]!, projectContext: "[]" }])],
      ["arguments", () => (env.TTSC_TSGO_ARGS = '["--skipLibCheck"]')],
      ["their directory", () => (env.TTSC_TSGO_ARGS_CWD = "/elsewhere")],
    ] as [string, () => unknown][]) {
      change();
      await ask(label, [
        "gone lint",
        "start lint",
        ...questions("lint"),
        "serve a set",
      ]);
    }
    plugins = [docs];
    await ask("another publisher", [
      "start docs",
      ...questions("docs"),
      "gone lint",
      "serve a set",
    ]);

    // 2. A cancelled publication leaves neither its sidecars nor its proof.
    plugins = [docs, lint];
    for (const moment of ["docs graph-nodes", "gone lint"]) {
      // The second time the finished publication dropped the other publisher.
      const controller = new AbortController();
      notice = (entry) => {
        if (entry === moment) controller.abort();
      };
      log.length = 0;
      await assert.rejects(session.graph({ signal: controller.signal }), {
        name: "AbortError",
      });
      notice = () => undefined;
      await session.graph();
      const lives = log.filter((entry) => /^(gone|start) /u.test(entry));
      const last = lives
        .map((entry) => entry.startsWith("gone"))
        .lastIndexOf(true);
      assert.deepEqual(
        [lives.slice(0, last + 1).sort(), lives.slice(last + 1).sort()],
        moment === "docs graph-nodes"
          ? [
              ["gone docs", "gone lint", "start lint"],
              ["start docs", "start lint"],
            ]
          : [["gone docs", "gone lint"], ["start docs"]],
        moment,
      );
      assert.equal(supplied.released.proofs, discoveries - 1, moment);
      assert.ok(fs.existsSync(exchanged), moment);
      plugins = [docs];
    }
    assert.deepEqual(supplied.ran, [], "a retired sidecar was asked again");

    // 2b. Cancelling while releasing the replaced proof must detach it first so
    // the next request neither checks nor releases that proof a second time.
    {
      const controller = new AbortController();
      releasing = async () => {
        controller.abort();
      };
      await assert.rejects(session.graph({ signal: controller.signal }), {
        name: "AbortError",
      });
      releasing = undefined;
      currentCalls = 0;
      await session.graph();
      assert.equal(
        currentCalls,
        0,
        "next request must never invoke isCurrent() on an already-released proof",
      );
      assert.equal(
        supplied.released.proofs,
        discoveries - 1,
        "replaced proof must never be released a second time",
      );
    }

    // 3. A changed source asks once more only when it can add to the set.
    for (const [step, answers, expected] of [
      [2, [[true, ["/elsewhere/*.ts"]]], ["serve a set"]],
      [
        3,
        [
          [false, []],
          [true, null],
        ],
        ["serve nothing", ...questions("docs"), "serve a set"],
      ],
      [
        4,
        [
          [true, []],
          [false, []],
        ],
        ["serve a set", ...questions("docs"), "serve nothing"],
      ],
      [
        5,
        [
          [false, []],
          [false, null],
        ],
        ["serve nothing", ...questions("docs")],
      ],
    ] as [number, [boolean, string[] | null][], string[]][]) {
      generations.push(step);
      for (const [filled, pending] of answers) sets.push({ filled, pending });
      await ask(steps[step]!.name, [...questions("docs"), ...expected]);
    }
    await ask("filled", [...questions("docs"), "serve a set"]);

    // 4. How a replaced sidecar ended concerns no request, replaced by another
    // configuration or by another publisher. An end the close asked for does.
    signal = "SIGTERM";
    plugins = [{ ...docs, manifest: "[{}]" }];
    await ask("ended by a signal", [
      "gone docs",
      "start docs",
      ...questions("docs"),
      "serve a set",
    ]);
    plugins = [lint];
    await ask("dropped by a signal", [
      "start lint",
      ...questions("lint"),
      "gone docs",
      "serve a set",
    ]);
    await ask("afterwards", [...questions("lint"), "serve a set"]);
    await assert.rejects(session.close(), (error: AggregateError) =>
      sidecarFailure(error, /signal=SIGTERM/u),
    );
    assert.equal(supplied.released.resolvers, 1);
    assert.ok(!fs.existsSync(exchanged), "a closed session left its file");

    const unresolved = new TtscGraphSession(
      project,
      suppliedGraphHost({
        temporary,
        closing: async () => {
          throw new Error("authored resolver failure");
        },
      }).host,
    );
    await assert.rejects(unresolved.close(), (error: AggregateError) =>
      sidecarFailure(error, /^authored resolver failure$/u),
    );
  } finally {
    await session.close().catch(() => undefined);
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

/** Require one sidecar failure, with its cause, inside a failed close. */
function sidecarFailure(error: AggregateError, cause: RegExp): true {
  assert.equal(error.message, "@ttsc/graph: session shutdown failed");
  assert.equal(error.errors.length, 1);
  const sidecars = error.errors[0] as AggregateError;
  assert.equal(sidecars.message, "@ttsc/graph: sidecar shutdown failed");
  assert.equal(sidecars.errors.length, 1);
  assert.match((sidecars.errors[0] as Error).message, cause);
  return true;
}
