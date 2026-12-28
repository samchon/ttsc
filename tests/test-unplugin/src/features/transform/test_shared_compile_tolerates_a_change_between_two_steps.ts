import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { SharedCompilePayloads } from "../../../../../packages/unplugin/src/core/transform/session/SharedCompilePayloads";
import { claimSharedCompile } from "../../../../../packages/unplugin/src/core/transform/session/claimSharedCompile";
import { ProcessOwner } from "../../../../../packages/unplugin/src/core/transform/utils/ProcessOwner";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredStateLock } from "../../internal/shared-compile/AuthoredStateLock";

/**
 * Verifies a claim, a publication and a prune keep the store correct when
 * another process changes it between two of their steps.
 *
 * Every process of a session writes into one store without a common lock. A
 * step that trusted what the step before it saw would replace a newer result,
 * delete the files of a reader, or end a build that could compile for itself.
 *
 * 1. Publish and release while the claim looks away, and require the adoption.
 * 2. Give the lock to a successor, or refuse a write, during a publication.
 * 3. Remove the publication, its payloads or the use marker around an adoption.
 * 4. Prune over markers and partial files of live and dead owners, and over a
 *    manifest that vanishes between the two listings.
 *
 * @evidence contracts/testing.md#behavioral-verification claimSharedCompile runs whole over real files. Supplied operations make the change of the other process at the named step.
 * @evidence contracts/testing.md#independent-expectations The authored texts and scratch paths tell which publication remains, and the generation of the successor which lock. A process that cannot use the store has to compile for itself.
 * @evidence contracts/testing.md#distinguishing-cases A holder loses its lock before and after its manifest is written, or keeps it while the disk refuses the write. Markers of a dead process, a live process and a dead worker lie beside each other, and a directory stands where only a file can be removed.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. Each row owns a temporary store, and no row waits for a timer.
 */
