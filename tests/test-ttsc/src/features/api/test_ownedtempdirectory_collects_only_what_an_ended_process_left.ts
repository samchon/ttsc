import { OwnedTempDirectory } from "../../../../../packages/ttsc/src/internal/OwnedTempDirectory";
import { RenewedClaim } from "../../../../../packages/ttsc/src/internal/RenewedClaim";
import { createProjectTempDirectory } from "../../../../../packages/ttsc/src/internal/createProjectTempDirectory";
import { TestProject } from "../../../../utils/src/TestProject";
import { abandonTempDirectory } from "../../../../utils/src/abandonTempDirectory";
import { assert, fs, path } from "../../internal/script-unit";

/**
 * Verifies the temporary directory of a killed process is removed by a later
 * one, and nothing else in the same parent is.
 *
 * Every owner removed its directory in a `finally` block, which a killed
 * process never runs, and the name told nobody whose it was, so the system
 * temporary directory filled up (samchon/ttsc#2246).
 *
 * 1. Allocate directories and read this process's id from their names.
 * 2. Rename the owner to a pid no process has, beside a live owner, one the system
 *    does not answer for, one whose pid a later process has, one of another
 *    process table, a recent one, one without an owner, one with a foreign
 *    prefix and a link, all old but one. Date two of another process table 29
 *    and 31 days back, and the live one 31. A first pass keeps the older one,
 *    and three days pass for it.
 * 3. Collect as another account: nothing goes. Collect with a limit of one, then
 *    without: one abandoned directory goes at a time, and only the abandoned
 *    ones and the older one of the other table go. Renew the own directories:
 *    no other one changes.
 * 4. Allocate again: a process that already collected does not search again.
 *    Allocate in another parent: that one is collected too.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the production allocator and collector on real directories and compares the listing that remains.
 * @evidence contracts/testing.md#independent-expectations The abandoned names are derived from an allocated one by replacing its pid with one above every system's limit; the expected listing is written out.
 * @evidence contracts/testing.md#distinguishing-cases A dead, live, remote, recent, unnamed, foreign and linked entry differ in one fact each, and the limit, the repeated allocation and a second parent have their own steps.
 * @evidence contracts/testing.md#execution-ownership The unit runner discovers this export; every directory lies in its own fixture root and the case starts no process.
 */
