import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { createUnitRefusals } from "../../../../utils/src/internal/createUnitRefusals";
import { guardUnitConnections } from "../../../../utils/src/internal/guardUnitConnections";
import { guardUnitWrites } from "../../../../utils/src/internal/guardUnitWrites";

/**
 * Verifies no unit case can write into the checkout, the user's home or a
 * shared temporary folder, also through a link, or reach another machine.
 *
 * A file left there changes later cases and the user's work, and a registry
 * that is down fails a correct product (samchon/ttsc#2889).
 *
 * 1. Guard a copy of fs with a protected folder and an open one inside it, and
 *    call every function that changes a name, in each of its forms. Name the
 *    folder by a relative path, a URL, bytes and another case, and stay beside
 *    it, in the open folder and at reads.
 * 2. Reach the folder through links to it and to its file, and change those links
 *    themselves.
 * 3. Guard the sockets and lookups of a runtime and give each every form of
 *    address.
 * 4. Do each deed from a thread whose environment names no temporary folder, and
 *    write into the case's own folder there.
 *
 * @evidence contracts/testing.md#behavioral-verification The guards wrap objects and classes the case supplies, whose originals record the calls that reach them. The installed guard is asked in a thread that opens a record of its own, so the runner does not count these deeds.
 * @evidence contracts/testing.md#independent-expectations Node's documentation gives the functions, their forms, the argument that names the target and the flags that open for writing, and POSIX says which calls follow a final link; literal calls list them.
 * @evidence contracts/testing.md#distinguishing-cases A source outside against a target inside, both ends of a rename, read against write flags, a sibling whose name starts like the folder, an open folder in a protected one, a link against what it leads to, and a loopback host, a pipe and a port alone against a named host differ. A refused call never reaches its original.
 * @evidence contracts/testing.md#execution-ownership An in-process unit. No refused name exists, and its thread writes one file and a link into a folder TestProject owns. The listeners' context belongs to test_unit_worker_isolates_and_reports_each_file.
 */
