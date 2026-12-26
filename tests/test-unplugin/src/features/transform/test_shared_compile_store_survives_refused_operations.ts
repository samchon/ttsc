import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { SharedCompilePayloads } from "../../../../../packages/unplugin/src/core/transform/session/SharedCompilePayloads";
import type { TtscSharedCompilePublication } from "../../../../../packages/unplugin/src/core/transform/session/TtscSharedCompilePublication";
import { claimSharedCompile } from "../../../../../packages/unplugin/src/core/transform/session/claimSharedCompile";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the shared store keeps its rules when the filesystem refuses an
 * operation, and reclaims only what no process still needs.
 *
 * Windows refuses to replace a file that another worker holds open, and a full
 * disk stops a write halfway. A store that then trusted a wrong payload, lost a
 * named one or kept partial files would serve a wrong module or grow forever.
 *
 * 1. Refuse a payload's rename while the store holds the same bytes, other bytes
 *    or none, and stop a write halfway.
 * 2. Retire payloads while the manifests cannot be listed, while one is named
 *    again and while a rename is refused, beside partial files of a dead and a
 *    live writer. An old payload that is moved aside counts as just written.
 * 3. Refuse the manifest's rename once and twice. Interrupt the inventory of live
 *    and damaged manifests. Read a held result after the interruption and
 *    require the next complete prune to remove damage and excess history.
 * 4. Wait for a held lock, and require growing pauses with an upper bound. Claim
 *    from a store that is a file, and require no claim.
 *
 * @evidence contracts/testing.md#behavioral-verification The real write, retire, publish and claim run over real files. The supplied operations fail where a system would, and the files that remain are compared.
 * @evidence contracts/testing.md#independent-expectations The texts, their SHA-256 names, the refusals and the pauses are authored literals. A zero history budget leaves only live states after a complete inspection.
 * @evidence contracts/testing.md#distinguishing-cases Matching stored bytes contrast with other and absent ones, a named payload with an unnamed one, a dead writer with a live one, one refusal with two, and a damaged manifest with a valid one. Refuse each live marker and manifest probe and a history size probe, then allow them all.
 * @evidence contracts/testing.md#execution-ownership Unit layer: one process over temporary stores. The operations and the pause are parameters, so every system runs every row.
 */
