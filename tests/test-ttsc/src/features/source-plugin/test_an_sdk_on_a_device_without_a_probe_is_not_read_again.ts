import assert from "node:assert/strict";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import type { Worker } from "node:worker_threads";

import { PluginBuildEnvironmentReadings } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentReadings";
import { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentWitness";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { WitnessedLoadAnswers } from "../../../../../packages/ttsc/src/plugin/internal/source/WitnessedLoadAnswers";
import { hashPluginBuildEnvironment } from "../../../../../packages/ttsc/src/plugin/internal/source/hashPluginBuildEnvironment";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { nextFilesystemTick } from "../../../../utils/src/internal/nextFilesystemTick";
import { passClock } from "../../../../utils/src/internal/passClock";

/**
 * Verifies an unchanged SDK is read once where ttsc has no clock probe
 * (samchon/ttsc#4053).
 *
 * An SDK can lie on another device than the cache, the project and the
 * temporary folders. Its files then never counted as settled, so every start
 * and every module a bundler delivered read all of them. The change times of
 * the SDK's own entries tell that the clock of its device has moved on.
 *
 * 1. Read an SDK whose folders changed after its files, without a probe on its
 *    device. Start again with what is on the disk alone: the same digest, and
 *    no file is read, neither for the digest nor for the stored answer.
 * 2. Write one file last. The next plugin module, a later start and the check of
 *    the stored answer read that file alone, also after an edit that keeps its
 *    size.
 * 3. Edit another file beside it, with its former modification time. Both are
 *    read, and afterwards only the edited one.
 * 4. Change a file of an SDK that was read, with the same size and its former
 *    modification time: the stored answer is refused and the file is read.
 * 5. Write a file again while it is read, in the same tick, and change a folder
 *    behind it: that file is read again, although it looks settled later.
 * 6. Deliver two modules of one bundler session: both keep the environment, and no
 *    check reads a file.
 *
 * @evidence contracts/testing.md#behavioral-verification The production reader, its stored answers and the prepared readings of a bundler run over a real SDK folder. A store without references stands for the device without a probe.
 * @evidence contracts/testing.md#independent-expectations The names of the read files are written by hand. The files a check reads are the rows that name a digest of content. A reading without any store takes every byte, and its digest must equal the one that reused digests.
 * @evidence contracts/testing.md#distinguishing-cases Nothing written last, one file written last and edited again, a settled file edited beside it, a changed file whose modification time was restored, and a file that was written again behind its reading.
 * @evidence contracts/testing.md#execution-ownership One temporary folder and an authored worker. No Go command, thread or other device is needed.
 */
export async function test_an_sdk_on_a_device_without_a_probe_is_not_read_again(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-sdk-other-device-"),
  );
  const others = Array.from({ length: 64 }, (_, index) => {
    const other = path.join(root, "others", String(index));
    fs.mkdirSync(other, { recursive: true });
    fs.writeFileSync(path.join(other, "VERSION"), "go1.28");
    return other;
  });
  nextFilesystemTick(root);
  const store = PluginContentIdentities.open({
    projectRoot: root,
    cacheDir: path.join(root, "cache"),
    env: {},
  });
  assert.ok(store);
  /**
   * Another start: its own store, and no probe on the device of the SDK. While
   * a file is not settled, no memo of this process answers for the SDK.
   */
  const start = (): PluginContentIdentities.Store => ({
    ...store,
    references: new Map(),
    listings: new Set(),
  });
  const ledger = new TestFailureLedger();

  // 1.
  ledger.row("folders that changed after the files", () => {
    const sdk = author(root, "finished");
    touchFolder(sdk);
    settle(root);
    const first = read(root, sdk, start());
    assert.deepEqual(first.reads, FILES);
    assert.deepEqual(checked(sdk, first.witness), []);
    remember(start(), sdk, first);

    // Another process has the records on the disk and not the memo of this one,
    // which keeps 64 settled SDKs.
    for (const other of others) read(root, other, store);
    const later = read(root, sdk, start());
    assert.deepEqual(later.reads, [], "a later start");
    assert.equal(later.digest, first.digest);
    const kept = recall(start(), sdk);
    assert.equal(kept?.value, first.digest);
    assert.deepEqual(checked(sdk, kept.witness), []);
  });

  // 2.
  ledger.row("one file that was written last", () => {
    const sdk = author(root, "last");
    fs.writeFileSync(path.join(sdk, "VERSION"), "go1.28");
    settle(root);
    const load = start();
    const first = read(root, sdk, load);
    assert.deepEqual(first.reads, FILES);
    assert.deepEqual(checked(sdk, first.witness), ["VERSION"]);
    for (const [name, next] of [
      ["the next plugin module", load],
      ["a later start", start()],
    ] as const) {
      const again = read(root, sdk, next);
      assert.deepEqual(again.reads, ["VERSION"], name);
      assert.equal(again.digest, first.digest, name);
      assert.deepEqual(checked(sdk, again.witness), ["VERSION"], name);
    }
    remember(start(), sdk, first);
    const kept = recall(start(), sdk);
    assert.equal(kept?.value, first.digest);
    assert.deepEqual(checked(sdk, kept.witness), ["VERSION"]);

    fs.writeFileSync(path.join(sdk, "VERSION"), "go1.29");
    settle(root);
    const edited = read(root, sdk, start());
    assert.deepEqual(edited.reads, ["VERSION"], "an edit");
    assert.notEqual(edited.digest, first.digest);
    assert.equal(edited.digest, read(root, sdk).digest);
  });

  // 3.
  ledger.row("a settled file edited beside the last one", () => {
    const sdk = author(root, "beside");
    fs.writeFileSync(path.join(sdk, "VERSION"), "go1.28");
    settle(root);
    const first = read(root, sdk, start());
    rewrite(path.join(sdk, "src", "a.go"), "package z\n");
    settle(root);
    const next = read(root, sdk, start());
    assert.deepEqual(next.reads, ["VERSION", "src/a.go"]);
    assert.notEqual(next.digest, first.digest);
    assert.equal(next.digest, read(root, sdk).digest);
    const later = read(root, sdk, start());
    assert.deepEqual(later.reads, ["src/a.go"], "a later start");
    assert.equal(later.digest, next.digest);
  });

  // 4.
  ledger.row("a changed file with its former modification time", () => {
    const sdk = author(root, "changed");
    touchFolder(sdk);
    settle(root);
    const first = read(root, sdk, start());
    remember(start(), sdk, first);
    rewrite(path.join(sdk, "src", "a.go"), "package z\n");
    settle(root);

    assert.equal(recall(start(), sdk), undefined);
    const next = read(root, sdk, start());
    assert.ok(next.reads.includes("src/a.go"));
    assert.notEqual(next.digest, first.digest);
    assert.deepEqual(checked(sdk, next.witness), ["src/a.go"]);
  });

  // 5. The earlier bytes stand for a file written again in the tick it shows.
  ledger.row("a file written again behind its reading", () => {
    const sdk = author(root, "rewritten");
    fs.writeFileSync(path.join(sdk, "VERSION"), "go1.28");
    settle(root);
    const load = start();
    const first = read(root, sdk, load, (file) => {
      if (path.basename(file) !== "VERSION") return fs.readFileSync(file);
      nextFilesystemTick(root);
      touchFolder(sdk);
      return Buffer.from("go1.27");
    });
    settle(root);
    assert.equal(PluginBuildEnvironmentWitness.holds(first.witness), false);
    for (const [name, next] of [
      ["the same load", load],
      ["a later start", start()],
    ] as const) {
      const again = read(root, sdk, next);
      assert.deepEqual(again.reads, ["VERSION"], name);
      assert.notEqual(again.digest, first.digest, name);
      assert.equal(again.digest, read(root, sdk).digest, name);
    }
  });

  // 6.
  await ledger.rowAsync("two modules of one bundler session", async () => {
    const sdk = author(root, "session");
    touchFolder(sdk);
    settle(root);
    const { digest, witness } = read(root, sdk, start());
    const worker = new AnsweringWorker({ environment: digest, witness });
    const scope = { cwd: () => root, env: { GOROOT: sdk } };
    const plugin = path.join(root, "plugin");
    try {
      assert.equal(
        await PluginBuildEnvironmentReadings.prepare(
          plugin,
          false,
          undefined,
          scope,
          () => worker as unknown as Worker,
          () => new Map(),
        ),
        digest,
      );
      for (const module of ["first", "second"]) {
        const { cachedAll } = PluginBuildEnvironmentReadings;
        assert.equal(cachedAll([plugin], scope).get(plugin), digest, module);
        assert.deepEqual(checked(sdk, witness), [], module);
      }
    } finally {
      worker.emit("exit", 0);
    }
  });
  ledger.throwIfFailed("an SDK on a device without a probe was misjudged");
}

