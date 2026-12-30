import assert from "node:assert/strict";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { packageBuildLabel } from "../../../../../packages/ttsc/src/plugin/internal/source/packageBuildLabel";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that an edited separate file of the installed package runs in place
 * of its packed copy, whoever edited it, and that an unedited package pays for
 * that answer with one `stat` per module.
 *
 * The executables start from one packed copy of every module. A consumer who
 * patched a separate file changed nothing and was not told (samchon/ttsc#2522).
 * An edit of equal length right after the installation stayed unseen longest
 * (samchon/ttsc#2483).
 *
 * 1. Edit, touch and remove one file of a packed package, in the folder where each
 *    package manager puts a patched one: the edited text runs, every other
 *    module still comes from the pack, and the kept contents lie in the cache
 *    of the outermost `node_modules`.
 * 2. Take the label that stored records carry around the edit: it moves exactly
 *    where the edit runs, so no patched ttsc serves the unpatched one's builds
 *    (samchon/ttsc#2625). It returns with the text.
 * 3. Count what the check reads: the files it is asked about, each with one read
 *    into one buffer, and kept only once the process has nothing else to do, or
 *    ends (samchon/ttsc#2898). Then the others, then none, then the changed
 *    one. Let two processes read at once: the record holds what both read. Ask
 *    while the files are fresh, without a change time or a cache, below a
 *    linked cache and with a broken record: nothing is kept or trusted, and
 *    every answer holds.
 * 4. Add files beside an edited one: the label follows the text of each that code
 *    can load, also behind the first buffer of a long one.
 *
 * @evidence contracts/testing.md#distinguishing-cases Each edit stands beside the same package without it, and the equal-length edit keeps the length and time of the packed file.
 * @evidence contracts/testing.md#independent-expectations The edited text decides which copy ran, and the `require` that a module received tells the copy of the other modules.
 * @evidence contracts/testing.md#behavioral-verification The production packer writes each package, and Node loads it through its ordinary loader. Work is counted at the file system the check receives as its parameter.
 * @evidence contracts/testing.md#execution-ownership A unit case of the test-ttsc runner: no process starts, and the runner removes the packages.
 */
export function test_a_patched_package_runs_its_separate_files(): void {
  const parent = TestProject.physicalPath(TestProject.tmpdir("ttsc-patched-"));
  const settled = (): number => Date.now() + 60_000;

  for (const [name, text, expected] of [
    ["untouched", undefined, ["first", "packed", "last"]],
    ["equal-length", "edited", ["first", "edited", "file"]],
    ["longer", "edited by hand", ["first", "edited by hand", "file"]],
    ["removed", null, ["first", "packed", "last"]],
  ] as const)
    for (const [place, record] of [
      // npm with `npm patch` or patch-package, Yarn's `node-modules` linker and
      // Bun's hoisted one patch the package in its ordinary place.
      ["node_modules/ttsc", "node_modules/.cache/ttsc/identities/package.ttsc"],
      // pnpm. The name of the record keeps the end of a long folder name plus a root hash.
      [
        "node_modules/.pnpm/ttsc@1.2.3_patch_hash=ac956a6d8b6aa6765af11502ef68d129f11d9c9ebc78766dce99d20d11cda445_typescript@7.1.2/node_modules/ttsc",
        "node_modules/.cache/ttsc/identities/package.56a6d8b6aa6765af11502ef68d129f11d9c9ebc78766dce99d20d11cda445_typescript@7.1.2_node_modules_ttsc",
      ],
      // Yarn's `pnpm` linker names the folder of the package otherwise.
      [
        "node_modules/.store/ttsc-virtual-5950d84459/package",
        "node_modules/.cache/ttsc/identities/package..store_ttsc-virtual-5950d84459_package",
      ],
      // Bun's isolated linker keeps the folder that the unpatched package had.
      [
        "node_modules/.bun/ttsc@1.2.3+0fcd2c4453254f4b/node_modules/ttsc",
        "node_modules/.cache/ttsc/identities/package..bun_ttsc@1.2.3+0fcd2c4453254f4b_node_modules_ttsc",
      ],
      // A checkout has no `node_modules` around it, so nothing is kept.
      ["checkout/packages/ttsc", undefined],
    ] as const) {
      const root = path.join(parent, name, place);
      const entry = author(root);
      const file = path.join(root, "lib", "inner.js");
      const before = packageBuildLabel(root);
      assert.equal(before, "1.2.3", root);
      const { mtime } = fs.statSync(file);
      if (text === null) fs.rmSync(file);
      else if (text !== undefined) {
        fs.writeFileSync(file, inner(text));
        fs.utimesSync(file, mtime, mtime);
      }
      // One process asks once, so the next one is another module instance.
      const contents = path.join(root, "lib", "contents.js");
      const relabel = (): string => {
        delete load.cache[contents];
        return packageBuildLabel(root);
      };
      const after = relabel();
      assert.deepEqual(load(entry), { values: expected }, root);
      if (typeof text !== "string") assert.equal(after, before, root);
      else {
        assert.match(after, /^1\.2\.3\+patched\.[0-9a-f]{64}$/, root);
        fs.writeFileSync(file, inner(`${text}!`));
        assert.notEqual(relabel(), after, root);
        fs.writeFileSync(file, inner(text));
        assert.equal(relabel(), after, root);
        fs.writeFileSync(file, inner("packed"));
        assert.equal(relabel(), before, root);
      }
      // The next process finds what this one kept, and reads no file again.
      ask(root, settled).label();
      const next = ask(root, settled);
      next.label();
      if (record === undefined) assert.notDeepEqual(next.read(), [], root);
      else {
        const rootHash = crypto
          .createHash("sha256")
          .update(root)
          .digest("hex")
          .slice(0, 16);
        assert.deepEqual(next.read(), [], root);
        assert.ok(
          fs.existsSync(path.join(parent, name, `${record}.${rootHash}.json`)),
        );
      }
    }

  // An entry is no packed module, yet its edit is an edit of the running code.
  const edited = path.join(parent, "entry", "node_modules", "ttsc");
  fs.appendFileSync(author(edited), "// edited\n");
  assert.match(packageBuildLabel(edited), /^1\.2\.3\+patched\./);
  // A package that was built without the pack has only its version.
  fs.rmSync(path.join(edited, "lib", "contents.js"));
  assert.equal(packageBuildLabel(edited), "1.2.3");

  // An added file runs once an edited one loads it, so its text counts too.
  const extended = path.join(parent, "extended", "node_modules", "ttsc");
  author(extended);
  const place = (file: string, text: string): string | undefined => {
    const location = path.join(extended, file);
    fs.mkdirSync(path.dirname(location), { recursive: true });
    fs.writeFileSync(location, text);
    return ask(extended, settled).label();
  };
  assert.equal(place("lib/added.js", "1"), undefined, "nothing loads it");
  const labels = [
    place("lib/inner.js", inner("edited by hand")),
    place("lib/added.js", "2"),
    place("lib/deep/added.json", "1"),
    place("internal/added.cjs", "1"),
    place("driver/added.mjs", "1"),
  ];
  assert.equal(new Set(labels).size, labels.length);
  assert.equal(place("lib/added.d.ts", "1"), labels.at(-1), "no code");
  assert.equal(place("lib/pack.js", "1"), labels.at(-1), "no separate file");
  fs.rmSync(path.join(extended, "driver"), { recursive: true });
  assert.equal(ask(extended, settled).label(), labels.at(-2));
  const long = `// ${"x".repeat(100_000)}`;
  assert.notEqual(
    place("lib/added.js", `${long}1`),
    place("lib/added.js", `${long}22`),
  );

  // Without a change time, an edit could restore all that a stamp holds.
  const timeless = path.join(parent, "timeless", "node_modules", "ttsc");
  author(timeless);
  for (const changed of [0, -11_644_473_600_000]) {
    const asked = ask(timeless, settled, undefined, changed);
    assert.equal(asked.label(), undefined);
    assert.equal(asked.read().length, 4);
    assert.equal(
      fs.existsSync(path.join(timeless, "..", ".cache")),
      false,
      "a content without a change time is not kept",
    );
  }

  const project = path.join(parent, "counted");
  const root = path.join(project, "node_modules", "ttsc");
  author(root);
  const cache = path.join(project, "node_modules", ".cache", "ttsc");
  const all = [
    "lib/first.js",
    "lib/inner.js",
    "lib/last.js",
    "lib/launcher/entry.js",
  ];

  // A file that changed just now could change again without moving its time. The
  // packer writes one file after the other, so the oldest one settles first.
  const written = Math.min(
    ...all.map((file) => fs.statSync(path.join(root, file)).ctimeMs),
  );
  for (const now of [() => written + 2_000, () => written - 60_000]) {
    const fresh = ask(root, now);
    assert.equal(fresh.edited("lib/first.js"), false);
    assert.equal(fresh.edited("lib/first.js"), false);
    assert.deepEqual(fresh.read(), ["lib/first.js"]);
    assert.equal(fresh.label(), undefined);
    assert.deepEqual(fresh.read(), all);
    assert.equal(fs.existsSync(cache), false);
  }

  // A start reads what it asks about, and writes nothing before it can wait.
  const first = ask(root, settled);
  assert.equal(first.edited("lib/first.js"), false);
  assert.equal(first.edited("lib/last.js"), false);
  assert.deepEqual(first.read(), ["lib/first.js", "lib/last.js"]);
  assert.equal(first.buffers(), 1);
  assert.equal(first.reads(), 2, "no read only finds the end of a file");
  assert.equal(fs.existsSync(cache), false);
  first.idle();
  assert.deepEqual(fs.readdirSync(cache).sort(), [
    ".workspace-root",
    "identities",
  ]);
  const records = fs.readdirSync(path.join(cache, "identities"));
  const countedHash = crypto
    .createHash("sha256")
    .update(root)
    .digest("hex")
    .slice(0, 16);
  assert.deepEqual(records, [`package.ttsc.${countedHash}.json`]);
  // Every settled file that was read answers for the later processes.
  const others = ask(root, settled);
  assert.equal(others.label(), undefined);
  assert.deepEqual(others.read(), ["lib/inner.js", "lib/launcher/entry.js"]);
  const later = ask(root, settled);
  assert.equal(later.label(), undefined);
  assert.equal(later.edited("lib/inner.js"), false);
  assert.deepEqual(later.read(), []);
  assert.equal(later.stats(), all.length);

  // A launcher and its program start together, and each keeps what it read.
  fs.rmSync(cache, { recursive: true });
  const together = ["lib/first.js", "lib/last.js"].map((key) => {
    const process = ask(root, settled);
    assert.equal(process.edited(key), false);
    return process;
  });
  for (const process of together) process.idle();
  const joined = ask(root, settled);
  assert.equal(joined.label(), undefined);
  assert.deepEqual(joined.read(), ["lib/inner.js", "lib/launcher/entry.js"]);

  // The event loop turns, or the process ends before it does.
  for (const end of ["turn", "exit"] as const) {
    const host = new EventEmitter();
    const turns = new Set<() => void>();
    let runs = 0;
    afterStart(
      () => void ++runs,
      host,
      (run) => {
        turns.add(run);
        return run;
      },
      (run) => void turns.delete(run),
    );
    assert.equal(runs, 0, end);
    if (end === "exit") host.emit("exit", 0);
    else for (const run of turns) run();
    assert.equal(runs, 1, end);
    assert.equal(turns.size, 0, end);
    host.emit("exit", 0);
    assert.equal(runs, 1, end);
  }

  // The change time tells an edit that restores both length and time.
  const file = path.join(root, "lib", "inner.js");
  const { mtime, ctimeMs } = fs.statSync(file);
  fs.writeFileSync(file, inner("edited"));
  fs.utimesSync(file, mtime, mtime);
  const bumped = (target: string, current: number): number =>
    target === file ? ctimeMs + 1_000 : current;
  const patched = ask(root, settled, undefined, bumped);
  assert.equal(patched.edited("lib/inner.js"), true);
  assert.equal(patched.edited("lib/last.js"), false);
  // `contents.js` tells that the edit is one of the version that runs.
  assert.deepEqual(patched.read(), ["lib/contents.js", "lib/inner.js"]);
  patched.idle();
  const label = patched.label();
  // A kept content that differs from the packed one is still an edit.
  const known = ask(root, settled, undefined, bumped);
  assert.equal(known.label(), label);
  assert.equal(known.edited("lib/inner.js"), true);
  assert.deepEqual(known.read(), ["lib/contents.js"]);

  // A record that cannot be read, or tells of another package, is not trusted.
  const record = path.join(cache, "identities", records[0]!);
  const kept = JSON.parse(fs.readFileSync(record, "utf8")) as object;
  for (const text of [
    "{",
    "null",
    JSON.stringify({ root }),
    JSON.stringify({ ...kept, root: parent }),
  ]) {
    fs.writeFileSync(record, text);
    const broken = ask(root, settled, undefined, bumped);
    assert.equal(broken.label(), label, text);
    assert.deepEqual(broken.read(), all, text);
    assert.deepEqual(ask(root, settled, undefined, bumped).read(), []);
    assert.deepEqual(JSON.parse(fs.readFileSync(record, "utf8")), kept);
  }

  // The configured cache takes the record when it exists, and only there.
  fs.rmSync(cache, { recursive: true });
  const configured = path.join(parent, "configured");
  for (const [place, exists, reads] of [
    [configured, false, all],
    [configured, true, []],
    ["relative", false, all],
  ] as const) {
    if (exists) fs.mkdirSync(place);
    assert.equal(ask(root, settled, place, bumped).label(), label, place);
    const second = ask(root, settled, place, bumped);
    assert.equal(second.label(), label, place);
    assert.deepEqual(second.read(), reads, place);
    assert.equal(fs.existsSync(place), exists, place);
    assert.equal(fs.existsSync(cache), false, place);
  }
  assert.deepEqual(fs.readdirSync(configured), ["identities"]);

  // A linked cache leads out of `node_modules`, so nothing is written there.
  const outside = path.join(parent, "outside");
  fs.mkdirSync(outside);
  fs.symlinkSync(outside, cache, "junction");
  assert.equal(ask(root, settled, undefined, bumped).label(), label);
  assert.deepEqual(fs.readdirSync(outside), []);
}

const load = createRequire(import.meta.url);
const { afterStart, contents, pack } = load(
  fileURLToPath(
    new URL("../../../../../packages/ttsc/build/pack.cjs", import.meta.url),
  ),
) as {
  afterStart(
    task: () => void,
    host: EventEmitter,
    turn: (run: () => void) => () => void,
    cancel: (run: () => void) => void,
  ): void;
  contents(
    native: (name: string) => unknown,
    owner: { filename: string },
    digests: Record<string, string>,
    now: () => number,
    configured: string | undefined,
    later: (task: () => void) => void,
  ): IContents;
  pack(
    root: string,
    entries: readonly string[],
    companions: readonly string[],
  ): void;
};

interface IContents {
  edited(key: string): boolean;
  label(): string | undefined;
}

/** The pack gives its copy a `require` of its own, so that tells the copy. */
const copy = (packed: string): string =>
  `String(require).includes("locate(") ? "${packed}" : "file"`;

/** Text of the module that the cases edit. */
const inner = (value: string): string =>
  `"use strict";\nexports.values = ["${value}", require("./last").value];\n`;

/** Write and pack one package at `root`; returns its entry. */
function author(root: string): string {
  const write = (file: string, text: string): string => {
    const location = path.join(root, file);
    fs.mkdirSync(path.dirname(location), { recursive: true });
    fs.writeFileSync(location, text);
    return location;
  };
  write("package.json", JSON.stringify({ name: "ttsc", version: "1.2.3" }));
  write("lib/first.js", `"use strict";\nexports.value = ${copy("first")};\n`);
  write("lib/last.js", `"use strict";\nexports.value = ${copy("last")};\n`);
  write("lib/inner.js", inner("packed"));
  const entry = write(
    "lib/launcher/entry.js",
    '"use strict";\nexports.values = [require("../first").value, ...require("../inner").values];\n',
  );
  pack(root, ["lib/launcher/entry.js"], []);
  return entry;
}

/**
 * The check of one new process, with the files it reads, the buffers it reads
 * them into, its reads and its stats. `idle` runs what it leaves for the event
 * loop. `changed` is the change time that its file system reports for every
 * file.
 */
function ask(
  root: string,
  now: () => number,
  configured?: string,
  changed?: number | ((file: string, ctimeMs: number) => number),
): IContents & {
  buffers(): number;
  idle(): void;
  read(): string[];
  reads(): number;
  stats(): number;
} {
  const read = new Set<string>();
  const buffers = new Set<Buffer>();
  const tasks: (() => void)[] = [];
  let reads = 0;
  let stats = 0;
  const note = (file: string): void => {
    if (file.endsWith(".js"))
      read.add(path.relative(root, file).split(path.sep).join("/"));
  };
  const counted = {
    ...fs,
    openSync: (file: string, flags: string) => {
      note(file);
      return fs.openSync(file, flags);
    },
    readFileSync: (file: string, ...rest: []) => {
      note(file);
      return fs.readFileSync(file, ...rest);
    },
    readSync: (
      descriptor: number,
      buffer: Buffer,
      offset: number,
      length: number,
      position: null,
    ) => {
      ++reads;
      buffers.add(buffer);
      return fs.readSync(descriptor, buffer, offset, length, position);
    },
    statSync: (file: string, options: fs.StatSyncOptions) => {
      ++stats;
      const stat = fs.statSync(file, options);
      if (stat === undefined || changed === undefined) return stat;
      const originalCtimeMs = Number(stat.ctimeMs);
      const ctimeMs =
        typeof changed === "function"
          ? changed(file, originalCtimeMs)
          : changed;
      if (ctimeMs === originalCtimeMs) return stat;
      const ctimeNs = BigInt(Math.trunc(ctimeMs)) * 1_000_000n;
      return {
        dev: stat.dev,
        ino: stat.ino,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        mtimeNs: "mtimeNs" in stat ? stat.mtimeNs : 0n,
        ctimeMs: options?.bigint ? BigInt(Math.trunc(ctimeMs)) : ctimeMs,
        ctimeNs,
        isFile: () => stat.isFile(),
      };
    },
  };
  const filename = path.join(root, "lib", "contents.js");
  const digests = JSON.parse(
    /\(require, module, (\{[\s\S]*?\n\}), /.exec(
      fs.readFileSync(filename, "utf8"),
    )![1]!,
  ) as Record<string, string>;
  const answers = contents(
    (name) => (name === "node:fs" ? counted : load(name)),
    { filename },
    digests,
    now,
    configured,
    (task) => void tasks.push(task),
  );
  return {
    ...answers,
    buffers: () => buffers.size,
    idle: () => tasks.splice(0).forEach((task) => task()),
    read: () => [...read].sort(),
    reads: () => reads,
    stats: () => stats,
  };
}
