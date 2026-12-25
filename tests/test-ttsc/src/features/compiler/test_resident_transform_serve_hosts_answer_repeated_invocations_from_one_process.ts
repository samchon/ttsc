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
import { TestProject } from "../../../../utils/src/TestProject";
import { withoutSystemTemp } from "../../../../utils/src/withoutSystemTemp";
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
 *    that is gone, and replace the dead one.
 * 3. Keep the host of one project while another one is busy.
 * 4. Reach the same host from a worker thread through the channel, and from
 *    another session through the pool.
 * 5. Open a pool at the longest socket path the system admits and one byte beyond:
 *    only the second needs a directory of its own, whose making cost `withTtsc`
 *    2 ms (samchon/ttsc#2899).
 *
 * @evidence contracts/testing.md#behavioral-verification The production registry, channel and pool run against hosts that live in this process behind the start function they take; host identities, start environments and requests are observed.
 * @evidence contracts/testing.md#independent-expectations Each host answers with its own ordinal, and each row states which part of the invocation it changes.
 * @evidence contracts/testing.md#distinguishing-cases Request-scoped variables, batch tuning and the pool address keep the host, while another variable, directory or binary content replaces it. Busy, crashed, unstartable and missing hosts yield separately, and a pool with a wrong key or no listener falls back to this process.
 * @evidence contracts/testing.md#execution-ownership The case starts one worker thread and no process; dispose ends every host and closes the pool.
 */
export async function test_resident_transform_serve_hosts_answer_repeated_invocations_from_one_process(): Promise<void> {
  const root = TestProject.tmpdir("ttsc-transform-hosts-");
  const binary = path.join(root, "host.cjs");
  fs.writeFileSync(binary, "first");
  const alpha = path.join(root, "alpha");
  const beta = path.join(root, "beta");
  let release: () => void = () => {};
  let short: string | undefined;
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
    cwd: alpha,
    env: { MODE: "test", ...env },
    ...changed,
  });
  const run = (input: ResidentTransformServeHosts.ICall = call()) => {
    // A leased host is outside the population limit, which depends on the CPU.
    ResidentTransformServeHosts.lease(input, {});
    return ResidentTransformServeHosts.run(input, program.start);
  };
  /** The ordinal of the host that answered. */
  const by = async (
    answer: Promise<ResidentTransformServeHost.IAnswer | undefined>,
  ): Promise<number> => Number((await answer)?.generation);

  ResidentTransformServeHosts.dispose();
  try {
    // 1. Which invocations share a host.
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
    const started = program.hosts[0]!.command.options;
    assert.equal(started.cwd, alpha);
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
    fs.writeFileSync(binary, "other");
    assert.equal(await by(run()), 3, "a rebuilt binary of the same size");

    // 2. Invocations no host answers.
    const held = run(call({}, { args: ["hold"] }));
    await turn();
    assert.equal(await run(), undefined, "a busy host");
    // 3. The other project keeps its own host during that overlap.
    const other = await by(run(call({}, { cwd: beta })));
    assert.equal(await by(run(call({}, { cwd: beta }))), other);
    release();
    assert.equal(await by(held), 3);
    assert.equal(await run(call({}, { args: ["crash"] })), undefined);
    const population = program.hosts.length;
    assert.equal(await by(run()), population, "a dead host is replaced");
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
    assert.equal(program.hosts.length, population + 1);

    // 4. The same host from a worker thread.
    const line = ResidentTransformChannel.open(undefined, program.start);
    let answers: (ResidentTransformServeHost.IAnswer | null)[];
    try {
      answers = await new Promise((resolve, reject) => {
        const worker = new Worker(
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
        worker.once("message", (message) => {
          resolve(message);
          void worker.terminate();
        });
        worker.once("error", reject);
      });
    } finally {
      line.close();
    }
    assert.deepEqual(
      answers.map((answer) => answer?.generation ?? null),
      [String(population), null, null, String(population + 1)],
    );
    assert.equal(
      JSON.parse(answers[0]!.stdout).environment.TEMP,
      "worker",
      "a request keeps its own variables through the channel",
    );

    // And from another session. A socket path below this directory is longer
    // than macOS or Linux admits, so the pool must place its socket elsewhere.
    const deep = path.join(root, "d".repeat(120));
    fs.mkdirSync(deep);
    const inherited = process.env.TTSC_TRANSFORM_POOL;
    assert.equal(inherited, undefined, "no session owns this process");
    if (process.platform !== "win32") {
      withoutSystemTemp(() =>
        ResidentTransformServeHosts.openPool(deep, program.start),
      );
      assert.equal(
        process.env.TTSC_TRANSFORM_POOL,
        undefined,
        "no socket goes into a system directory that lies inside a project",
      );
    }
    ResidentTransformServeHosts.openPool(deep, program.start);
    const pool = process.env.TTSC_TRANSFORM_POOL;
    assert.ok(pool, "the pool opens below a deep directory");
    const [address, key] = JSON.parse(pool) as [string, string];
    if (process.platform !== "win32")
      assert.match(
        path.basename(path.dirname(address)),
        new RegExp(`^ttsc-pool-p${process.pid}-[0-9a-f]{8}-`),
        "the socket directory names its owner, so a later process collects it",
      );
    const own = () => {
      throw new Error("the session owner starts the hosts");
    };
    for (let session = 0; session < 3; ++session)
      assert.equal(
        await by(ResidentTransformServeHosts.run(call(), own, pool)),
        population + 1,
      );
    const strange = JSON.stringify([address, "0".repeat(key.length)]);
    const fallback = await by(
      ResidentTransformServeHosts.run(
        call({ MODE: "fallback" }),
        program.start,
        strange,
      ),
    );
    assert.equal(fallback, population + 2, "a wrong key starts an own host");
    // A peer without the key is told nothing and changes nothing.
    await new Promise<void>((resolve) => {
      const socket = net.createConnection({ path: address });
      socket.on("error", () => {});
      socket.once("data", () => socket.write(Buffer.alloc(64)));
      socket.once("close", () => resolve());
    });
    ResidentTransformServeHosts.dispose();
    assert.equal(process.env.TTSC_TRANSFORM_POOL, undefined);
    if (process.platform !== "win32")
      assert.equal(
        fs.existsSync(path.dirname(address)),
        false,
        "disposal removes the socket directory the pool made",
      );
    assert.equal(
      await by(ResidentTransformServeHosts.run(call(), program.start, pool)),
      population + 3,
      "a session whose owner is gone starts its own host",
    );

    // The longest path the system admits keeps the socket in the directory of
    // the session, and one byte more does not. Only `/tmp` is short enough on
    // macOS to build such a path.
    if (process.platform !== "win32") {
      short = fs.mkdtempSync("/tmp/ttsc-pool-");
      const longest = process.platform === "linux" ? 107 : 103;
      const room = longest - Buffer.byteLength(path.join(short, "/", NAME));
      for (const [size, kept] of [
        [room, true],
        [room + 1, false],
      ] as const) {
        const directory = path.join(short, "d".repeat(size - 1));
        fs.mkdirSync(directory);
        ResidentTransformServeHosts.openPool(directory, program.start);
        const channel: string | undefined = process.env.TTSC_TRANSFORM_POOL;
        assert.ok(channel, `a pool opens for ${directory}`);
        const [socket] = JSON.parse(channel) as [string];
        assert.equal(Buffer.byteLength(path.basename(socket)), NAME.length);
        assert.equal(path.dirname(socket) === directory, kept, socket);
        assert.equal(
          await by(ResidentTransformServeHosts.run(call(), own, channel)),
          program.hosts.length - 1,
          `the session answers at ${socket}`,
        );
        ResidentTransformServeHosts.dispose();
      }
    }
  } finally {
    ResidentTransformServeHosts.dispose();
    if (short !== undefined) fs.rmSync(short, { recursive: true });
  }
}

/** A socket name of the length that every session gives. */
const NAME = "0123456789ab";

function turn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}
