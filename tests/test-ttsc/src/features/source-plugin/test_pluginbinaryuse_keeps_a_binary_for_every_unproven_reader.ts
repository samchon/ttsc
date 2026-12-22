import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { ProcessIdentity } from "../../../../../packages/ttsc/src/internal/ProcessIdentity";
import { PluginBinaryUse } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBinaryUse";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a binary stays for every reader that is not proven to have ended,
 * and that a process never adopts another one's reservation.
 *
 * 1. Ask with no readers, with each kind of reader record, and with a reader
 *    directory that is a file or a link. Only the ended reader's record goes.
 * 2. Put another process's record into this process's own reservation: the next
 *    registration refuses it.
 *
 * @evidence contracts/testing.md#behavioral-verification The shipped questions run over real reader directories; the answers and the remaining records are compared.
 * @evidence contracts/testing.md#independent-expectations This process is the living reader and a pid the case finds absent is the ended one.
 * @evidence contracts/testing.md#distinguishing-cases The ended reader is asked for alone and beside a living one, so a kept binary does not keep its record. Readers of other process tables and readers without a record belong to test_pruneplugincacheroot_preserves_owned_entries.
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

  const stray = path.join(root, "stray");
  fs.mkdirSync(path.join(stray, ".binary-users"), { recursive: true });
  fs.writeFileSync(path.join(stray, ".binary-users", "a"), "");
  assert.equal(PluginBinaryUse.hasLiveOwners(stray), true);

  const file = path.join(root, "file");
  fs.mkdirSync(file);
  fs.writeFileSync(path.join(file, ".binary-users"), "");
  assert.equal(PluginBinaryUse.hasLiveOwners(file), true);

  const elsewhere = path.join(root, "elsewhere");
  fs.mkdirSync(elsewhere);
  const linked = path.join(root, "linked");
  fs.mkdirSync(linked);
  fs.symlinkSync(elsewhere, path.join(linked, ".binary-users"), "junction");
  assert.equal(PluginBinaryUse.hasLiveOwners(linked), true);

  // 2. Another process's record in this process's place.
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
}

/** A pid no system gives to a process. */
const ABSENT_PID = 2_147_483_646;
