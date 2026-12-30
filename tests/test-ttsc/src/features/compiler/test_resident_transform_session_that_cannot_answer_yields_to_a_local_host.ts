import assert from "node:assert/strict";
import crypto from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";

import type { ResidentTransformServeHost } from "../../../../../packages/ttsc/src/compiler/internal/ResidentTransformServeHost";
import { ResidentTransformServeHosts } from "../../../../../packages/ttsc/src/compiler/internal/ResidentTransformServeHosts";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { authorTransformServe } from "../../internal/authorTransformServe";

/**
 * Verifies a worker takes only an authentic answer of its session, and asks a
 * host of its own when the session gives none.
 *
 * The answer is the output of a build. The address of the session is an open
 * local socket, so another program can listen there, and the owner can end at
 * any moment. A worker that waits for it hangs its bundler.
 *
 * 1. Let a peer that holds the key answer, and require that answer.
 * 2. Name a session no worker can reach: a text that is none, a key of another
 *    length, and an address without a listener. Require the local host.
 * 3. End the connection before each part of the exchange, and answer with a frame,
 *    a content or a text that is not authentic. Require the local host, and
 *    that the worker leaves each connection.
 *
 * @evidence contracts/testing.md#behavioral-verification The production client connects to a real local socket; the answers and the ends of its connections are observed.
 * @evidence contracts/testing.md#independent-expectations The case authors the frames of the peer itself, from the key and the challenge it sent.
 * @evidence contracts/testing.md#distinguishing-cases The authentic answer is taken, and one changed bit of its size, its content or its key is not.
 * @evidence contracts/testing.md#execution-ownership The peer and the local host live in this process, and the case closes its socket.
 */
export async function test_resident_transform_session_that_cannot_answer_yields_to_a_local_host(): Promise<void> {
  const root = TestProject.tmpdir("ttsc-session-peer-");
  const binary = path.join(root, "host.cjs");
  fs.writeFileSync(binary, "host");
  const local = authorTransformServe(() => ({
    reply: { generation: "local", status: 0 },
  }));
  const key = crypto.randomBytes(32);
  // A socket path below a temporary directory can be too long for macOS. The
  // unit guard opens names of this beginning in `/tmp` for a transform pool.
  const folder =
    process.platform === "win32"
      ? undefined
      : fs.mkdtempSync("/tmp/ttsc-pool-");
  const address =
    folder === undefined
      ? `\\\\.\\pipe\\ttsc-peer-${crypto.randomBytes(9).toString("hex")}`
      : path.join(folder, "s");
  const channel = (
    location: unknown = address,
    secret: unknown = key.toString("hex"),
  ): string => JSON.stringify([location, secret]);
  const ask = async (session: string): Promise<string | undefined> => {
    const answer: ResidentTransformServeHost.IAnswer | undefined =
      await ResidentTransformServeHosts.run(
        { args: ["echo"], binary, cwd: root, env: { MODE: "test" } },
        local.start,
        session,
      );
    return answer?.generation;
  };

  /** The peer's part of one connection. */
  let serve: (socket: net.Socket) => Promise<void> | void = () => {};
  const left: Promise<unknown>[] = [];
  const server = net.createServer((socket) => {
    socket.on("error", () => {});
    left.push(new Promise((resolve) => socket.once("close", resolve)));
    // A peer that fails to answer fails its row.
    void Promise.resolve(serve(socket)).catch(() => {});
    socket.resume();
  });
  ResidentTransformServeHosts.dispose();
  const ledger = new TestFailureLedger();
  try {
    server.listen(address);
    await once(server, "listening");

    // 1. The whole exchange.
    const authentic = {
      generation: "session",
      status: 0,
      stderr: "",
      stdout: "",
    };
    /** Read the request, then send what `alter` makes of the answer's parts. */
    const replying =
      (alter: (parts: IParts) => Partial<IParts> = () => ({})) =>
      async (socket: net.Socket): Promise<void> => {
        const challenge = crypto.randomBytes(32);
        socket.write(challenge);
        await once(socket, "data");
        const parts = frame(
          key,
          Buffer.concat([challenge, Buffer.from("reply")]),
          JSON.stringify(authentic),
        );
        const { content, proof, size } = { ...parts, ...alter(parts) };
        socket.end(Buffer.concat([size, proof, content]));
      };
    serve = replying();
    assert.equal(await ask(channel()), "session");
    assert.equal(local.hosts.length, 0, "the session answered");

    // 2. No session.
    const absent =
      folder === undefined ? `${address}-absent` : path.join(folder, "absent");
    for (const [name, session] of [
      ["no JSON", "session"],
      ["no list", "{}"],
      ["no address", channel(1)],
      ["no key", JSON.stringify([address])],
      ["a short key", channel(address, "00")],
      ["a key that is no hash", channel(address, "x".repeat(64))],
      ["no listener", channel(absent)],
    ] as const)
      await ledger.rowAsync(name, async () => {
        const connections = left.length;
        assert.equal(await ask(session), "local");
        assert.equal(left.length, connections, "the peer hears nothing");
      });

    // 3. A session that breaks off or is another one.
    const flipped = (bytes: Buffer): Buffer => {
      const copy = Buffer.from(bytes);
      copy[copy.length - 1]! ^= 1;
      return copy;
    };
    const breaks: [string, typeof serve][] = [
      ["no challenge", (socket) => void socket.destroy()],
      ["half a challenge", (socket) => void socket.end(Buffer.alloc(16))],
      [
        "no answer",
        async (socket) => {
          socket.write(crypto.randomBytes(32));
          await once(socket, "data");
          socket.destroy();
        },
      ],
      [
        "half an answer",
        replying(({ content }) => ({ content: content.subarray(0, 20) })),
      ],
      ["another proof", replying(({ proof }) => ({ proof: flipped(proof) }))],
      ["another size", replying(({ size }) => ({ size: flipped(size) }))],
      [
        "another content",
        replying(({ content }) => ({ content: flipped(content) })),
      ],
    ];
    for (const [name, peer] of breaks)
      await ledger.rowAsync(name, async () => {
        serve = peer;
        const connections = left.length;
        assert.equal(await ask(channel()), "local");
        assert.equal(left.length, connections + 1, "the peer was asked once");
      });
    serve = replying();
    await ledger.rowAsync("another key", async () => {
      const other = crypto.randomBytes(32).toString("hex");
      assert.equal(await ask(channel(address, other)), "local");
    });
    assert.equal(await ask(channel()), "session", "and an authentic one again");
    await Promise.all(left);
    assert.equal(local.hosts.length, 1, "one local host answered them all");
    ledger.throwIfFailed("a session without an answer was not left");
  } finally {
    ResidentTransformServeHosts.dispose();
    server.close();
    if (folder !== undefined) fs.rmSync(folder, { recursive: true });
  }
}

/** The parts of one frame, in their order on the wire. */
interface IParts {
  size: Buffer;
  proof: Buffer;
  content: Buffer;
}

/** A frame as the session owner writes it for one connection. */
function frame(key: Buffer, challenge: Buffer, text: string): IParts {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(challenge);
  const data = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  const content = Buffer.concat([iv, cipher.getAuthTag(), data]);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(content.length);
  const proof = crypto
    .createHmac("sha256", key)
    .update(challenge)
    .update(size)
    .digest();
  return { content, proof, size };
}