export async function test_shared_compile_tolerates_a_change_between_two_steps(): Promise<void> {
  const native = fs.promises;
  type IO = SharedCompilePayloads.IO;
  const identity = "a".repeat(32);
  const [first, second] = ["1".repeat(32), "2".repeat(32)] as const;
  const dead = String(AuthoredStateLock.ABSENT_PID);
  const sha256 = (content: string | Buffer): string =>
    crypto.createHash("sha256").update(content).digest("hex");
  const refusal = (code: string): Error =>
    Object.assign(new Error(code), { code });
  const open = () => {
    const store = TestProject.tmpdir("ttsc-unplugin-between-");
    const name = (state: string): string => `${identity}-${state}`;
    const lock = path.join(store, `${name(first)}.lock.v3`);
    const manifest = path.join(store, `${name(first)}.json`);
    const claim = async (io: IO = native, state: string = first) =>
      claimSharedCompile(store, identity, state, {
        adopt: false,
        io,
        pause: () => assert.fail("nothing holds the lock"),
      });
    return {
      held: path.join(lock, "current"),
      lock,
      manifest,
      name,
      store,
      uses: path.join(store, "uses"),
      adopt: (io: IO = native, state: string = first) =>
        claimSharedCompile(store, identity, state, {
          adopt: true,
          environment: {},
          io,
          pause: () => assert.fail("nothing holds the lock"),
        }),
      publish: async (
        text: string,
        io: IO = native,
        state: string = first,
      ): Promise<void> => {
        const held = await claim(io, state);
        assert.ok(held?.kind === "compile");
        try {
          await held.publish({
            externalInputHashes: {},
            externalInputRealpaths: {},
            result: { type: "success", typescript: { "main.ts": text } },
            scratchDirectory: `/${text}`,
          });
        } finally {
          held.release();
        }
      },
      published: (): string =>
        JSON.parse(fs.readFileSync(manifest, "utf8")).scratchDirectory,
    };
  };
  const textOf = (claim: Awaited<ReturnType<typeof claimSharedCompile>>) => {
    assert.ok(claim?.kind === "adopt");
    return claim.publication.result.typescript["main.ts"];
  };
  const compiles = (
    claim: Awaited<ReturnType<typeof claimSharedCompile>>,
  ): void => {
    assert.ok(claim?.kind === "compile");
    claim.release();
  };
  const ledger = new TestFailureLedger();

  // 1. The other worker publishes between the look and the lock.
  await ledger.rowAsync(
    "a publication that arrives before the lock",
    async () => {
      const at = open();
      await at.publish("one");
      let reads = 0;
      const io = {
        ...native,
        readFile: async (file: string, encoding?: BufferEncoding) => {
          if (file === at.manifest && ++reads === 1) throw refusal("ENOENT");
          return native.readFile(file, encoding);
        },
      } as IO;
      assert.equal(textOf(await at.adopt(io)), "one");
      assert.equal(reads, 2);
      assert.equal(fs.existsSync(at.lock), false, "the lock is released");
    },
  );

  // 2. The holder loses its lock, or its disk, while it publishes.
  const staged = (at: ReturnType<typeof open>, file: unknown): boolean =>
    path.dirname(String(file)) === at.held && String(file).endsWith(".tmp");
  await ledger.rowAsync("a successor during the replacement", async () => {
    const at = open();
    await at.publish("one");
    let successor: string | undefined;
    await at.publish("two", {
      ...native,
      mkdir: (async (directory: string, options?: fs.MakeDirectoryOptions) => {
        const made = await native.mkdir(directory, options);
        if (path.dirname(directory) === at.held)
          successor = AuthoredStateLock.succeed(at.lock);
        return made;
      }) as IO["mkdir"],
      rename: async (from, to) => {
        if (to === at.manifest) throw refusal("EPERM");
        await native.rename(from, to);
      },
    });
    assert.equal(at.published(), "/one");
    assert.ok(successor !== undefined);
    assert.equal(AuthoredStateLock.holder(at.lock), successor);
    AuthoredStateLock.free(at.lock);
  });
  await ledger.rowAsync("a successor during the write", async () => {
    const at = open();
    await at.publish("one");
    let successor: string | undefined;
    await at.publish("two", {
      ...native,
      writeFile: async (file, data, options) => {
        // The name of the former holder now leads into the next generation.
        if (staged(at, file)) successor = AuthoredStateLock.succeed(at.lock);
        await native.writeFile(file, data, options);
      },
    });
    assert.equal(at.published(), "/one");
    assert.ok(successor !== undefined);
    assert.equal(AuthoredStateLock.holder(at.lock), successor);
    assert.deepEqual(fs.readdirSync(at.held).sort(), [
      "generation",
      "owner.json",
    ]);
    AuthoredStateLock.free(at.lock);
  });
  await ledger.rowAsync("a partial write that cannot be removed", async () => {
    const at = open();
    await at.publish("one");
    await at.publish("two", {
      ...native,
      writeFile: async (file, data, options) => {
        if (staged(at, file)) {
          fs.mkdirSync(String(file));
          throw refusal("EIO");
        }
        await native.writeFile(file, data, options);
      },
    });
    assert.equal(at.published(), "/one");
    assert.equal(fs.existsSync(at.lock), false);
  });

  // 3. The store changes around an adoption.
  await ledger.rowAsync("a publication that vanishes when read", async () => {
    const at = open();
    await at.publish("one");
    const io = {
      ...native,
      readFile: async (file: string, encoding?: BufferEncoding) => {
        const content = await native.readFile(file, encoding);
        if (file === at.manifest) fs.unlinkSync(file);
        return content;
      },
    } as IO;
    assert.equal(textOf(await at.adopt(io)), "one");
  });
  await ledger.rowAsync("payloads that vanished", async () => {
    const at = open();
    await at.publish("one");
    fs.rmSync(path.join(at.store, "payloads"), { recursive: true });
    compiles(await at.adopt());
    await at.publish("one");
    assert.equal(textOf(await at.adopt()), "one");
  });
  await ledger.rowAsync("a marker that vanished or is taken", async () => {
    const at = open();
    await at.publish("one");
    await at.publish("two", native, second);
    const marker = (): string => {
      const prefix = `${at.name(first)}.${sha256(fs.readFileSync(at.manifest))}_`;
      const found = fs
        .readdirSync(at.uses)
        .filter((entry) => entry.startsWith(prefix));
      assert.equal(found.length, 1, "one adoption has one marker");
      return path.join(at.uses, found[0]!);
    };
    assert.equal(textOf(await at.adopt()), "one");
    const own = marker();
    fs.unlinkSync(own);
    assert.equal(textOf(await at.adopt()), "one");
    assert.equal(marker(), own, "the next adoption writes it again");

    // Only this process's latest state stays marked. The removal of the
    // previous marker is a courtesy to the next prune.
    fs.unlinkSync(own);
    fs.mkdirSync(path.join(own, "kept"), { recursive: true });
    assert.equal(textOf(await at.adopt(native, second)), "two");

    // An adoption that cannot be marked could lose its payloads to a prune.
    compiles(await at.adopt());
    assert.deepEqual(
      fs.readdirSync(at.store).filter((entry) => entry.endsWith(".tmp")),
      [],
    );
  });

  // 4. The prune after a publication meets the files of other owners.
  await ledger.rowAsync("markers and partial files", async () => {
    const at = open();
    await at.publish("one");
    await at.publish("two", native, second);
    const descriptor = fs.openSync(at.manifest, "r");
    try {
      const worker = `w1-${descriptor}-${"0".repeat(32)}_`;
      const marked = (state: string, owner: string): string =>
        path.join(at.uses, `${at.name(state)}.${owner}`);
      const gone = [
        marked(first, `${worker}${dead}`),
        marked(first, `${worker}${ProcessOwner.name()}`),
        marked(second, `${worker}${ProcessOwner.name()}`),
        path.join(at.store, `${at.name(first)}.json.${dead}.1.tmp`),
      ];
      const alive = marked(first, `${worker}${process.pid}`);
      const occupied = [
        marked(second, dead),
        path.join(at.store, `${at.name(first)}.json.${dead}.0.tmp`),
      ];
      for (const file of [...gone, alive]) fs.writeFileSync(file, "");
      for (const directory of occupied)
        fs.mkdirSync(path.join(directory, "kept"), { recursive: true });
      await at.publish("three", native, "3".repeat(32));
      assert.deepEqual(
        gone.filter((file) => fs.existsSync(file)),
        [],
      );
      for (const file of [alive, ...occupied]) assert.ok(fs.existsSync(file));
    } finally {
      fs.closeSync(descriptor);
    }
  });
  await ledger.rowAsync(
    "a manifest that vanishes between listings",
    async () => {
      const at = open();
      await at.publish("one");
      const orphan = SharedCompilePayloads.locate(at.store, sha256("orphan"));
      fs.writeFileSync(orphan, "orphan");
      let inspections = 0;
      const io = {
        ...native,
        stat: async (file: string, options?: fs.StatOptions) => {
          if (file === at.manifest && ++inspections === 2)
            throw refusal("ENOENT");
          return native.stat(file, options);
        },
      } as IO;
      await at.publish("two", io, second);
      assert.equal(inspections, 2);
      assert.equal(fs.existsSync(orphan), false);
      assert.equal(textOf(await at.adopt()), "one");
    },
  );
  ledger.throwIfFailed("the store did not survive a change");
}
