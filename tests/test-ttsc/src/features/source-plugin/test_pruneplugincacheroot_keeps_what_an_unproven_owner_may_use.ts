import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { ProcessIdentity } from "../../../../../packages/ttsc/src/internal/ProcessIdentity";
import { acquirePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/acquirePluginBuildLock";
import { prunePluginCacheRoot } from "../../../../../packages/ttsc/src/plugin/internal/source/prunePluginCacheRoot";
import { reclaimPluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/reclaimPluginBuildLock";
import { releasePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/releasePluginBuildLock";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the plugin cache collector removes a month-old binary, or the
 * history of a lock, only once everyone who may still use it has provably
 * ended.
 *
 * 1. Old entries: a lock of the previous protocol keeps its binary while its owner
 *    lives or its generation cannot be read, and not after its owner ended. The
 *    same holds for a lock of the oldest protocol, which goes a month after it
 *    was moved aside. A build whose lock was taken from it keeps the binary until it reports its
 *    end. A lock whose holder ended keeps nothing.
 * 2. A retired generation whose record names another generation, or that is a link,
 *    proves nothing: it stays, and so does the binary.
 * 3. A retired generation of an ended holder goes with its holder file, unless one
 *    of its observers lives, left a malformed record, or cannot be listed in
 *    the generation itself.
 *
 * @evidence contracts/testing.md#behavioral-verification The shipped lock operations write the generations and the shipped collector runs over them; the surviving directories are compared.
 * @evidence contracts/testing.md#independent-expectations This process is the living owner, and a pid the case itself finds absent is the ended one. The expected survivors follow from those two facts.
 * @evidence contracts/testing.md#distinguishing-cases Every kept row has a removed twin that differs in one fact: the owner's pid, the reported end, the record's generation or the observer's state.
 * @evidence contracts/testing.md#execution-ownership The case owns its cache directory, ends every lease it takes and starts no process.
 */
export function test_pruneplugincacheroot_keeps_what_an_unproven_owner_may_use(): void {
  assert.throws(() => process.kill(ABSENT_PID, 0), { code: "ESRCH" });
  const root = path.join(
    TestProject.physicalPath(TestProject.tmpdir("ttsc-prune-owner-")),
    "plugins",
  );
  const now = Date.now();
  const living = ProcessIdentity.of();
  const ended = { ...living, pid: ABSENT_PID };
  const seed = (name: string, days: number): string => {
    const entry = path.join(root, name);
    fs.mkdirSync(entry, { recursive: true });
    fs.writeFileSync(path.join(entry, "plugin"), name);
    fs.writeFileSync(
      path.join(entry, ".last-used"),
      `${now - days * 24 * 60 * 60 * 1000}\n`,
    );
    return entry;
  };
  const acquire = (entry: string) => {
    const lease = acquirePluginBuildLock(`${entry}.lock`);
    assert.ok(lease, `${path.basename(entry)} is free`);
    return lease;
  };
  /** Change the owner record of a generation. */
  const record = (generation: string, change: object): void => {
    const file = path.join(generation, "owner.json");
    fs.writeFileSync(
      file,
      JSON.stringify({
        ...(JSON.parse(fs.readFileSync(file, "utf8")) as object),
        ...change,
      }),
    );
  };
  const prune = (): void => prunePluginCacheRoot(root, { force: true, now });
  const present = (locations: Record<string, string>): string[] =>
    Object.keys(locations).filter((name) => fs.existsSync(locations[name]!));

  // 1. The previous protocol.
  const previous = (name: string, owner: object, generation: string) => {
    const entry = seed(name, 31);
    const current = path.join(`${entry}.lock.v2`, "current");
    fs.mkdirSync(current, { recursive: true });
    fs.writeFileSync(path.join(current, "generation"), `${generation}\n`);
    fs.writeFileSync(
      path.join(current, "owner.json"),
      JSON.stringify({ ...owner, generation }),
    );
    return entry;
  };
  const free = seed("previous-free", 31);
  fs.mkdirSync(`${free}.lock.v2`);

  // The oldest protocol, and a lock of it that was moved aside a month ago.
  const oldest = (name: string, owner: object): string => {
    const entry = seed(name, 31);
    fs.mkdirSync(`${entry}.lock`);
    fs.writeFileSync(
      path.join(`${entry}.lock`, "owner.json"),
      JSON.stringify(owner),
    );
    return entry;
  };
  const aside = path.join(root, `past.lock.retired-${"3".repeat(32)}`);
  fs.mkdirSync(aside);
  const month = new Date(now - 31 * 24 * 60 * 60 * 1000);
  fs.utimesSync(aside, month, month);

  // A build whose lock another process took, such as after a stop.
  const robbed = seed("robbed", 31);
  const lost = acquire(robbed);
  assert.equal(
    reclaimPluginBuildLock(`${robbed}.lock`, {
      protocol: "v3",
      generation: lost.generation,
    }),
    true,
  );
  // A holder that ended without a release.
  const abandoned = seed("abandoned", 31);
  acquire(abandoned);
  record(path.join(`${abandoned}.lock.v3`, "current"), { pid: ABSENT_PID });

  // 2. A record of another generation.
  const retire = (entry: string): string => {
    const lease = acquire(entry);
    assert.equal(releasePluginBuildLock(`${entry}.lock`, lease), true);
    return path.join(`${entry}.lock.v3`, "retired", lease.generation);
  };
  const mismatched = seed("mismatched", 31);
  const foreign = retire(mismatched);
  record(foreign, { generation: "0".repeat(32), pid: ABSENT_PID });
  // A retired generation that is a link to one outside the cache.
  const linked = seed("linked", 31);
  const link = retire(linked);
  record(link, { pid: ABSENT_PID });
  const outside = path.dirname(root);
  fs.renameSync(link, path.join(outside, "generation"));
  fs.symlinkSync(path.join(outside, "generation"), link, "junction");

  // Its lock cannot be asked. Windows calls what lies below a file missing.
  const previousRefusing = seed("previous-refusing", 31);
  fs.writeFileSync(`${previousRefusing}.lock.v2`, "");

  const entries = {
    previousLiving: previous("previous-living", living, "1".repeat(32)),
    previousUnreadable: previous("previous-unreadable", ended, "unreadable"),
    previousEnded: previous("previous-ended", ended, "2".repeat(32)),
    oldestLiving: oldest("oldest-living", living),
    oldestEnded: oldest("oldest-ended", ended),
    aside,
    free,
    robbed,
    abandoned,
    mismatched,
    foreign,
    linked,
    link,
    previousRefusing,
  };

  // 3. The history of an entry that stays.
  const fresh = seed("fresh", 0);
  const tombstone = (observe?: (observers: string) => void): string => {
    const location = retire(fresh);
    record(location, { pid: ABSENT_PID });
    observe?.(path.join(location, "observers"));
    return location;
  };
  const observer = (text: string) => (observers: string) => {
    const claim = path.join(observers, "claim");
    fs.mkdirSync(claim, { recursive: true });
    fs.writeFileSync(path.join(claim, "owner.json"), text);
  };
  const history = {
    unobserved: tombstone(),
    observerLiving: tombstone(observer(JSON.stringify(living))),
    observerEnded: tombstone(observer(JSON.stringify(ended))),
    observerEmptied: tombstone(observer("\0\0")),
    observerMalformed: tombstone(observer("{")),
    observerNoDirectory: tombstone((observers) => {
      fs.mkdirSync(observers);
      fs.writeFileSync(path.join(observers, "claim"), "");
    }),
    observersNoDirectory: tombstone((observers) =>
      fs.writeFileSync(observers, ""),
    ),
    observersLinked: tombstone((observers) => {
      fs.mkdirSync(path.join(outside, "nobody"));
      fs.symlinkSync(path.join(outside, "nobody"), observers, "junction");
    }),
  };
  const holder = path.join(
    `${fresh}.lock.v3`,
    `holder-${path.basename(history.unobserved)}`,
  );
  fs.writeFileSync(holder, "signs\n");

  prune();
  assert.deepEqual(present(entries), [
    "previousLiving",
    "previousUnreadable",
    "oldestLiving",
    "robbed",
    "mismatched",
    "foreign",
    "linked",
    "link",
    ...(process.platform === "win32" ? [] : ["previousRefusing"]),
  ]);
  assert.deepEqual(present(history), [
    "observerLiving",
    "observerMalformed",
    "observerNoDirectory",
    "observersNoDirectory",
    "observersLinked",
  ]);
  assert.equal(fs.existsSync(holder), false, "the holder file goes with it");

  // The build that lost its lock reports its end.
  assert.equal(releasePluginBuildLock(`${robbed}.lock`, lost), false);
  prune();
  assert.equal(fs.existsSync(robbed), false);
}

/** A pid no system gives to a process. */
const ABSENT_PID = 2_147_483_646;
