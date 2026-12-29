import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";

import { ResidentTransformChannel } from "../../../../../packages/ttsc/src/compiler/internal/ResidentTransformChannel";
import type { ResidentTransformServeHost } from "../../../../../packages/ttsc/src/compiler/internal/ResidentTransformServeHost";
import { ResidentTransformServeHosts } from "../../../../../packages/ttsc/src/compiler/internal/ResidentTransformServeHosts";
import { workerModuleUrl } from "../../../../../packages/ttsc/src/internal/workerModuleUrl";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { authorTransformServe } from "../../internal/authorTransformServe";

/**
 * Verifies resident transform hosts answer repeated invocations from one host,
 * and only the invocations that host can stand in for.
 *
 * A generation's own temporary directories and snapshot document travel with
 * its request, so generations that differ only there must reach one host.
 * Anything else in the invocation must reach another host: an answer from the
 * wrong one is another project's or another environment's output.
 *
 * 1. Answer invocations that differ in one part each, and compare the hosts.
 * 2. Yield for a busy host, a dead host, a host that cannot start and a binary
 *    that is gone. Replace the dead one, and keep the host of another project
 *    while the first one is busy.
 * 3. Reach the same host from a worker thread through the channel.
 * 4. Reach it from another session through the pool, and start an own host for a
 *    wrong key and after the owner is gone.
 *
 * @evidence contracts/testing.md#behavioral-verification The production registry, channel and pool run against hosts that live in this process behind the start function they take; host identities, start environments and requests are observed.
 * @evidence contracts/testing.md#independent-expectations Each host answers with its own ordinal, and each row states which part of the invocation it changes.
 * @evidence contracts/testing.md#distinguishing-cases Request-scoped variables, batch tuning and the pool address keep the host, while another variable, directory or binary content replaces it. Busy, crashed, unstartable and missing hosts yield separately, and a pool with a wrong key or no listener falls back to this process. Where the pool puts its socket belongs to a unit of its own.
 * @evidence contracts/testing.md#execution-ownership The case starts one worker thread and no process. Every row has hosts and a binary of its own, and dispose ends them and closes the pool.
 */
export async function test_resident_transform_serve_hosts_answer_repeated_invocations_from_one_process(): Promise<void> {
  const ledger = new TestFailureLedger();
  for (const [name, row] of [
    ["what shares a host", sharing],
    ["a busy host", busy],
    ["a dead host", dead],
    ["no host to start", unstartable],
    ["a worker thread", worker],
    ["another session", session],
  ] as const)
    await ledger.rowAsync(name, async () => {
      ResidentTransformServeHosts.dispose();
      try {
        await row(author());
      } finally {
        ResidentTransformServeHosts.dispose();
      }
    });
  ledger.throwIfFailed("a resident host answered for another invocation");
}

/** 1. */
async function sharing({ beta, by, call, hosts, root, run }: IProgram) {
  const first = await run(
    call({
      TEMP: "one",
      TTSC_BATCH: "1",
      TTSC_COMPILATION_SNAPSHOT: "a",
      TTSC_TRANSFORM_POOL: "outer",
    }),
  );
  assert.equal(first?.generation, "0");
  const request = JSON.parse(first!.stdout) as authorTransformServe.IRequest;
  assert.deepEqual(request.args, ["echo"]);
  assert.deepEqual(request.environment, {
    TEMP: "one",
    TMP: null,
    TMPDIR: null,
    TTSC_COMPILATION_SNAPSHOT: "a",
  });
  const started = hosts[0]!.command.options;
  assert.equal(started.cwd, path.join(root, "alpha"));
  assert.equal(started.env!.MODE, "test");
  for (const name of [
    ...Object.keys(request.environment),
    "TTSC_BATCH",
    "TTSC_TRANSFORM_POOL",
  ])
    assert.equal(started.env![name], undefined, `${name} starts no host`);
  assert.equal(await by(run(call({ TEMP: "two", TMP: "tmp" }))), 0);
  assert.equal(await by(run(call({}, { args: ["other"] }))), 0);
  assert.equal(await by(run(call({ MODE: "production" }))), 1);
  assert.equal(await by(run(call({}, { cwd: beta }))), 2);
  assert.equal(await by(run()), 0, "the first host is still warm");
  fs.writeFileSync(path.join(root, "host.cjs"), "other");
  assert.equal(await by(run()), 3, "a rebuilt binary of the same size");
}

/** 2. The other project keeps its own host during the overlap. */
async function busy({ beta, by, call, release, run }: IProgram) {
  const held = run(call({}, { args: ["hold"] }));
  await turn();
  assert.equal(await run(), undefined, "a busy host");
  assert.equal(await by(run(call({}, { cwd: beta }))), 1);
  assert.equal(await by(run(call({}, { cwd: beta }))), 1);
  release();
  assert.equal(await by(held), 0);
}

/** 2. */
async function dead({ by, call, run }: IProgram) {
  assert.equal(await by(run()), 0);
  assert.equal(await run(call({}, { args: ["crash"] })), undefined);
  assert.equal(await by(run()), 1, "a dead host is replaced");
}