export function test_ownedtempdirectory_collects_only_what_an_ended_process_left(): void {
  const parent = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-owned-temp-"),
  );
  const allocated = createProjectTempDirectory("ttsc-spawn-", parent);
  fs.rmdirSync(allocated);
  assert.match(
    path.basename(allocated),
    new RegExp(
      `^ttsc-spawn-p${process.pid}-[0-9a-f]{8}-(?:\\d+-)?[0-9A-Za-z]{6}$`,
    ),
  );

  const live = path.basename(OwnedTempDirectory.create("ttsc-spawn-", parent));
  const dead = live.replace(`-p${process.pid}-`, "-p2147483646-");
  /** The name of another process of this table. */
  const named = (prefix: string, pid: number, start = ""): string =>
    `${prefix}p${pid}-${/-([0-9a-f]{8})-/.exec(live)![1]}-${start}AbCdEf`;
  // This process began at another moment, which only Linux tells.
  const reused = named("ttsc-reused-", process.pid, "1-");
  const kept = {
    live,
    // The first process belongs to the system, which does not answer for it.
    unasked: named("ttsc-system-", process.platform === "win32" ? 4 : 1),
    ...(process.platform === "linux" ? {} : { reused }),
    remote: dead.replace(/(?<=-p\d+-)./, (digit) =>
      digit === "0" ? "1" : "0",
    ),
    recent: dead.replace("ttsc-spawn-", "ttsc-recent-"),
    unnamed: "ttsc-spawn-AbCdEf",
    foreign: dead.replace("ttsc-spawn-", "other-"),
    link: dead.replace("ttsc-spawn-", "ttsc-link-"),
  };
  const old = new Date(Date.now() - 60 * 60 * 1000);
  const place = (name: string): string => {
    const directory = path.join(parent, name);
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, "stdout"), name);
    fs.utimesSync(directory, old, old);
    return directory;
  };
  const target = place("target");
  for (const name of [
    kept.live,
    kept.unasked,
    reused,
    kept.remote,
    kept.unnamed,
    kept.foreign,
  ])
    place(name);
  fs.utimesSync(place(kept.recent), new Date(), new Date());
  const link = path.join(parent, kept.link);
  fs.symlinkSync(target, link, "junction");
  fs.lutimesSync(link, old, old);
  const abandoned = [
    dead,
    dead.replace("ttsc-spawn-", ".ttsx-config-"),
    dead.replace("ttsc-spawn-", "ttsc-plugin-0a1b-"),
    dead.replace("ttsc-spawn-", "ttsx-orphan-"),
    // A Go host ends the name with a number of one to ten digits.
    dead.replace(/[^-]+$/, "4294967295"),
    dead.replace(/[^-]+$/, "7"),
    ...(process.platform === "linux" ? [reused] : []),
  ];
  for (const name of abandoned) place(name);
  // An earlier version left this in the scratch of a killed build, and kept
  // every such scratch for good (samchon/ttsc#2915).
  const scratch = path.join(parent, abandoned[2]!);
  fs.mkdirSync(path.join(scratch, ".ttsc-native-retirements"));
  fs.writeFileSync(
    path.join(scratch, ".ttsc-native-retirements", "guard.json"),
    "{}",
  );
  fs.utimesSync(scratch, old, old);
  // Nobody can ask an owner of another process table, which renews its
  // directory once a day. An owner of this table lives however old it looks.
  const month = 30 * 24 * 60 * 60 * 1000;
  const day = month / 30;
  const date = (name: string, age: number): string => {
    const time = new Date(Date.now() - age);
    fs.utimesSync(path.join(parent, name), time, time);
    return name;
  };
  const silent = kept.remote.replace("ttsc-spawn-", "ttsc-silent-");
  place(silent);
  abandoned.push(date(silent, month + day));
  // The first pass only suspects it, as its owner may have slept. Three days
  // later, by moving the date that pass left, it goes. The time limit may end a
  // pass before it gets there.
  for (const _ of abandoned) OwnedTempDirectory.collect(parent);
  assert.ok(fs.existsSync(path.join(parent, silent)), "it is only suspected");
  const suspected = fs.statSync(path.join(parent, silent)).mtimeMs;
  date(silent, Date.now() - suspected + 3 * day);
  for (const name of abandoned) if (name !== silent) place(name);
  date(kept.remote, month - day);
  date(kept.live, month + day);

  const expected = [...Object.values(kept), "target"].sort();
  const listing = (): string[] => fs.readdirSync(parent).sort();
  // To another account none of these directories belongs.
  const account = fs.statSync(parent).uid + 1;
  OwnedTempDirectory.collect(parent, undefined, account);
  assert.equal(listing().length, expected.length + abandoned.length);
  OwnedTempDirectory.collect(path.join(parent, "absent"));
  OwnedTempDirectory.collect(parent, 1);
  assert.equal(listing().length, expected.length + abandoned.length - 1);
  // The time limit may end a pass early; each pass removes at least one.
  for (const _ of abandoned) OwnedTempDirectory.collect(parent);
  assert.deepEqual(listing(), expected);
  assert.equal(fs.readFileSync(path.join(target, "stdout"), "utf8"), "target");

  // The owner's renewal, which its timer repeats, reaches its own directories.
  const renewed: string[] = [];
  RenewedClaim.renew(Date.now() + 2 * day, (directory) => {
    renewed.push(directory);
  });
  assert.ok(renewed.includes(path.join(parent, kept.live)));
  assert.ok(!renewed.includes(path.join(parent, kept.remote)));

  place(dead);
  fs.rmdirSync(OwnedTempDirectory.create("ttsc-spawn-", parent));
  assert.deepEqual(listing(), [...expected, dead].sort());

  const other = path.join(parent, "other");
  fs.mkdirSync(other);
  abandonTempDirectory("ttsc-spawn-", other);
  fs.rmdirSync(OwnedTempDirectory.create("ttsc-spawn-", other));
  assert.deepEqual(fs.readdirSync(other), []);
}
