import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { ResidentTransformServeHosts } from "../../../../../packages/ttsc/src/compiler/internal/ResidentTransformServeHosts";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { withoutSystemTemp } from "../../../../utils/src/withoutSystemTemp";
import { authorTransformServe } from "../../internal/authorTransformServe";

/**
 * Verifies a pool of transform hosts opens its socket below the directory of
 * the session while the path fits, and else in a directory of its own that it
 * removes at the end.
 *
 * Linux and macOS cut or refuse a longer socket path, so a bundler in a deep
 * folder would lose its shared hosts. A directory of its own for a path that
 * fits costs every `withTtsc` 2 ms (samchon/ttsc#2899).
 *
 * 1. Open a pool below a directory that is too deep for a socket: it answers all
 *    the same. Its directory names this process, so that a later one collects
 *    it, and leaves with the pool.
 * 2. Refuse every system directory to the same pool: none opens.
 * 3. Open one at the longest path that the system admits and one a byte beyond:
 *    only the second leaves the directory of the session.
 *
 * @evidence contracts/testing.md#behavioral-verification The production pool opens real sockets, answers a session through each, and the place of the socket is read from the address it hands out.
 * @evidence contracts/testing.md#independent-expectations 107 bytes on Linux and 103 on macOS are what `sun_path` holds beside its terminator.
 * @evidence contracts/testing.md#distinguishing-cases A deep directory, the longest path that fits, one byte more, and no place at all. Windows has named pipes without a limit, so only the first row runs there.
 * @evidence contracts/testing.md#execution-ownership The hosts live in this process behind the start function that the pool takes. Each row disposes its pool, and the case removes its directory in `/tmp`.
 */
export async function test_a_transform_pool_places_its_socket_where_the_path_fits(): Promise<void> {
  const posix = process.platform !== "win32";
  const root = TestProject.tmpdir("ttsc-pool-socket-");
  const binary = path.join(root, "host.cjs");
  fs.writeFileSync(binary, "host");
  const deep = path.join(root, "d".repeat(120));
  fs.mkdirSync(deep);
  const { start } = authorTransformServe(() => ({
    reply: { generation: "session", status: 0 },
  }));
  const channel = (): string | undefined => process.env.TTSC_TRANSFORM_POOL;
  /** Open a pool, let it answer a session, and tell where its socket lies. */
  const open = async (directory: string): Promise<string> => {
    ResidentTransformServeHosts.openPool(directory, start);
    const pool = channel();
    assert.ok(pool, `a pool opens for ${directory}`);
    const [address] = JSON.parse(pool) as [string];
    const answer = await ResidentTransformServeHosts.run(
      { args: ["echo"], binary, cwd: root, env: { MODE: "test" } },
      () => {
        throw new Error("the session owner starts the hosts");
      },
      pool,
    );
    assert.equal(answer?.generation, "session", `no answer at ${address}`);
    return address;
  };

  assert.equal(channel(), undefined, "no session owns this process");
  const ledger = new TestFailureLedger();
  const row = (name: string, task: () => Promise<void>): Promise<void> =>
    ledger.rowAsync(name, async () => {
      try {
        await task();
      } finally {
        ResidentTransformServeHosts.dispose();
      }
    });

  // 1. Too deep for a socket.
  await row("a deep directory", async () => {
    const own = path.dirname(await open(deep));
    if (posix) {
      assert.match(
        path.basename(own),
        new RegExp(`^ttsc-pool-p${process.pid}-[0-9a-f]{8}-`),
        "the socket directory names its owner, so a later process collects it",
      );
      assert.equal(fs.existsSync(own), true);
    }
    ResidentTransformServeHosts.dispose();
    if (posix)
      assert.equal(
        fs.existsSync(own),
        false,
        "disposal removes the socket directory the pool made",
      );
  });

  if (posix) {
    // 2. No place at all.
    await row("no system directory outside a project", async () => {
      withoutSystemTemp(() =>
        ResidentTransformServeHosts.openPool(deep, start),
      );
      assert.equal(
        channel(),
        undefined,
        "no socket goes into a system directory that lies inside a project",
      );
    });

    // 3. The limit. Only `/tmp` is short enough on macOS to build such a path.
    const short = fs.mkdtempSync("/tmp/ttsc-pool-");
    const longest = process.platform === "linux" ? 107 : 103;
    const room = longest - Buffer.byteLength(path.join(short, "/", NAME));
    for (const [name, size, kept] of [
      ["the longest path", room, true],
      ["one byte more", room + 1, false],
    ] as const)
      await row(name, async () => {
        const directory = path.join(short, "d".repeat(size - 1));
        fs.mkdirSync(directory);
        const address = await open(directory);
        assert.equal(Buffer.byteLength(path.basename(address)), NAME.length);
        assert.equal(path.dirname(address) === directory, kept, address);
      });
    fs.rmSync(short, { recursive: true });
  }
  ledger.throwIfFailed("a pool placed its socket elsewhere");
}

/** A socket name of the length that every session gives. */
const NAME = "0123456789ab";
