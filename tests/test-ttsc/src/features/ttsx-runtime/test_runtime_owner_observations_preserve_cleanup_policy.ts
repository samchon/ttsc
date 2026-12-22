import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { RenewedClaim } from "../../../../../packages/ttsc/src/internal/RenewedClaim";
import { ProcessOwnedDirectory } from "../../../../../packages/ttsc/src/launcher/internal/runtime/ProcessOwnedDirectory";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies owner observations preserve the actual scan and its cleanup policy,
 * also for a process that joins a run without the runtime directory lock.
 *
 * Diagnostics must identify the record responsible for conservative retention
 * without probing again or turning a failing diagnostic into deletion
 * authority. A joining process relies on the scan too: a cleanup that already
 * listed the owners must still find the record it publishes
 * (samchon/ttsc#2207).
 *
 * 1. Inspect separate local, remote and malformed owner records, then repeat with
 *    a throwing observer and preserve both policy and record bytes.
 * 2. Age remote records, and require only a month-old one that promised renewal to
 *    be abandoned (samchon/ttsc#2245), three days after the first scan that saw
 *    it (samchon/ttsc#2561), as well as a month-old empty one
 *    (samchon/ttsc#2297). Age directories without any record: only a month-old
 *    real one is abandoned and swept.
 * 3. Publish a live owner while the scan probes an exited one, and require the
 *    scan to find it.
 * 4. Join a run beside a running process, and require it live once that process
 *    ended; then beside an ended, a remote and an unrecorded owner, and in a
 *    directory that is absent or removed meanwhile. A refused join writes
 *    nothing.
 * 5. Renew the own record, plainly and guardedly written, until it is
 *    relinquished, and never that of another process.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls actual ProcessOwnedDirectory.ownership and join with real records and native process probes, asserting classification, diagnostic provenance, unchanged bytes, the join answers and what a later cleanup scan sees.
 * @evidence contracts/testing.md#independent-expectations The current process is alive, another hostname cannot establish local absence, and malformed JSON establishes no owner; signal zero separately reports the chosen pid absent, and the process that started this one is running.
 * @evidence contracts/testing.md#distinguishing-cases A valid local owner contrasts with a remote same-pid owner and malformed evidence; enabled, disabled and throwing observers must preserve the same classifications. Remote records on both sides of a month contrast with an older one that promised nothing. An abandoned run contrasts with the same run joined during the scan, and one running owner with ended, remote, unrecorded and own ones.
 * @evidence contracts/testing.md#execution-ownership One discoverable unit entry uses its tracked physical scratch and direct maintained source operations, starts no process and replaces no global.
 */
export function test_runtime_owner_observations_preserve_cleanup_policy(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("owner-observation-"),
  );
  const record = `owner-${process.pid}.json`;
  const local = { hostname: os.hostname(), pid: process.pid };
  const remote = { hostname: `${os.hostname()}-elsewhere`, pid: process.pid };
  const failures: Error[] = [];
  const check = (name: string, verify: () => void): void => {
    try {
      verify();
    } catch (cause) {
      failures.push(new Error(name, { cause }));
    }
  };
  for (const scenario of [
    {
      name: "local",
      bytes: JSON.stringify(local),
      state: "live",
      observation: { record, owner: local, result: "present" },
    },
    {
      name: "remote",
      bytes: JSON.stringify(remote),
      state: "live",
      observation: { record, owner: remote, result: "remote" },
    },
    {
      name: "malformed",
      bytes: "{",
      state: "unknown",
      observation: { record, result: "invalid-record" },
    },
  ] as const)
    check(scenario.name, () => {
      const directory = path.join(root, scenario.name);
      fs.mkdirSync(directory);
      const file = path.join(directory, record);
      fs.writeFileSync(file, scenario.bytes, "utf8");
      const observed: ProcessOwnedDirectory.Observation[] = [];
      assert.equal(ProcessOwnedDirectory.ownership(directory), scenario.state);
      assert.equal(
        ProcessOwnedDirectory.ownership(directory, false, (value) =>
          observed.push(value),
        ),
        scenario.state,
      );
      assert.deepEqual(observed, [scenario.observation]);
      let calls = 0;
      assert.equal(
        ProcessOwnedDirectory.ownership(directory, false, () => {
          calls++;
          throw new Error("diagnostic sink rejected observation");
        }),
        scenario.state,
      );
      assert.equal(calls, 1);
      assert.equal(fs.readFileSync(file, "utf8"), scenario.bytes);
    });

  // A remote owner cannot be asked. Only one that promised to renew its record
  // and did not for a month, nor after a scan suspected it, has ended.
  for (const [name, renewed, days, state] of [
    ["renewed lately", true, 29, "live"],
    ["renewed long ago", true, 31, "abandoned"],
    ["earlier version", undefined, 365, "live"],
  ] as const)
    check(`remote owner, ${name}`, () => {
      const directory = path.join(root, `remote ${name}`);
      fs.mkdirSync(directory);
      const file = path.join(directory, record);
      fs.writeFileSync(file, JSON.stringify({ ...remote, renewed }), "utf8");
      const day = 24 * 60 * 60 * 1000;
      const time = new Date(Date.now() - days * day);
      fs.utimesSync(file, time, time);
      // The owner may only have slept: the first scan never gives it up.
      assert.equal(ProcessOwnedDirectory.ownership(directory), "live");
      // Three days later, by moving the date the scan left.
      const left = new Date(fs.statSync(file).mtimeMs - 3 * day);
      if (days !== 29) fs.utimesSync(file, left, left);
      assert.equal(ProcessOwnedDirectory.ownership(directory), state);
    });

  // A process may be writing an empty record; an old one is from a crash.
  for (const [days, state] of [
    [29, "unknown"],
    [31, "abandoned"],
  ] as const)
    check(`empty record of ${days} days`, () => {
      const directory = path.join(root, `empty ${days}`);
      fs.mkdirSync(directory);
      const file = path.join(directory, record);
      fs.writeFileSync(file, "", "utf8");
      const time = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
      fs.utimesSync(file, time, time);
      assert.equal(ProcessOwnedDirectory.ownership(directory), state);
    });

  // A process may be about to record itself; an old directory lost its owner
  // before that, or its owner released it and could not remove it.
  check("directories without a record", () => {
    const parent = path.join(root, "unrecorded");
    const place = (name: string, days: number): string => {
      const directory = path.join(parent, name);
      fs.mkdirSync(directory, { recursive: true });
      fs.writeFileSync(path.join(directory, "emitted.js"), "");
      const time = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
      fs.utimesSync(directory, time, time);
      return directory;
    };
    const old = place("old", 31);
    const recent = place("recent", 29);
    const link = path.join(parent, "link");
    fs.symlinkSync(recent, link, "junction");
    const time = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);
    fs.lutimesSync(link, time, time);
    assert.deepEqual(
      [old, recent, link].map((directory) =>
        ProcessOwnedDirectory.ownership(directory),
      ),
      ["abandoned", "unowned", "unowned"],
    );
    ProcessOwnedDirectory.sweep(parent);
    assert.deepEqual(fs.readdirSync(parent).sort(), ["link", "recent"]);
    // Admission ends the wait at once.
    const claimed = place("claimed", 31);
    ProcessOwnedDirectory.admit(claimed, process.pid);
    assert.equal(ProcessOwnedDirectory.ownership(claimed), "live");
    ProcessOwnedDirectory.relinquish(claimed);
  });

  const recordOwner = (
    directory: string,
    pid: number,
    hostname = os.hostname(),
  ): void =>
    fs.writeFileSync(
      path.join(directory, `owner-${pid}.json`),
      JSON.stringify({ hostname, pid }),
      "utf8",
    );
  const absent = 2_147_483_646;
  assert.throws(() => process.kill(absent, 0), { code: "ESRCH" });
  check("owner published during the scan", () => {
    const directory = path.join(root, "joined-during-scan");
    fs.mkdirSync(directory);
    recordOwner(directory, absent);
    assert.equal(ProcessOwnedDirectory.ownership(directory), "abandoned");
    assert.equal(
      ProcessOwnedDirectory.ownership(directory, false, () =>
        ProcessOwnedDirectory.admit(directory, process.pid),
      ),
      "live",
    );
  });

  const joinable = (name: string): string => {
    const directory = path.join(root, name);
    fs.mkdirSync(directory);
    return directory;
  };
  check("join beside a running owner", () => {
    // The process that started this one runs at least as long.
    const directory = joinable("beside-running");
    recordOwner(directory, process.ppid);
    assert.equal(ProcessOwnedDirectory.join(directory, [process.ppid]), true);
    assert.equal(fs.existsSync(path.join(directory, record)), true);
    // The relied-on owner ends: the joined run is still this process's.
    fs.rmSync(path.join(directory, `owner-${process.ppid}.json`));
    recordOwner(directory, absent);
    assert.equal(ProcessOwnedDirectory.ownership(directory), "live");
  });
  // A refused join writes nothing: a cleanup may be removing the directory.
  for (const [name, pid, hostname] of [
    ["ended", absent, os.hostname()],
    ["remote", process.ppid, `${os.hostname()}-elsewhere`],
  ] as const)
    check(`join beside an owner that is ${name}`, () => {
      const directory = joinable(`beside-${name}`);
      recordOwner(directory, pid, hostname);
      assert.equal(ProcessOwnedDirectory.join(directory, [pid]), false);
      assert.deepEqual(fs.readdirSync(directory), [`owner-${pid}.json`]);
    });
  // The owner ends after the first question, while this process publishes its
  // record: a cleanup may have decided on the directory already.
  check("join beside an owner that ends meanwhile", () => {
    const directory = joinable("beside-ending");
    recordOwner(directory, process.ppid);
    assert.equal(
      ProcessOwnedDirectory.join(directory, [process.ppid], () => {
        fs.rmSync(path.join(directory, `owner-${process.ppid}.json`), {
          force: true,
        });
        return true;
      }),
      false,
    );
  });
  // The own record proves no other owner, and neither does a missing one.
  check("join beside nobody", () => {
    const directory = joinable("beside-nobody");
    ProcessOwnedDirectory.admit(directory, process.pid);
    assert.equal(
      ProcessOwnedDirectory.join(directory, [process.pid, process.ppid]),
      false,
    );
  });
  check("join a run that is removed meanwhile", () => {
    const directory = joinable("removed-meanwhile");
    recordOwner(directory, process.ppid);
    assert.equal(
      ProcessOwnedDirectory.join(directory, [process.ppid], () => {
        fs.rmSync(directory, { recursive: true });
        return true;
      }),
      false,
    );
  });
  check("only the own record is renewed, until it is relinquished", () => {
    const directory = joinable("renewed");
    let now = Date.now();
    const renewed = (): string[] => {
      const files: string[] = [];
      now += 2 * 24 * 60 * 60 * 1000;
      RenewedClaim.renew(now, (file) => files.push(file));
      return files.filter((file) => path.dirname(file) === directory);
    };
    for (const canChange of [undefined, () => true]) {
      ProcessOwnedDirectory.admit(directory, process.ppid, canChange);
      assert.deepEqual(renewed(), []);
      ProcessOwnedDirectory.admit(directory, process.pid, canChange);
      assert.deepEqual(renewed(), [path.join(directory, record)]);
      ProcessOwnedDirectory.relinquish(directory);
      assert.deepEqual(renewed(), []);
    }
  });
  check("a directory whose parent became a file", () => {
    const parent = path.join(root, "replaced");
    fs.writeFileSync(parent, "");
    assert.equal(
      ProcessOwnedDirectory.ownership(path.join(parent, "run")),
      "unowned",
    );
  });
  // Root reads every directory, and Windows has no such permission.
  if (process.getuid !== undefined && process.getuid() !== 0)
    check("an unreadable directory", () => {
      const directory = joinable("unreadable");
      fs.chmodSync(directory, 0o000);
      try {
        assert.equal(ProcessOwnedDirectory.ownership(directory), "unknown");
      } finally {
        fs.chmodSync(directory, 0o700);
      }
    });
  check("join a removed run", () => {
    const directory = path.join(root, "removed");
    assert.equal(ProcessOwnedDirectory.join(directory, [process.ppid]), false);
    assert.equal(fs.existsSync(directory), false);
  });
  if (failures.length !== 0)
    throw new AggregateError(
      failures,
      "owner observations changed cleanup policy",
    );
}
