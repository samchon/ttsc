import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { PluginBinaryUse } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBinaryUse";
import { ProcessIdentity } from "../../../../../packages/ttsc/src/system/process/ProcessIdentity";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a binary stays for every reader that is not proven to have ended,
 * and that a process never adopts another one's reservation.
 *
 * 1. Ask with no readers, with each kind of reader record, and with a reader
 *    directory that is a file or a link. Only the ended reader's record goes,
 *    and one a machine crash emptied. No reader registers through the link.
 * 2. Register readers that differ in one part of their identity: each gets its own
 *    record, and the one of an ended reader goes.
 * 3. Put another process's record into this process's own reservation: the next
 *    registration refuses it.
 * 4. Ask whether a remote reader's record is outlived when the record is missing
 *    and when it was just written: both protect the binary.
 * 5. Fail while a reader writes its record: no unfinished record stays.
 * 6. Close the reader directory: readers nobody can list protect the binary.
 *
 * @evidence contracts/testing.md#behavioral-verification The shipped questions run over real reader directories; the answers and the remaining records are compared.
 * @evidence contracts/testing.md#independent-expectations This process is the living reader and a pid the case finds absent is the ended one.
 * @evidence contracts/testing.md#distinguishing-cases The ended reader is asked for alone and beside a living one, so a kept binary does not keep its record. Readers of other process tables and readers without a record belong to test_pruneplugincacheroot_keeps_what_an_unproven_owner_may_use.
 * @evidence contracts/testing.md#execution-ownership The case passes its own reservations in, writes only below its directory and starts nothing.
 */