/** 2. */
async function unstartable({ call, hosts, root, run }: IProgram) {
  assert.equal(
    await ResidentTransformServeHosts.run(call({ MODE: "refused" }), () => {
      throw new Error("spawn EACCES");
    }),
    undefined,
    "a host that cannot start",
  );
  assert.equal(
    await run(call({}, { binary: path.join(root, "missing") })),
    undefined,
    "a binary that is gone",
  );
  assert.equal(hosts.length, 0);
}

/** 3. */
async function worker({ by, call, root, run, start }: IProgram) {
  assert.equal(await by(run()), 0);
  const line = ResidentTransformChannel.open(undefined, start);
  let answers: (ResidentTransformServeHost.IAnswer | null)[];
  try {
    answers = await new Promise((resolve, reject) => {
      const thread = new Worker(
        workerModuleUrl(
          fileURLToPath(
            new URL(
              "../../internal/resident-transform-channel-caller.ts",
              import.meta.url,
            ),
          ),
        ),
        {
          transferList: [line.end.port],
          workerData: {
            calls: [
              call({ TEMP: "worker" }),
              call({}, { binary: path.join(root, "missing") }),
              call({}, { args: ["crash"] }),
              call(),
            ],
            end: line.end,
          },
        },
      );
      thread.once("message", (message) => {
        resolve(message);
        void thread.terminate();
      });
      thread.once("error", reject);
    });
  } finally {
    line.close();
  }
  assert.deepEqual(
    answers.map((answer) => answer?.generation ?? null),
    ["0", null, null, "1"],
  );
  assert.equal(
    JSON.parse(answers[0]!.stdout).environment.TEMP,
    "worker",
    "a request keeps its own variables through the channel",
  );
}

/** 4. */
async function session({ by, call, root, run, start }: IProgram) {
  const channel = (): string | undefined => process.env.TTSC_TRANSFORM_POOL;
  assert.equal(channel(), undefined, "no session owns this process");
  assert.equal(await by(run()), 0);
  ResidentTransformServeHosts.openPool(root, start);
  const pool = channel();
  assert.ok(pool, "the pool opens");
  const [address, key] = JSON.parse(pool) as [string, string];
  const own = () => {
    throw new Error("the session owner starts the hosts");
  };
  for (let question = 0; question < 3; ++question)
    assert.equal(
      await by(ResidentTransformServeHosts.run(call(), own, pool)),
      0,
    );
  const strange = JSON.stringify([address, "0".repeat(key.length)]);
  const fallback = await by(
    ResidentTransformServeHosts.run(call({ MODE: "fallback" }), start, strange),
  );
  assert.equal(fallback, 1, "a wrong key starts an own host");
  // A peer without the key is told nothing and changes nothing.
  await new Promise<void>((resolve) => {
    const socket = net.createConnection({ path: address });
    socket.on("error", () => {});
    socket.once("data", () => socket.write(Buffer.alloc(64)));
    socket.once("close", () => resolve());
  });
  ResidentTransformServeHosts.dispose();
  assert.equal(channel(), undefined);
  assert.equal(
    await by(ResidentTransformServeHosts.run(call(), start, pool)),
    2,
    "a session whose owner is gone starts its own host",
  );
}

type IProgram = ReturnType<typeof author>;

/** One binary, two projects, and the hosts that are started for them. */
function author() {
  const root = TestProject.tmpdir("ttsc-transform-hosts-");
  const binary = path.join(root, "host.cjs");
  fs.writeFileSync(binary, "first");
  let release: () => void = () => {};
  const program: ReturnType<typeof authorTransformServe> = authorTransformServe(
    (request, host) => {
      const reply = {
        reply: {
          generation: String(program.hosts.indexOf(host)),
          status: 0,
          stdout: JSON.stringify(request),
        },
      };
      if (request.args[0] === "crash") host.exit(9);
      else if (request.args[0] === "hold")
        release = () => {
          const frames = authorTransformServe.frames(request.nonce, reply);
          host.stderr.write(frames.stderr);
          host.stdout.write(frames.stdout);
        };
      else return reply;
      return undefined;
    },
  );
  const call = (
    env: NodeJS.ProcessEnv = {},
    changed: Partial<ResidentTransformServeHosts.ICall> = {},
  ): ResidentTransformServeHosts.ICall => ({
    args: ["echo"],
    binary,
    cwd: path.join(root, "alpha"),
    env: { MODE: "test", ...env },
    ...changed,
  });
  return {
    beta: path.join(root, "beta"),
    /** The ordinal of the host that answered. */
    by: async (
      answer: Promise<ResidentTransformServeHost.IAnswer | undefined>,
    ): Promise<number> => Number((await answer)?.generation),
    call,
    hosts: program.hosts,
    /** Let the held request be answered. */
    release: () => release(),
    root,
    run: (input: ResidentTransformServeHosts.ICall = call()) => {
      // A leased host is outside the population limit, which depends on the CPU.
      ResidentTransformServeHosts.lease(input, {});
      return ResidentTransformServeHosts.run(input, program.start);
    },
    start: program.start,
  };
}

function turn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}
