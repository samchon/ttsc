import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import type { TtscSharedCompilePublication } from "../../../../../packages/unplugin/src/core/transform/session/TtscSharedCompilePublication";
import { claimSharedCompile } from "../../../../../packages/unplugin/src/core/transform/session/claimSharedCompile";
import { ProcessOwner } from "../../../../../packages/unplugin/src/core/transform/utils/ProcessOwner";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies direct store publication/adoption retains four states per identity,
 * every publication a live process uses, and 32 others store-wide, and reclaims
 * departed writers while preserving live ones.
 *
 * Authored past timestamps distinguish recency from filename order. Adoption
 * supplies the actual refreshed use time. Real live/dead PID observations are
 * owning cleanup inputs, not a compiler or host-protocol connection.
 *
 * 1. Publish four states, adopt the oldest, then publish the fifth and require the
 *    literal four survivors including the adopted state.
 * 2. Name a process the system reports gone, and this live one. Publish 33 other
 *    identities and require all kept while this process uses them; end their
 *    session by naming the gone process in their use markers, publish again,
 *    and require the identity's live state plus the newest 32 others, since a
 *    process keeps only its latest state of an identity live.
 * 3. Require dead lock/write removal and preservation of live lock/old write. A
 *    write, a use and a lock of another process table, and a lock without an
 *    owner, stay until they are a day old.
 * 4. Publish two distinguishable states of one identity; refuse adoption of one
 *    while adopting the other state's exact serialized consumer data; then
 *    adopt both states at once and require this process to keep exactly one use
 *    marker of the identity.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls actual claimSharedCompile publish/adopt against one native temporary store. Exact JSON-name sets distinguish per-identity/global LRU retention and live-session protection; native PID inputs distinguish departed lock/partial writes from a live lock and one-hour-old live partial write. Two distinct publications of one identity additionally prove adopt false returns compile despite an existing publication, while adopt true returns the other state's exact consumer payload without confusing state keys. Concurrent adoptions of both states are observed through the store's use markers, of which this process keeps exactly one for the identity.
 * @evidence contracts/testing.md#independent-expectations Literal four/32 limits are the supported store policy, and a use marker naming a gone process is an ended session. Authored monotonic old timestamps and actual adoption fix independent recency; expected survivor names use authored identities/states, not a product sorting result. Independent ESRCH and current-PID success establish the liveness contrast before cleanup.
 * @evidence contracts/testing.md#distinguishing-cases Fifth-state and thirty-third-publication boundaries retain the oldest freshly adopted state over unused older states, and the same 33 publications are kept while used and trimmed once their session ends. Dead and live writers differ by observed PID liveness; old age alone cannot erase the live partial write. Sequential adoption replaces a marker after it was written, while concurrent adoption can remove a marker another use has yet to write. Every compile claim releases in finally even after publication/assertion failure.
 * @evidence contracts/testing.md#execution-ownership This discoverable direct unit owns the LRU and reclamation rows over literal empty publication data. No process runs; the gone owner is an id above every system's limit. TestProject owns the temporary store; no E2E native transport is replaced or certified.
 */