export async function test_shared_compile_store_survives_refused_operations(): Promise<void> {
  const native = fs.promises;
  const sha256 = (text: string): string =>
    crypto.createHash("sha256").update(text).digest("hex");
  const refusal = (code: string): Error =>
    Object.assign(new Error(code), { code });
  const text = "export const value = 1;\n";
  const key = sha256(text);
  const result = {
    type: "success" as const,
    typescript: { "main.ts": text },
  };
  const temporary = (): string => TestProject.tmpdir("ttsc-unplugin-refused-");
  const files = (store: string): string[] =>
    fs.readdirSync(path.join(store, "payloads")).sort();

  // 1. A refused replacement is trusted only for the bytes the key names.
  for (const [held, accepted] of [
    [text, true],
    ["export const value = 2;\n", false],
    [undefined, false],
  ] as const) {
    const store = temporary();
    const writing = SharedCompilePayloads.write(store, result, {
      ...native,
      rename: async (_from, to) => {
        if (held !== undefined) fs.writeFileSync(to, held);
        throw refusal("EPERM");
      },
    });
    if (accepted)
      assert.deepEqual((await writing).typescript, { "main.ts": key });
    else await assert.rejects(writing, { code: "EPERM" });
    assert.deepEqual(
      files(store),
      held === undefined ? [] : [key],
      "no partial file remains",
    );
  }
  const full = temporary();
  await assert.rejects(
    SharedCompilePayloads.write(full, result, {
      ...native,
      writeFile: async (file) => {
        fs.writeFileSync(file as string, "export");
        throw refusal("ENOSPC");
      },
    }),
    { code: "ENOSPC" },
  );
  assert.deepEqual(files(full), [], "a stopped write leaves nothing");

  // 2. What a prune moves aside goes back unless no manifest names it.
  const dead = 0x7fffffff;
  const [kept, named, orphan] = ["kept", "named", "orphan"].map(sha256) as [
    string,
    string,
    string,
  ];
  const partialOf = (pid: number): string => `${key}.${pid}.0.tmp`;
  const live = partialOf(process.pid);
  for (const [label, listing, rename, expected, asked] of [
    ["listed", async () => new Set([named]), native.rename, [kept, named], 1],
    [
      "not listed",
      async () => {
        throw refusal("EIO");
      },
      native.rename,
      [kept, named, orphan],
      1,
    ],
    [
      "not moved",
      async () => new Set<string>(),
      async () => {
        throw refusal("EPERM");
      },
      [kept, named, orphan],
      0,
    ],
  ] as const) {
    const store = temporary();
    fs.mkdirSync(path.join(store, "payloads"));
    const old = new Date(Date.now() - 48 * 3_600_000);
    for (const name of [kept, named, orphan, live, partialOf(dead)]) {
      const file = path.join(store, "payloads", name);
      fs.writeFileSync(file, name);
      fs.utimesSync(file, old, old);
    }
    let listings = 0;
    await SharedCompilePayloads.retire(
      store,
      new Set([kept]),
      async () => {
        listings += 1;
        // Another process table reclaims what was not written for a day, so a
        // payload counts its age from the move (samchon/ttsc#2521).
        const aside = files(store).filter(
          (name) => name.endsWith(".tmp") && name !== live,
        );
        assert.equal(aside.length, 2, label);
        for (const name of aside)
          assert.ok(
            fs.statSync(path.join(store, "payloads", name)).mtimeMs >
              old.getTime() + 24 * 3_600_000,
            "an old payload moved aside looks abandoned",
          );
        return listing();
      },
      (owner, left) => {
        assert.ok(fs.existsSync(left), "its age can be read");
        return owner === String(dead);
      },
      { ...native, rename },
    );
    assert.deepEqual(files(store), [...expected, live].sort(), label);
    assert.equal(listings, asked, `${label}: manifests are listed when needed`);
  }
  await SharedCompilePayloads.retire(
    temporary(),
    new Set(),
    () => assert.fail("a store without payloads asks nothing"),
    () => true,
    native,
  );

  // 3. A manifest another worker holds open is removed, then renamed again.
  const store = temporary();
  const identity = "a".repeat(32);
  const publication = (scratch: string): TtscSharedCompilePublication => ({
    externalInputHashes: {},
    externalInputRealpaths: {},
    result,
    scratchDirectory: scratch,
  });
  const publish = async (
    state: string,
    scratch: string,
    io: SharedCompilePayloads.IO = native,
  ): Promise<void> => {
    const claim = await claimSharedCompile(store, identity, state, {
      adopt: false,
      io,
    });
    assert.ok(claim?.kind === "compile");
    try {
      await claim.publish(publication(scratch));
    } finally {
      claim.release();
    }
  };
  const state = "b".repeat(32);
  const manifest = path.join(store, `${identity}-${state}.json`);
  const scratchOf = (file: string): string =>
    JSON.parse(fs.readFileSync(file, "utf8")).scratchDirectory;
  const refusing = (times: number): SharedCompilePayloads.IO => ({
    ...native,
    rename: async (from, to) => {
      if (to === manifest && times-- > 0) throw refusal("EPERM");
      await native.rename(from, to);
    },
  });
  await publish(state, "/first");
  await publish(state, "/second", refusing(1));
  assert.equal(scratchOf(manifest), "/second");
  await publish(state, "/third", refusing(2));
  assert.equal(fs.existsSync(manifest), false, "nothing stale is offered");
  assert.deepEqual(
    fs.readdirSync(store).filter((name) => /\.(tmp|lock)$/.test(name)),
    [],
    "a failed publication leaves nothing",
  );

  // A manifest that names nothing usable is removed by the next prune.
  await publish(state, "/fourth");
  const usable = JSON.parse(fs.readFileSync(manifest, "utf8"));
  const damaged = [
    "{",
    "null",
    "[]",
    JSON.stringify({ ...usable, format: 1 }),
    JSON.stringify({ ...usable, result: null }),
    JSON.stringify({ ...usable, result: { typescript: [] } }),
    JSON.stringify({ ...usable, result: { typescript: { a: "../a" } } }),
    JSON.stringify({ ...usable, result: { sourceMaps: { a: "x" } } }),
  ].map((stored, index) => {
    const file = path.join(store, `${String(index).repeat(32)}-${state}.json`);
    fs.writeFileSync(file, stored);
    return path.basename(file);
  });
  await publish("c".repeat(32), "/fifth");
  const remaining = fs.readdirSync(store);
  assert.deepEqual(
    damaged.filter((name) => remaining.includes(name)),
    [],
  );
  assert.equal(scratchOf(manifest), "/fourth", "a usable one stays");

  // A lazy reader still needs its files when another worker prunes (#3276).
  for (const [operation, target] of [
    ["stat", "manifest"],
    ["readFile", "manifest"],
    ["readdir", "uses"],
    ["access", "manifest"],
    ["stat", "payload"],
  ] as const) {
    const directory = temporary();
    const held = path.join(directory, path.basename(manifest));
    const uses = path.join(directory, "uses");
    const payloads = path.join(directory, "payloads");
    fs.mkdirSync(payloads);
    fs.copyFileSync(manifest, held);
    fs.writeFileSync(path.join(payloads, key), text);
    const reader = await claimSharedCompile(directory, identity, state, {
      adopt: true,
      environment: {},
    });
    assert.ok(reader?.kind === "adopt");
    assert.ok(reader.publication.result.type === "success");
    const markers = fs.readdirSync(uses);
    assert.equal(markers.length, 1);
    // Only a publisher depends on the path. The reader keeps its own keys.
    const publisher = path.join(uses, `${identity}-${state}.${process.pid}`);
    if (operation === "access") fs.writeFileSync(publisher, "");

    const broken = path.join(directory, `${"d".repeat(32)}-${state}.json`);
    const history = path.join(directory, `${"e".repeat(32)}-${state}.json`);
    const previous = sha256("previous");
    const payload = path.join(payloads, previous);
    fs.writeFileSync(broken, "{");
    fs.writeFileSync(payload, "previous");
    fs.writeFileSync(
      history,
      JSON.stringify({
        ...usable,
        result: { ...result, typescript: { "main.ts": previous } },
      }),
    );
    const refused = { manifest: held, uses, payload }[target];
    let attempts = 0;
    const interrupted = new Proxy(native, {
      get: (host, property) => {
        const member = Reflect.get(host, property);
        if (property !== operation) return member;
        return async (...args: unknown[]) => {
          if (args[0] === refused) {
            attempts++;
            throw refusal(operation === "access" ? "EACCES" : "EIO");
          }
          return Reflect.apply(member, host, args);
        };
      },
    });
    const prune = async (
      io: SharedCompilePayloads.IO,
      publications: number,
    ): Promise<void> => {
      const owner = await claimSharedCompile(directory, "f".repeat(32), state, {
        adopt: false,
        limits: { publications },
        io,
      });
      assert.ok(owner?.kind === "compile");
      try {
        await owner.publish({
          ...publication("/other"),
          result: { type: "success", typescript: {} },
        });
      } finally {
        owner.release();
      }
    };
    await prune(interrupted, target === "payload" ? 1 : 0);
    assert.equal(
      fs.existsSync(held),
      true,
      `a refused ${target} ${operation} must preserve a live publication`,
    );
    assert.equal(attempts, 1);
    assert.ok(fs.existsSync(path.join(uses, markers[0]!)));
    if (operation === "access") assert.ok(fs.existsSync(publisher));
    assert.equal(reader.publication.result.typescript["main.ts"], text);
    assert.ok(fs.existsSync(broken));
    assert.ok(fs.existsSync(history));
    await prune(native, 0);
    assert.equal(fs.existsSync(broken), false);
    assert.equal(fs.existsSync(history), false);
    assert.deepEqual(files(directory), [key]);
    assert.equal(reader.publication.result.typescript["main.ts"], text);
  }

  // 4. Pauses double from 20 ms and stop growing at 250 ms.
  const lock = path.join(store, `${identity}-${state}.lock`);
  fs.mkdirSync(lock);
  fs.writeFileSync(path.join(lock, "owner"), `${process.pid}:here`);
  const pauses: number[] = [];
  const claim = await claimSharedCompile(store, identity, state, {
    adopt: false,
    pause: async (milliseconds) => {
      pauses.push(milliseconds);
      if (pauses.length === 7) fs.rmSync(lock, { recursive: true });
    },
  });
  assert.ok(claim?.kind === "compile");
  claim.release();
  assert.deepEqual(pauses, [20, 40, 80, 160, 250, 250, 250]);

  // A store that is no directory leaves the worker to compile for itself.
  assert.equal(
    await claimSharedCompile(manifest, identity, state, {
      adopt: true,
      environment: {},
    }),
    undefined,
  );
}
