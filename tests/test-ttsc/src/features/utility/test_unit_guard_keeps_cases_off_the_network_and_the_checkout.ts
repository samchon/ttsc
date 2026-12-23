import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { createUnitRefusals } from "../../../../utils/src/internal/createUnitRefusals";
import { guardUnitConnections } from "../../../../utils/src/internal/guardUnitConnections";
import { guardUnitWrites } from "../../../../utils/src/internal/guardUnitWrites";

/**
 * Verifies no unit case can write into the checkout, the user's home or a
 * shared temporary folder, or connect to another machine.
 *
 * A file left there changes later cases and the user's work, and a registry
 * that is down fails a correct product.
 *
 * 1. Guard a copy of fs with a protected folder and an open one inside it, and
 *    call every function that changes a name, in each of its forms.
 * 2. Name the protected folder by a relative path, a URL, bytes and another case,
 *    and stay beside it, in the open folder and at reads.
 * 3. Guard a socket class and give it each form of address.
 * 4. Write into the checkout and the shared folders from a thread whose
 *    environment names no temporary folder, and write into the case's own
 *    there.
 *
 * @evidence contracts/testing.md#behavioral-verification The guards wrap an object and a class the case supplies, whose originals record the calls that reach them. The installed guard is asked in a thread that opens a record of its own, so the runner does not count these deeds.
 * @evidence contracts/testing.md#independent-expectations Node's documentation gives the functions, their forms, the argument that names the target and the flags that open for writing; literal calls list them.
 * @evidence contracts/testing.md#distinguishing-cases A source outside against a target inside, both ends of a rename, read against write flags, a sibling whose name starts like the folder, an open folder in a protected one, and a loopback host, a pipe and a port alone against a named host differ. A refused call never reaches its original.
 * @evidence contracts/testing.md#execution-ownership An in-process unit. No refused name exists, and its thread writes one file into a folder TestProject owns.
 */