export async function test_unit_guard_keeps_cases_off_the_network_and_the_checkout(): Promise<void> {
  const root = path.resolve("/guarded");
  const rootAlias = path.resolve("/guarded-link");
  const inside = path.join(root, "file");
  const outside = path.resolve("/elsewhere/file");
  const reached: string[] = [];
  const names: [name: string, args: unknown[]][] = [
    ["appendFile", [inside, ""]],
    ["chmod", [inside, 0]],
    ["chown", [inside, 0, 0]],
    ["copyFile", [outside, inside]],
    ["cp", [outside, inside]],
    ["lchmod", [inside, 0]],
    ["lchown", [inside, 0, 0]],
    ["link", [outside, inside]],
    ["lutimes", [inside, 0, 0]],
    ["mkdir", [inside]],
    ["mkdtemp", [inside]],
    ["mkdtempDisposable", [inside]],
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
  // What each link of the second part holds.
  const elsewhere = path.dirname(outside);
  const at = (name: string): string => path.join(elsewhere, name);
  const links = new Map([
    [rootAlias, root],
    [at("door"), root],
    [at("deep"), path.join(root, "deep")],
    [at("alias"), inside],
    [at("second"), "alias"],
    [at("relative"), path.join("door", "file")],
    [at("circle"), "ring"],
    [at("ring"), "circle"],
    [at("away"), outside],
  ]);
  const { enter, refuse } = createUnitRefusals((deed) =>
    assert.fail(`${deed} belongs to no case`),
  );
  guardUnitWrites(
    Object.assign(target as object, {
      promises,
      constants: fs.constants,
      lstatSync: (name: string) =>
        links.has(name) ? { isSymbolicLink: () => true } : undefined,
      readlinkSync: (name: string) => links.get(name),
      realpathSync: {
        // No name but the links exists, so nothing else has a real path.
        native: (name: string) => {
          const link = links.get(name);
          if (link === undefined) throw new Error(`ENOENT: ${name}`);
          return path.resolve(elsewhere, link);
        },
      },
    }) as unknown as typeof fs,
    {
      guarded: [rootAlias],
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
  assert.throws(() => target.linkSync!(inside, outside), error);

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
  assert.deepEqual(reached.splice(0), [
    ...Array(4).fill("writeFileSync"),
    ...Array(4).fill("openSync"),
    "copyFileSync",
    "writeFile",
  ]);

  // 2.
  refusals = enter("test_links");
  const posix = path.sep === "/";
  for (const [name, args, place, spelled] of [
    ["writeFileSync", [at("door/file")], inside],
    ["mkdirSync", [at("door/file")], inside],
    ["rmSync", [at("door/file")], inside],
    ["symlinkSync", [outside, at("door/file")], inside],
    ["writeFileSync", [at("alias")], inside],
    ["openSync", [at("alias"), "w"], inside],
    ["linkSync", [at("alias"), outside], inside],
    ["writeFileSync", [at("second")], inside],
    ["writeFileSync", [at("relative")], inside],
    // A separator at the end names what is behind the link.
    ["rmSync", [at("door") + path.sep], root, at("door")],
    // POSIX leaves the folder behind the link; Windows never enters it.
    ...(posix
      ? ([["rmSync", [`${at("deep")}/../file`], inside, at("file")]] as const)
      : []),
  ] as readonly (readonly [string, readonly string[], string, string?])[])
    ledger.row(`${name} ${args}`, () =>
      assert.throws(() => target[name]!(...args), {
        message: `A unit case must not write ${place} through ${
          spelled ?? args.find((arg) => arg !== outside && arg !== "w")
        }: test_links`,
      }),
    );
  ledger.throwIfFailed("a link led into the protected folder");
  assert.equal(refusals().length, posix ? 11 : 10);
  assert.deepEqual(reached, []);
  refusals = enter("test_own_links");
  const harmless: [name: string, args: string[]][] = [
    ["unlinkSync", [at("alias")]],
    ["rmSync", [at("door")]],
    ["renameSync", [at("alias"), at("renamed")]],
    ["symlinkSync", [inside, at("new")]],
    ["writeFileSync", [at("away")]],
    ["writeFileSync", [at("circle")]],
    ["writeFileSync", [at("door/open/file")]],
    ...(posix
      ? []
      : ([["rmSync", [`${at("deep")}\\..\\file`]]] as [string, string[]][])),
  ];
  for (const [name, args] of harmless) target[name]!(...args);
  assert.deepEqual(refusals(), []);
  assert.deepEqual(
    reached,
    harmless.map(([name]) => name),
  );

  // 3.
  enter("test_network");
  const connected: unknown[][] = [];
  class Socket {
    public connect(...args: unknown[]): this {
      connected.push(args);
      return this;
    }
  }
  const asked: unknown[][] = [];
  const ask =
    (name: string) =>
    (...args: unknown[]): void =>
      void asked.push([name, ...args]);
  class Datagrams {}
  Object.assign(Datagrams.prototype, {
    connect: ask("connect"),
    send: ask("send"),
  });
  const createLookups = () => {
    class Resolver {}
    Object.assign(Resolver.prototype, {
      resolve4: ask("resolve4"),
      setServers: ask("setServers"),
    });
    const functions: Functions = {};
    for (const name of [
      "lookup",
      "lookupService",
      "resolve",
      "resolve4",
      "reverse",
    ])
      functions[name] = ask(name);
    return { functions, Resolver };
  };
  const lookups = createLookups();
  const promised = createLookups();
  Object.assign(promised.functions, { Resolver: promised.Resolver });
  Object.assign(lookups.functions, {
    Resolver: lookups.Resolver,
    promises: promised.functions,
  });
  guardUnitConnections(
    {
      dgram: { Socket: Datagrams },
      dns: lookups.functions,
      net: { Socket },
    } as unknown as Parameters<typeof guardUnitConnections>[0],
    refuse,
  );
  const socket = new Socket();
  const remote = { host: "registry.npmjs.org", port: 443 };
  for (const args of [[remote], [443, remote.host], [[remote, null]]])
    ledger.row(`connect to ${JSON.stringify(args)}`, () =>
      assert.throws(() => socket.connect(...args), {
        message:
          "A unit case must not connect to registry.npmjs.org:443: test_network",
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

  const datagrams = new Datagrams() as Functions;
  // An address of a range that documentation reserves.
  const host = "192.0.2.1";
  const done = (): void => {};
  for (const [name, args] of [
    ["connect", [53, host]],
    ["connect", [53, host, done]],
    ["send", ["text", 53, host]],
    ["send", ["text", 53, host, done]],
    ["send", ["text", 0, 4, 53, host]],
    ["send", ["text", 0, 4, 53, host, done]],
  ] as [string, unknown[]][])
    ledger.row(`${name} by ${args.length} arguments`, () =>
      assert.throws(() => datagrams[name]!(...args), {
        message: `A unit case must not ${name} to ${host}:53: test_network`,
      }),
    );
  const resolver = new lookups.Resolver() as Functions;
  const promisedResolver = new promised.Resolver() as Functions;
  for (const [title, answer, promise, name, args] of [
    ["", lookups, promised, "lookup", ["example.com"]],
    ["", lookups, promised, "lookupService", ["127.0.0.1", 80]],
    // A resolver asks a server for every name.
    ["", lookups, promised, "resolve", ["localhost"]],
    ["", lookups, promised, "reverse", ["127.0.0.1"]],
    [
      "resolver.",
      { functions: resolver },
      { functions: promisedResolver },
      "resolve4",
      ["example.com"],
    ],
  ] as [
    string,
    { functions: Functions },
    { functions: Functions },
    string,
    unknown[],
  ][]) {
    const refusal = {
      message: `A unit case must not look up ${args[0]}: test_network`,
    };
    ledger.row(`${title}${name}`, () =>
      assert.throws(() => answer.functions[name]!(...args, done), refusal),
    );
    await ledger.rowAsync(`promises.${title}${name}`, () =>
      assert.rejects(
        promise.functions[name]!(...args) as Promise<unknown>,
        refusal,
      ),
    );
  }
  ledger.throwIfFailed("a datagram or a lookup passed the guard");
  assert.deepEqual(asked, []);
  const near: [owner: Functions, name: string, args: unknown[]][] = [
    [datagrams, "connect", [53, done]],
    [datagrams, "send", ["text", done]],
    [datagrams, "send", ["text", 53, "127.0.0.1", done]],
    [datagrams, "send", ["text", 0, 4, 53, "::1"]],
    [datagrams, "send", ["text", 0, 4, done]],
    [lookups.functions, "lookup", ["localhost", done]],
    // An address is its own answer.
    [promised.functions, "lookup", [host]],
    [resolver, "setServers", [[host]]],
  ];
  for (const [owner, name, args] of near) await owner[name]!(...args);
  assert.deepEqual(
    asked,
    near.map(([, name, args]) => [name, ...args]),
  );

  // 4.
  const own = TestProject.tmpdir("ttsc-unit-guard-");
  const written = path.join(own, "file");
  // Beside the run root, and in the other folder every process writes to.
  const shared = [
    path.dirname(process.env.TTSC_TEST_RUN_ROOT!),
    ...(process.platform === "win32" ? [] : ["/tmp"]),
  ].map((folder) => path.join(folder, "ttsc-unit-guard", "missing"));
  const thread = new Worker(
    `(async () => {
      const { workerData, parentPort } = require("node:worker_threads");
      require(workerData.guard).enterCase("test_thread");
      const { symlinkSync, unlinkSync, writeFileSync } = await import("node:fs");
      const { rm } = await import("node:fs/promises");
      const { createSocket } = await import("node:dgram");
      const { lookup } = await import("node:dns/promises");
      const { fetchError } = await fetch("http://registry.invalid").catch(
        ({ cause }) => ({ fetchError: cause.message }));
      writeFileSync(workerData.written, "");
      const errors = [fetchError];
      const attempt = async (act) => {
        try { await act(); } catch ({ message }) { errors.push(message); }
      };
      await attempt(() => createSocket("udp4").send("", 53, "registry.invalid"));
      await attempt(() => lookup("registry.invalid"));
      await attempt(() => writeFileSync(workerData.missing, ""));
      await attempt(() => rm(workerData.missing));
      symlinkSync(workerData.checkout, workerData.link, "junction");
      await attempt(() => rm(workerData.through));
      unlinkSync(workerData.link);
      for (const name of workerData.shared) await attempt(() => rm(name));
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
        checkout: TestProject.WORKSPACE_ROOT,
        missing: path.join(
          TestProject.WORKSPACE_ROOT,
          "ttsc-unit-guard",
          "missing",
        ),
        link: path.join(own, "link"),
        through: path.join(own, "link", "ttsc-unit-guard", "missing"),
        shared,
      },
    },
  );
  const errors = await new Promise<string[]>((resolve, reject) => {
    thread.once("message", resolve);
    thread.once("error", reject);
  });
  await thread.terminate();
  assert.equal(errors.length, 6 + shared.length, errors.join("\n"));
  assert.match(errors[0]!, /must not connect to registry\.invalid:80/);
  assert.match(errors[1]!, /must not send to registry\.invalid:53/);
  assert.match(errors[2]!, /must not look up registry\.invalid/);
  for (const error of errors.slice(3)) assert.match(error, /must not write/);
  assert.match(errors[5]!, /missing through .*link/);
  assert.equal(fs.existsSync(written), true);
}
