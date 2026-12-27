import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { claimSharedCompile } from "../../../../../packages/unplugin/src/core/transform/session/claimSharedCompile";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a damaged store cannot keep a transform waiting for a publication
 * that no worker can write (#3388).
 *
 * 1. Claim over files, directory links and a directory in place of an owner.
 * 2. Refuse inspection or retirement and check the original token survives.
 * 3. Release or replace the holder during retirement and let the waiter retry.
 *
 * @evidence contracts/testing.md#behavioral-verification
 *   Calls claimSharedCompile over native entries. The pause counts waits and
 *   bounds a stalled claim. Each refusal targets one store operation.
 * @evidence contracts/testing.md#independent-expectations
 *   A caller without a claim can compile locally. An unusable lock gives it
 *   nothing to wait for. A competing owner keeps its own token until release.
 * @evidence contracts/testing.md#distinguishing-cases
 *   Broken and live links, malformed entries and denied operations leave no
 *   claim. A concurrent change allows a later claim. The former holder unit
 *   owns heartbeat timing, silent unnamed directories and competing waiters.
 * @evidence contracts/testing.md#execution-ownership
 *   The exported unit uses one temporary store, per-call filesystem operations
 *   and a pause callback. No compiler, child process or timer delay is needed.
 */
export async function test_shared_compile_bypasses_unusable_locks(): Promise<void> {
  const native = fs.promises;
  const store = TestProject.tmpdir("ttsc-unplugin-lock-");
  const identity = "a".repeat(32);
  const state = "b".repeat(64);
  const lock = path.join(store, `${identity}-${state}.lock`);
  const owner = path.join(lock, "owner");
  const dead = `${0x7fffffff}:gone`;
  const live = `${process.pid}:here`;
  const unusable = async (io = native) => {
    let waits = 0;
    const claim = await claimSharedCompile(store, identity, state, {
      adopt: true,
      environment: {},
      io,
      pause: async () => {
        if (++waits > 1) throw new Error("stalled waiter");
      },
    });
    if (claim?.kind === "compile") claim.release();
    assert.equal(waits, 0, "an unusable lock must not wait");
    assert.equal(claim, undefined);
  };

  // The first claim also prunes. A link to a departed holder's directory
  // belongs to neither the pruner nor a new claimant.
  const target = path.join(store, "target");
  const file = path.join(target, "owner");
  const other = path.join(store, "other.lock");
  const moved = path.join(store, "moved");
  const kind = process.platform === "win32" ? "junction" : "dir";
  fs.mkdirSync(target);
  fs.writeFileSync(file, dead);
  fs.symlinkSync(target, other, kind);
  fs.mkdirSync(moved);
  fs.symlinkSync(moved, lock, kind);
  fs.rmdirSync(moved);
  await unusable();
  assert.ok(fs.lstatSync(lock).isSymbolicLink());
  assert.ok(fs.lstatSync(other).isSymbolicLink());
  fs.unlinkSync(lock);
  fs.renameSync(other, lock);
  await unusable();
  assert.ok(fs.lstatSync(lock).isSymbolicLink());
  assert.equal(fs.readFileSync(file, "utf8"), dead);
  fs.unlinkSync(lock);

  fs.writeFileSync(lock, "other");
  await unusable();
  assert.equal(fs.readFileSync(lock, "utf8"), "other");
  fs.unlinkSync(lock);
  fs.mkdirSync(lock);
  fs.mkdirSync(owner);
  await unusable();
  assert.ok(fs.lstatSync(owner).isDirectory());
  fs.rmdirSync(owner);

  fs.writeFileSync(owner, dead);
  for (const [operation, code, count] of [
    ["lstat", "ENOENT", 2],
    ["lstat", "EACCES", 1],
    ["readFile", "EACCES", 1],
    ["rename", "EACCES", 1],
    ["moved", "EACCES", 1],
  ] as const) {
    let denied = 0;
    const io = new Proxy(native, {
      get: (host, property) => {
        const member = Reflect.get(host, property);
        if (property !== (operation === "moved" ? "readFile" : operation))
          return member;
        return async (...args: unknown[]) => {
          const source = args[0];
          if (
            operation === "moved"
              ? String(source).includes(".retired")
              : source === (operation === "readFile" ? owner : lock)
          ) {
            if (++denied > count) throw new Error("repeated refusal");
            throw Object.assign(new Error("denied"), { code });
          }
          return Reflect.apply(member, host, args);
        };
      },
    });
    await unusable(io);
    assert.equal(denied, count, operation);
    assert.equal(fs.readFileSync(owner, "utf8"), dead, operation);
  }

  // A real release during inspection opens the path on the very next claim.
  let released = false;
  const retry = await claimSharedCompile(store, identity, state, {
    adopt: false,
    io: new Proxy(native, {
      get: (host, property) => {
        const member = Reflect.get(host, property);
        if (property !== "lstat") return member;
        return async (...args: unknown[]) => {
          if (args[0] === lock && !released) {
            released = true;
            fs.rmSync(lock, { recursive: true });
          }
          return Reflect.apply(member, host, args);
        };
      },
    }),
    pause: async () => {
      throw new Error("released before inspection");
    },
  });
  if (retry?.kind === "compile") retry.release();
  assert.ok(released);
  assert.equal(retry?.kind, "compile");

  for (const replaced of [false, true]) {
    fs.mkdirSync(lock);
    fs.writeFileSync(owner, dead);
    let waits = 0;
    const claim = await claimSharedCompile(store, identity, state, {
      adopt: false,
      io: {
        ...native,
        rename: async (from, to) => {
          if (from === lock) {
            if (replaced) fs.writeFileSync(owner, live);
            else fs.rmSync(lock, { recursive: true });
          }
          await native.rename(from, to);
        },
      },
      pause: async () => {
        if (++waits > 1) throw new Error("ignored release");
        if (replaced) {
          assert.equal(fs.readFileSync(owner, "utf8"), live);
          fs.rmSync(lock, { recursive: true });
        }
      },
    });
    if (claim?.kind === "compile") claim.release();
    assert.equal(claim?.kind, "compile");
    assert.equal(waits, 1);
    assert.equal(fs.existsSync(lock), false);
  }
  assert.deepEqual(fs.readdirSync(store), ["target"]);
}