export async function test_unit_guard_keeps_cases_off_the_network_and_the_checkout(): Promise<void> {
  const root = path.resolve("/guarded");
  const inside = path.join(root, "file");
  const outside = path.resolve("/elsewhere/file");
  const reached: string[] = [];
  const names: [name: string, args: unknown[]][] = [
    ["appendFile", [inside, ""]],
    ["chmod", [inside, 0]],
    ["chown", [inside, 0, 0]],
    ["copyFile", [outside, inside]],
    ["cp", [outside, inside]],
    ["lchown", [inside, 0, 0]],
    ["link", [outside, inside]],
    ["lutimes", [inside, 0, 0]],
    ["mkdir", [inside]],
    ["mkdtemp", [inside]],
    ["open", [inside, "w"]],
    ["rename", [outside, inside]],
    ["rm", [inside]],
    ["rmdir", [inside]],
    ["symlink", [outside, inside]],
    ["truncate", [inside]],
    ["unlink", [inside]],
    ["utimes", [inside, 0, 0]],
    ["writeFile", [inside, ""]],
  ];
  type Functions = Record<string, (...args: unknown[]) => unknown>;
  const record = (name: string) => () => void reached.push(name);
  const promises: Functions = {};
  const target: Functions = {};
  for (const [name] of names) {
    target[name] = record(name);
    target[`${name}Sync`] = record(`${name}Sync`);
    promises[name] = record(name);
  }
  const { enter, refuse } = createUnitRefusals((deed) =>
    assert.fail(`${deed} belongs to no case`),
  );
  guardUnitWrites(
    Object.assign(target as object, {
      promises,
      constants: fs.constants,
    }) as unknown as typeof fs,
    {
      guarded: [root],
      open: [path.join(root, "open")],
      prefixes: [path.join(root, "random-")],
    },
    refuse,
  );

  // 1.
  let refusals = enter("test_writes");
  const error = {
    message: `A unit case must not write ${inside}: test_writes`,
  };
  const ledger = new TestFailureLedger();
  for (const [name, args] of names)
    await ledger.rowAsync(name, async () => {
      assert.throws(() => target[name]!(...args), error);
      assert.throws(() => target[`${name}Sync`]!(...args), error);
      await assert.rejects(async () => promises[name]!(...args), error);
    });
  ledger.throwIfFailed("a function wrote into the protected folder");
  assert.deepEqual(refusals(), Array(names.length * 3).fill(`write ${inside}`));
  assert.throws(() => target.renameSync!(inside, outside), error);

  // 2.
  for (const location of [
    root,
    path.relative(process.cwd(), inside),
    pathToFileURL(inside),
    Buffer.from(inside),
    inside.toUpperCase(),
  ])
    ledger.row(`remove ${location}`, () =>
      assert.throws(() => target.rmSync!(location), /must not write/),
    );
  for (const flags of ["a", "r+", "wx", fs.constants.O_RDWR])
    ledger.row(`open with ${flags}`, () =>
      assert.throws(() => target.openSync!(inside, flags), error),
    );
  ledger.throwIfFailed("a name or a flag passed the guard");
  assert.deepEqual(reached, []);
  refusals = enter("test_allowed");
  for (const location of [
    `${root}-other`,
    path.join(root, "open", "file"),
    path.join(root, "random-1", "file"),
    7,
  ])
    target.writeFileSync!(location, "");
  for (const flags of [undefined, "r", "rs", fs.constants.O_RDONLY])
    target.openSync!(inside, flags);
  target.copyFileSync!(inside, outside);
  await promises.writeFile!(outside, "");
  assert.deepEqual(refusals(), []);
  assert.deepEqual(reached, [
    ...Array(4).fill("writeFileSync"),
    ...Array(4).fill("openSync"),
    "copyFileSync",
    "writeFile",
  ]);

  // 3.
  const connected: unknown[][] = [];
  class Socket {
    public connect(...args: unknown[]): this {
      connected.push(args);
      return this;
    }
  }
  guardUnitConnections({ Socket } as unknown as typeof net, refuse);
  const socket = new Socket();
  const remote = { host: "registry.npmjs.org", port: 443 };
  for (const args of [[remote], [443, remote.host], [[remote, null]]])
    ledger.row(`connect to ${JSON.stringify(args)}`, () =>
      assert.throws(() => socket.connect(...args), {
        message:
          "A unit case must not connect to registry.npmjs.org:443: test_allowed",
      }),
    );
  ledger.throwIfFailed("a form of the address passed the guard");
  assert.deepEqual(connected, []);
  const local = [
    [{ host: "127.0.0.1", port: 80 }],
    [{ port: 80 }],
    [{ path: "/tmp/pipe" }],
    [80],
    ["80", "::1"],
    ["\\\\.\\pipe\\name"],
    [[{ host: "localhost", port: 80 }, null]],
  ];
  for (const args of local) assert.equal(socket.connect(...args), socket);
  assert.deepEqual(connected, local);

  // 4.
  const written = path.join(TestProject.tmpdir("ttsc-unit-guard-"), "file");
  // Beside the run root, and in the other folder every process writes to.
  const shared = [
    path.dirname(process.env.TTSC_TEST_RUN_ROOT!),
    ...(process.platform === "win32" ? [] : ["/tmp"]),
  ].map((folder) => path.join(folder, "ttsc-unit-guard", "missing"));
  const thread = new Worker(
    `(async () => {
      const { workerData, parentPort } = require("node:worker_threads");
      require(workerData.guard).enterCase("test_thread");
      const { writeFileSync } = await import("node:fs");
      const { rm } = await import("node:fs/promises");
      const { fetchError } = await fetch("http://registry.invalid").catch(
        ({ cause }) => ({ fetchError: cause.message }));
      writeFileSync(workerData.written, "");
      const errors = [fetchError];
      try { writeFileSync(workerData.missing, ""); } catch ({ message }) { errors.push(message); }
      await rm(workerData.missing).catch(({ message }) => errors.push(message));
      for (const name of workerData.shared)
        await rm(name).catch(({ message }) => errors.push(message));
      parentPort.postMessage(errors);
    })()`,
    {
      eval: true,
      env: {},
      workerData: {
        guard: fileURLToPath(
          new URL(
            "../../../../utils/src/internal/installUnitProcessGuard.cjs",
            import.meta.url,
          ),
        ),
        written,
        missing: path.join(
          TestProject.WORKSPACE_ROOT,
          "ttsc-unit-guard",
          "missing",
        ),
        shared,
      },
    },
  );
  const errors = await new Promise<string[]>((resolve, reject) => {
    thread.once("message", resolve);
    thread.once("error", reject);
  });
  await thread.terminate();
  assert.equal(errors.length, 3 + shared.length);
  assert.match(errors[0]!, /must not connect to registry\.invalid:80/);
  for (const error of errors.slice(1)) assert.match(error, /must not write/);
  assert.equal(fs.existsSync(written), true);
}