/** Every file of the authored SDK that enters its digest. */
const FILES = ["VERSION", "src/a.go", "src/pkg/b.go"];

/** Write an SDK, and let the clock of its device move on. */
function author(root: string, name: string): string {
  const sdk = path.join(root, name);
  fs.mkdirSync(path.join(sdk, "src", "pkg"), { recursive: true });
  for (const file of FILES)
    fs.writeFileSync(path.join(sdk, ...file.split("/")), "package a\n");
  nextFilesystemTick(root);
  return sdk;
}

/** Change a folder of the SDK and none of its files. */
function touchFolder(sdk: string): void {
  const entry = path.join(sdk, "src", "entry");
  fs.writeFileSync(entry, "");
  fs.unlinkSync(entry);
}

/** Give a file other bytes under its former modification time. */
function rewrite(file: string, content: string): void {
  const { atime, mtime } = fs.statSync(file);
  fs.writeFileSync(file, content);
  fs.utimesSync(file, atime, mtime);
}

/** Let the clock of the device and the one of the system pass every write. */
function settle(root: string): void {
  passClock(Number(nextFilesystemTick(root) / 1_000_000n));
}

/**
 * One reading, with the names of the files whose content it took. Without a
 * store it takes all of them.
 */
function read(
  root: string,
  sdk: string,
  store?: PluginContentIdentities.Store,
  content: (file: string) => Buffer = (file) => fs.readFileSync(file),
) {
  const reads: string[] = [];
  const witness: PluginBuildEnvironmentWitness.Record = new Map();
  const hash = crypto.createHash("sha256");
  hashPluginBuildEnvironment(
    hash,
    undefined,
    root,
    { GOROOT: sdk },
    {
      readFile: (file) => {
        reads.push(nameIn(sdk, file));
        return content(file);
      },
    },
    witness,
    store,
  );
  return { digest: hash.digest("hex"), reads: reads.sort(), witness };
}