export async function test_shared_compile_store_bounds_itself(): Promise<void> {
  const store = TestProject.tmpdir("ttsc-unplugin-shared-bounds-");
  const publication: TtscSharedCompilePublication = {
    externalInputHashes: {},
    externalInputRealpaths: {},
    result: {
      type: "success",
      typescript: {},
    } as unknown as TtscSharedCompilePublication["result"],
    scratchDirectory: path.resolve("/scratch"),
  };
  const published = () =>
    fs
      .readdirSync(store)
      .filter((entry) => entry.endsWith(".json"))
      .sort();
  let clock = Date.now() - 1_000_000;
  /** Publish literal data, stamped after every earlier publication. */
  const publish = async (
    identity: string,
    state: string,
    value = publication,
  ) => {
    const claim = await claimSharedCompile(store, identity, state, {
      adopt: false,
    });
    try {
      assert.ok(claim?.kind === "compile", "publication owns a compile claim");
      await claim.publish(value);
    } finally {
      if (claim?.kind === "compile") claim.release();
    }
    const file = path.join(store, `${identity}-${state}.json`);
    assert.equal(
      fs.existsSync(file),
      true,
      "publication was actually persisted",
    );
    clock += 1_000;
    fs.utimesSync(file, new Date(clock), new Date(clock));
  };

  // 1. Four per identity, most recently used first.
  const identity = "a".repeat(32);
  const states = ["1", "2", "3", "4", "5"].map((digit) => digit.repeat(32));
  for (const state of states.slice(0, 4)) await publish(identity, state);
  const adopted = await claimSharedCompile(store, identity, states[0]!, {
    adopt: true,
    environment: {},
  });
  try {
    assert.equal(adopted?.kind, "adopt", "the oldest state is adopted");
  } finally {
    if (adopted?.kind === "compile") adopted.release();
  }
  await publish(identity, states[4]!);
  assert.deepEqual(
    published(),
    [states[0], states[2], states[3], states[4]].map(
      (state) => `${identity}-${state}.json`,
    ),
    "the least recently used state of the identity is gone",
  );

  // A gone process, for ended sessions and departed writers: no system gives
  // out an id this large.
  const dead = 0x7fffffff;
  assert.throws(
    () => process.kill(dead, 0),
    (error: unknown) => (error as NodeJS.ErrnoException).code === "ESRCH",
    "the system reports the process gone",
  );
  assert.doesNotThrow(
    () => process.kill(process.pid, 0),
    "current PID is independently live",
  );
  // 2. Thirty-two in the whole store besides what live processes use.
  const others = Array.from({ length: 33 }, (_, index) =>
    index.toString(16).padStart(32, "0"),
  );
  for (const other of others) await publish(other, "f".repeat(32));
  assert.equal(
    published().length,
    37,
    "publications a live process uses are kept beyond the count",
  );
  // The other publications' session ends: its use markers name a gone process.
  const uses = path.join(store, "uses");
  for (const marker of fs.readdirSync(uses))
    if (!marker.startsWith(`${identity}-`))
      fs.renameSync(
        path.join(uses, marker),
        path.join(uses, marker.replace(/\.[^.]+$/, `.${dead}`)),
      );
  await publish(identity, states[4]!);
  assert.deepEqual(
    published(),
    [
      // The identity's live state, then the newest 32 no live process uses:
      // the adopted state and the 31 newest others. The process left its
      // older states when it marked a newer one.
      ...[states[0], states[4]].map((state) => `${identity}-${state}.json`),
      ...others.slice(2).map((other) => `${other}-${"f".repeat(32)}.json`),
    ].sort(),
    "the least recently used publications no live process uses are gone",
  );

  // 3. What gone workers left behind.
  const abandoned = path.join(
    store,
    `${"b".repeat(32)}-${"c".repeat(32)}.lock`,
  );
  fs.mkdirSync(abandoned);
  fs.writeFileSync(path.join(abandoned, "owner"), `${dead}:gone`);
  const live = path.join(store, `${"d".repeat(32)}-${"e".repeat(32)}.lock`);
  fs.mkdirSync(live);
  fs.writeFileSync(path.join(live, "owner"), `${process.pid}:here`);
  // A partial write names its writer: `<publication>.<owner>.<uuid>.tmp`.
  const partial = (owner: number | string, directory = store) =>
    path.join(
      directory,
      `${"9".repeat(32)}-${"8".repeat(32)}.json.${owner}.${crypto.randomUUID()}.tmp`,
    );
  const deadWrite = partial(dead);
  fs.writeFileSync(deadWrite, "{");
  // A pid of another process table is absent here, whoever it names there
  // (samchon/ttsc#2521). Its writes end by their age.
  const elsewhere = ProcessOwner.format({
    hostname: "elsewhere",
    pid: dead,
    scope: "another table",
  });
  const payloads = path.join(store, "payloads");
  const foreign = [store, payloads].flatMap((directory) =>
    [1, 48].map((hours) => {
      const file = partial(elsewhere, directory);
      fs.writeFileSync(file, "{");
      const written = new Date(Date.now() - hours * 3_600_000);
      fs.utimesSync(file, written, written);
      return file;
    }),
  );
  const foreignUse = path.join(uses, `${identity}-${states[4]}.${elsewhere}`);
  fs.writeFileSync(foreignUse, "");
  // A prune looks at a lock once, so only a day without a heartbeat ends the one
  // of an owner it cannot ask, or of none.
  const left = [`${elsewhere}:there`, undefined].flatMap((owner, row) =>
    [1, 48].map((hours) => {
      const lock = path.join(store, `${String(row).repeat(32)}-${hours}.lock`);
      fs.mkdirSync(lock);
      if (owner !== undefined)
        fs.writeFileSync(path.join(lock, "owner"), owner);
      const beat = new Date(Date.now() - hours * 3_600_000);
      fs.utimesSync(lock, beat, beat);
      return lock;
    }),
  );
  // However long ago it began, a live writer's write is its own to finish.
  const liveWrite = partial(process.pid);
  fs.writeFileSync(liveWrite, "{");
  const long = new Date(Date.now() - 3_600_000);
  fs.utimesSync(liveWrite, long, long);
  await publish(others[0]!, "0".repeat(32));
  assert.equal(fs.existsSync(abandoned), false, "a dead worker's lock");
  assert.equal(
    fs.existsSync(deadWrite),
    false,
    "a dead writer's partial write",
  );
  assert.equal(fs.existsSync(live), true, "a live worker keeps its lock");
  assert.equal(fs.existsSync(liveWrite), true, "and its partial write");
  assert.deepEqual(
    left.map((lock) => fs.existsSync(lock)),
    [true, false, true, false],
    "a lock nobody can be asked about stays for a day",
  );
  // A held lock keeps payloads as they are.
  for (const lock of [live, left[0]!, left[2]!])
    fs.rmSync(lock, { recursive: true });
  await publish(others[0]!, "0".repeat(32));
  assert.deepEqual(
    foreign.map((file) => fs.existsSync(file)),
    [true, false, true, false],
    "a write of another process table stays for a day",
  );
  assert.equal(fs.existsSync(foreignUse), true, "and so does its use");
  fs.rmSync(foreignUse);

  const firstPublication: TtscSharedCompilePublication = {
    ...publication,
    result: {
      ...publication.result,
      type: "success",
      typescript: { "src/main.ts": "export const publicationState = 1;\n" },
    },
  };
  const secondPublication: TtscSharedCompilePublication = {
    ...publication,
    result: {
      ...publication.result,
      type: "success",
      typescript: { "src/main.ts": "export const publicationState = 2;\n" },
    },
  };
  await publish(identity, states[0]!, firstPublication);
  await publish(identity, states[1]!, secondPublication);
  const firstFile = path.join(store, `${identity}-${states[0]}.json`);
  const firstBytes = fs.readFileSync(firstFile);
  const refused = await claimSharedCompile(store, identity, states[0]!, {
    adopt: false,
  });
  try {
    assert.equal(
      refused?.kind,
      "compile",
      "refutation retains compile ownership despite an existing publication",
    );
    assert.deepEqual(
      fs.readFileSync(firstFile),
      firstBytes,
      "a claim alone does not replace the publication",
    );
  } finally {
    if (refused?.kind === "compile") refused.release();
  }
  const otherState = await claimSharedCompile(store, identity, states[1]!, {
    adopt: true,
    environment: {},
  });
  if (otherState?.kind === "compile") otherState.release();
  assert.ok(otherState?.kind === "adopt");
  assert.deepEqual(otherState.publication, secondPublication);
  assert.notEqual(
    otherState.publication,
    secondPublication,
    "adoption reads persisted data, not the publisher's object reference",
  );
  assert.equal(otherState.publication.result.type, "success");
  if (otherState.publication.result.type === "success")
    assert.equal(
      otherState.publication.result.typescript["src/main.ts"],
      "export const publicationState = 2;\n",
    );

  // 4. Concurrent uses of one identity leave one live state.
  const concurrent = await Promise.all(
    [states[0]!, states[1]!].map((state) =>
      claimSharedCompile(store, identity, state, {
        adopt: true,
        environment: {},
      }),
    ),
  );
  for (const claim of concurrent) {
    if (claim?.kind === "compile") claim.release();
    assert.equal(claim?.kind, "adopt", "each state is adopted");
  }
  assert.equal(
    fs
      .readdirSync(uses)
      .filter(
        (marker) =>
          marker.startsWith(`${identity}-`) &&
          marker.split(/[._]/).at(-1) === ProcessOwner.name(),
      ).length,
    1,
    "concurrent uses leave one live state per identity",
  );
}