export function test_pluginbinaryuse_keeps_a_binary_for_every_unproven_reader(): void {
  assert.throws(() => process.kill(ABSENT_PID, 0), { code: "ESRCH" });
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-readers-"));
  const living = ProcessIdentity.of();
  const ended = JSON.stringify({ ...living, pid: ABSENT_PID });
  /** Ask about an entry with the given reader records. */
  const ask = (name: string, readers: Record<string, string>) => {
    const entry = path.join(root, name);
    const users = path.join(entry, ".binary-users");
    fs.mkdirSync(users, { recursive: true });
    for (const [token, record] of Object.entries(readers)) {
      fs.mkdirSync(path.join(users, token));
      fs.writeFileSync(path.join(users, token, "owner.json"), record);
    }
    return {
      kept: PluginBinaryUse.hasLiveOwners(entry),
      records: fs.readdirSync(users).sort(),
    };
  };

  // 1. The reader records.
  assert.equal(PluginBinaryUse.hasLiveOwners(path.join(root, "none")), false);
  assert.deepEqual(ask("empty", {}), { kept: false, records: [] });
  assert.deepEqual(ask("living", { a: JSON.stringify(living) }), {
    kept: true,
    records: ["a"],
  });
  assert.deepEqual(ask("ended", { a: ended }), { kept: false, records: [] });
  assert.deepEqual(ask("both", { a: JSON.stringify(living), b: ended }), {
    kept: true,
    records: ["a"],
  });
  assert.deepEqual(ask("malformed", { a: "{" }), {
    kept: true,
    records: ["a"],
  });
  assert.deepEqual(ask("emptied", { a: "" }), { kept: false, records: [] });

  // A record that is a link to one of an ended reader.
  const elsewhere = path.join(root, "elsewhere");
  fs.mkdirSync(elsewhere);
  fs.writeFileSync(path.join(elsewhere, "owner.json"), ended);
  const aliased = path.join(root, "aliased", ".binary-users");
  fs.mkdirSync(aliased, { recursive: true });
  fs.symlinkSync(elsewhere, path.join(aliased, "a"), "junction");
  assert.equal(PluginBinaryUse.hasLiveOwners(path.dirname(aliased)), true);
  assert.deepEqual(fs.readdirSync(aliased), ["a"]);

  const stray = path.join(root, "stray");
  fs.mkdirSync(path.join(stray, ".binary-users"), { recursive: true });
  fs.writeFileSync(path.join(stray, ".binary-users", "a"), "");
  assert.equal(PluginBinaryUse.hasLiveOwners(stray), true);

  const file = path.join(root, "file");
  fs.mkdirSync(file);
  fs.writeFileSync(path.join(file, ".binary-users"), "");
  assert.equal(PluginBinaryUse.hasLiveOwners(file), true);

  const nobody = path.join(root, "nobody");
  fs.mkdirSync(nobody);
  const linked = path.join(root, "linked");
  fs.mkdirSync(linked);
  fs.symlinkSync(nobody, path.join(linked, ".binary-users"), "junction");
  assert.equal(PluginBinaryUse.hasLiveOwners(linked), true);
  assert.throws(
    () => PluginBinaryUse.retain(linked, new Map()),
    /invalid plugin binary reader directory/,
  );
  assert.deepEqual(fs.readdirSync(nobody), [], "no record leaves the cache");

  // 2. One record for each process, and none left of an ended one.
  const shared = path.join(root, "shared");
  ask("shared", { a: JSON.stringify(living) });
  fs.writeFileSync(
    path.join(shared, ".binary-users", "a", "owner.json"),
    ended,
  );
  const remote = { ...living, scope: "elsewhere" };
  for (const reader of [
    living,
    remote,
    { ...remote, start: "another start" },
    { ...remote, pid: living.pid + 1 },
    { ...remote, hostname: "another-host" },
  ])
    PluginBinaryUse.retain(shared, new Map(), Date.now(), reader);
  const tokens = fs.readdirSync(path.join(shared, ".binary-users"));
  assert.equal(tokens.length, 5);
  assert.equal(tokens.includes("a"), false, "the ended reader's record stayed");

  // 3. Another process's record in this process's place.
  const entry = path.join(root, "taken");
  fs.mkdirSync(entry);
  PluginBinaryUse.retain(entry, new Map());
  const users = path.join(entry, ".binary-users");
  const [token] = fs.readdirSync(users);
  fs.writeFileSync(
    path.join(users, token!, "owner.json"),
    JSON.stringify({ ...living, scope: "elsewhere" }),
  );
  assert.throws(
    () => PluginBinaryUse.retain(entry, new Map()),
    /invalid plugin binary reader ownership/,
  );

  // 4. Only an old record gives a remote reader up.
  const foreignReader = { ...living, scope: "elsewhere" };
  for (const record of [
    path.join(root, "absent"),
    path.join(users, token!, "owner.json"),
  ])
    assert.equal(ProcessIdentity.expired(foreignReader, record), false);

  // 5. A record that cannot be written.
  const unwritten = path.join(root, "unwritten");
  fs.mkdirSync(unwritten);
  const refused = new Error("no space");
  const held: NonNullable<Parameters<typeof PluginBinaryUse.retain>[1]> =
    new Map();
  const unwritable = {
    ...living,
    toJSON: () => {
      throw refused;
    },
  };
  assert.throws(
    () => PluginBinaryUse.retain(unwritten, held, Date.now(), unwritable),
    refused,
  );
  assert.equal(held.size, 0);
  assert.deepEqual(fs.readdirSync(path.join(unwritten, ".binary-users")), []);

  // 6. Root reads every directory, and Windows has no such permission.
  if (process.platform !== "win32" && process.getuid?.() !== 0) {
    const closed = path.join(root, "closed", ".binary-users");
    fs.mkdirSync(path.join(closed, "a"), { recursive: true });
    fs.writeFileSync(path.join(closed, "a", "owner.json"), ended);
    fs.chmodSync(closed, 0o300);
    try {
      assert.equal(PluginBinaryUse.hasLiveOwners(path.dirname(closed)), true);
    } finally {
      fs.chmodSync(closed, 0o700);
    }
    assert.deepEqual(fs.readdirSync(closed), ["a"]);
  }
}

/** A pid no system gives to a process. */
const ABSENT_PID = 2_147_483_646;