/** Store an answer as a load does. */
function remember(
  store: PluginContentIdentities.Store,
  sdk: string,
  reading: ReturnType<typeof read>,
): void {
  WitnessedLoadAnswers.write(
    store,
    "sdk-reading",
    sdk,
    reading.digest,
    reading.witness,
  );
}

/** Take the stored answer as a later load does. */
function recall(store: PluginContentIdentities.Store, sdk: string) {
  return WitnessedLoadAnswers.read(
    store,
    "sdk-reading",
    sdk,
    (value): value is string => typeof value === "string",
  );
}

/** The files whose content each check of a witness reads. */
function checked(
  sdk: string,
  witness: PluginBuildEnvironmentWitness.Record,
): string[] {
  const prefix = "\0executable-content:";
  return [...witness.keys()]
    .filter((key) => key.startsWith(prefix))
    .map((key) => nameIn(sdk, key.slice(prefix.length)))
    .sort();
}

function nameIn(sdk: string, file: string): string {
  return path.relative(sdk, file).split(path.sep).join("/");
}

/** A worker that answers each question with one reading. */
class AnsweringWorker extends EventEmitter {
  public constructor(
    private readonly reading: PluginBuildEnvironmentReadings.Reading,
  ) {
    super();
  }

  public postMessage(): void {
    setImmediate(() => this.emit("message", this.reading));
  }

  public ref(): void {}

  public unref(): void {}

  public terminate(): Promise<number> {
    return Promise.resolve(0);
  }
}
