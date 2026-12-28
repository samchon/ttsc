import assert from "node:assert/strict";
import fs from "node:fs";
import { Session } from "node:inspector/promises";
import path from "node:path";
import { isMainThread } from "node:worker_threads";

import { resolveOwningProjectConfig } from "../../../../../packages/ttsc/src/compiler/internal/project/resolveOwningProjectConfig";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { passClock } from "../../../../utils/src/internal/passClock";
import { runCoverageCase } from "../../../../utils/src/internal/runCoverageCase";
import { answerCommands } from "../../internal/answerCommands";

/**
 * Verifies an owning-project lookup asks the compiler for the roots of a
 * referenced project once, believes only a complete answer, and reads an edited
 * config again.
 *
 * Under ttsx every served module asks which project owns it. Each lookup once
 * parsed the same configs again (samchon/ttsc#1852, samchon/ttsc#2458) and,
 * under a solution-style config, expanded each referenced project again
 * (samchon/ttsc#1747).
 *
 * 1. Look up through a config without references: nothing is asked, and the kept
 *    config is read again only after an edit.
 * 2. Look up through a solution: require the exact command, the owner, that a kept
 *    reference is followed once its target exists, that a config the caller
 *    parsed is not read (samchon/ttsc#2456), and that a kept expansion answers
 *    for every spelling until a file appears after it.
 * 3. Fail a new lookup and a refresh. Recover without editing the file. Change
 *    references before a retry, a new file and a former positive match.
 * 4. Look up a later module of the same process under a narrow and a wide solution
 *    whose found configs are gone, and count its filesystem requests: they do
 *    not depend on the width (samchon/ttsc#2499). The first lookup makes each
 *    kind of request, so none of the counted names is gone.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual lookup runs over real configs and files; the launch owner answers the compiler's `--showConfig` and records it.
 * @evidence contracts/testing.md#independent-expectations The authored configs and listed roots fix the owner, and the command is a literal.
 * @evidence contracts/testing.md#distinguishing-cases Complete siblings stay cached across a failed expansion. A new list must retire older references, and changed discovery must retire a former positive match. A warm repeat after each edit needs no new compiler command. Other rows cover aliases and a wide solution.
 * @evidence contracts/testing.md#execution-ownership A unit in one temporary project; the compiler is an empty file and nothing starts.
 */
export async function test_owning_project_lookup_asks_the_compiler_only_what_moved(): Promise<void> {
  if (isMainThread) return runCoverageCase(import.meta.url);
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "src/module.ts": "export const value = 1;\n",
      "tsconfig.json": '{"include":["src"]}',
      "tsconfig.lib.json": '{"include":["src"]}',
      "tsconfig.other.json": '{"files":["other.ts"]}',
      tsc: "",
    }),
  );
  const compiler = path.join(root, "tsc");
  const nearest = path.join(root, "tsconfig.json");
  const library = path.join(root, "tsconfig.lib.json");
  const module = path.join(root, "src", "module.ts");
  type Props = Parameters<typeof resolveOwningProjectConfig>[0];
  const lookup = (
    props: Partial<Props>,
    answer: (config: string) => answerCommands.IReply = (config) => ({
      stdout: JSON.stringify({
        files:
          config === library
            ? fs
                .readdirSync(path.join(root, "src"))
                .map((name) => `./src/${name}`)
            : ["./other.ts"],
      }),
    }),
  ) => {
    const asked: string[] = [];
    const observed: string[] = [];
    const owner = answerCommands(
      (command) => {
        const config = command.args[1]!;
        assert.equal(command.binary, compiler);
        assert.deepEqual(command.args, ["-p", config, "--showConfig"]);
        assert.equal(command.cwd, root);
        assert.equal(command.env.CALLER, "kept");
        asked.push(path.basename(config));
        return answer(config);
      },
      () =>
        resolveOwningProjectConfig({
          binary: compiler,
          env: { CALLER: "kept" },
          file: module,
          onConfig: (config) => observed.push(path.basename(config)),
          tsconfig: nearest,
          ...props,
        }),
    );
    return { asked, observed, owner };
  };

  // A file that changed after the question is asked for again.
  passClock(fs.statSync(module).ctimeMs);

  // 1. A config that declares no reference owns its files.
  const configs: NonNullable<Props["configs"]> = new Map();
  assert.deepEqual(lookup({ configs }), {
    asked: [],
    observed: ["tsconfig.json"],
    owner: nearest,
  });
  const reading = configs.get(nearest)!;
  assert.deepEqual(reading.targets, []);
  // A declaration the file does not make shows that it is not read again.
  configs.set(nearest, { ...reading, targets: [library] });
  assert.deepEqual(lookup({ configs }), {
    asked: ["tsconfig.json", "tsconfig.lib.json"],
    observed: ["tsconfig.json"],
    owner: library,
  });
  const solution = {
    files: [],
    references: [
      { path: "./tsconfig.other.json" },
      { path: "./absent.json" },
      { path: "./tsconfig.lib.json" },
    ],
  };
  fs.writeFileSync(nearest, JSON.stringify(solution));
  const edited = lookup({ configs });
  assert.equal(edited.owner, library, "an edited config is read again");
  const absent = path.join(root, "absent.json");
  assert.deepEqual(configs.get(nearest)!.targets, [
    path.join(root, "tsconfig.other.json"),
    absent,
    library,
  ]);

  // 2. A solution asks in declaration order, and a kept answer is not asked.
  const everything = [
    "tsconfig.json",
    "tsconfig.other.json",
    "tsconfig.lib.json",
  ];
  assert.deepEqual(edited.asked, everything);
  // The owner itself is not read for references of its own.
  assert.deepEqual(edited.observed, everything.slice(0, 2));
  // A kept reference that led nowhere is followed once its target exists.
  fs.writeFileSync(absent, '{"files":["absent.ts"]}');
  assert.deepEqual(lookup({ configs }).asked, [
    ...everything.slice(0, 2),
    "absent.json",
    "tsconfig.lib.json",
  ]);
  fs.rmSync(absent);
  // A config the caller has parsed is not read: its references differ here.
  assert.deepEqual(
    lookup({
      parsed: new Map([
        [nearest, { references: [{ path: "./tsconfig.lib.json" }] }],
      ]),
    }).asked,
    ["tsconfig.json", "tsconfig.lib.json"],
  );
  // A config that moves while it is read is not kept under its older state.
  const text = fs.readFileSync(nearest, "utf8");
  const racing: NonNullable<Props["configs"]> = new Map();
  lookup({
    configs: racing,
    parsed: {
      get: () => void fs.writeFileSync(nearest, `${text} `),
    } as unknown as NonNullable<Props["parsed"]>,
  });
  assert.equal(racing.has(nearest), false);
  const expansions: NonNullable<Props["expansions"]> = new Map();
  assert.deepEqual(lookup({ expansions }).asked, everything);
  const kept = expansions.get(library);
  assert.ok(kept?.complete);
  assert.deepEqual(lookup({ expansions }), {
    asked: [],
    observed: edited.observed,
    owner: library,
  });
  // Another spelling is found by identity, and the listed files are resolved
  // for the first such question only.
  fs.symlinkSync(
    path.join(root, "src"),
    path.join(root, "alias"),
    process.platform === "win32" ? "junction" : "dir",
  );
  const spelled = path.join(root, "alias", "module.ts");
  assert.equal("physical" in kept, false);
  assert.equal(lookup({ expansions, file: spelled }).owner, library);
  const physical = kept.physical;
  assert.equal(physical?.size, 1);
  assert.deepEqual(lookup({ expansions, file: spelled }), {
    asked: [],
    observed: edited.observed,
    owner: library,
  });
  assert.equal(kept.physical, physical);
  const created = path.join(root, "src", "created.ts");
  passClock(kept.takenAt);
  fs.writeFileSync(created, "export const created = 1;\n");
  const late = lookup({ expansions, file: created });
  assert.equal(late.owner, library);
  assert.equal(late.asked.at(-1), "tsconfig.lib.json");
  assert.notEqual(expansions.get(library), kept);
  assert.equal(lookup({ expansions, file: created }).owner, library);
  assert.equal(
    lookup({ file: path.join(root, "loose.ts") }).owner,
    nearest,
    "a file no project lists stays with the discovered config",
  );

  // 3. An answer that lists nothing.
  const ledger = new TestFailureLedger();
  const listed = JSON.stringify({ files: ["./src/module.ts"] });
  for (const [name, reply] of [
    [
      "a refusal",
      { status: 1, stdout: "error TS5058: The path does not exist." },
    ],
    ["a refusal with a list", { status: 1, stdout: listed }],
    ["a signal", { signal: "SIGKILL", stdout: listed }],
    ["a failed start", { error: new Error("spawnSync tsc ENOENT") }],
    ["silence", {}],
    ["cut text", { stdout: listed.slice(0, -3) }],
    ["no object", { stdout: "null" }],
    ["no list", { stdout: "{}" }],
    ["a malformed list", { stdout: '{"files":"./src/module.ts"}' }],
  ] as const)
    ledger.row(name, () => {
      const failed: NonNullable<Props["expansions"]> = new Map();
      const { owner } = lookup({ expansions: failed }, () => ({ ...reply }));
      assert.equal(owner, nearest);
      assert.equal(failed.get(library)!.complete, false);
      assert.equal(failed.get(library)!.files.size, 0);
    });
  ledger.throwIfFailed("A compiler that listed nothing was believed");
  for (const failure of [
    { status: 1 },
    { stdout: '{"files":[1,"./src/module.ts"]}' },
  ]) {
    const retry: NonNullable<Props["expansions"]> = new Map();
    const attempt = () =>
      lookup({ expansions: retry }, (config) =>
        config === library ? failure : { stdout: '{"files":[]}' },
      );
    assert.equal(attempt().owner, nearest);
    const recovered = lookup({ expansions: retry });
    assert.equal(recovered.owner, library, "reused a failed expansion");
    assert.deepEqual(recovered.asked, ["tsconfig.lib.json"]);
    assert.deepEqual(lookup({ expansions: retry }).asked, []);

    // A new file forces a refresh of a previously complete list.
    retry.set(library, { complete: true, files: new Set(), takenAt: 0 });
    assert.equal(attempt().owner, nearest);
    assert.equal(retry.get(library)!.complete, false);
    assert.equal(lookup({ expansions: retry }).owner, library);
  }
  assert.equal(
    lookup({}, () => ({ stdout: listed })).owner,
    nearest,
    "the discovered config owns a file it lists itself",
  );

  // A program can give a referenced config its reference while it runs.
  const middle = path.join(root, "tsconfig.middle.json");
  fs.writeFileSync(middle, "{}");
  fs.writeFileSync(nearest, JSON.stringify({ references: [{ path: middle }] }));
  const program: Partial<Props> = { configs: new Map(), expansions: new Map() };
  for (const asked of [["tsconfig.json", "tsconfig.middle.json"], []]) {
    const lost = lookup(program);
    assert.equal(lost.owner, nearest);
    assert.deepEqual(lost.asked, asked, "an unchanged miss asks once");
  }
  fs.writeFileSync(middle, JSON.stringify({ references: [{ path: library }] }));
  for (const asked of [["tsconfig.middle.json", "tsconfig.lib.json"], []]) {
    const found = lookup(program);
    assert.equal(found.owner, library, "an edited referenced config");
    assert.deepEqual(found.asked, asked);
  }

  // A fresh expansion can hide a declaration edit from the final check
  // after a miss. Both routes must follow the new edge immediately (#3224).
  const delegates = JSON.stringify({ references: [{ path: library }] });
  for (const refresh of ["new file", "failed command"]) {
    fs.writeFileSync(middle, "{}");
    const lists: NonNullable<Props["expansions"]> = new Map();
    const scope = { configs: new Map(), expansions: lists };
    const initial = lookup(scope, (config) =>
      refresh === "failed command" && config === middle
        ? { status: 1 }
        : { stdout: '{"files":[]}' },
    );
    assert.equal(initial.owner, nearest);
    assert.equal(lists.get(middle)!.complete, refresh === "new file");
    fs.writeFileSync(middle, delegates);
    let file = module;
    if (refresh === "new file") {
      file = path.join(root, "src", "fresh.ts");
      fs.writeFileSync(file, "export const fresh = 1;");
      // Put both lists before creation even on a coarse filesystem clock.
      for (const roots of lists.values()) roots.takenAt = 0;
      passClock(fs.statSync(file).ctimeMs);
    }
    const found = lookup({ ...scope, file });
    assert.equal(
      found.owner,
      library,
      "a refreshed list followed stale references",
    );
    assert.deepEqual(found.asked, [
      ...(refresh === "new file" ? ["tsconfig.json"] : []),
      "tsconfig.middle.json",
      "tsconfig.lib.json",
    ]);
    const again = lookup({ ...scope, file });
    assert.equal(again.owner, library);
    assert.deepEqual(again.asked, []);
  }

  // Discovery reads the declaration first, so the stale half can also be
  // the expansion. Its earlier positive answer must not stop the search.
  const owns = JSON.stringify({ ...solution, files: [module] });
  for (const configs of [new Map(), undefined]) {
    fs.writeFileSync(nearest, owns);
    const scope = { configs, expansions: new Map() };
    const prior = lookup(scope, () => ({ stdout: listed }));
    assert.equal(prior.owner, nearest);
    assert.deepEqual(prior.asked, ["tsconfig.json"]);
    fs.writeFileSync(nearest, delegates);
    const next = lookup(scope);
    assert.equal(next.owner, library, "edited discovery kept a stale owner");
    assert.deepEqual(next.asked, ["tsconfig.json", "tsconfig.lib.json"]);
    const again = lookup(scope);
    assert.equal(again.owner, library);
    assert.deepEqual(again.asked, []);
  }

  // 4. Every later module of the process, whatever the solution's width.
  const session = new Session();
  session.connect();
  /** The calls of each function that asks the filesystem, since the last take. */
  const requests = async (): Promise<Record<string, number>> => {
    const { result } = await session.post("Profiler.takePreciseCoverage");
    return Object.fromEntries(
      (
        [
          ["resolveOwningProjectConfig", "configSignature"],
          ["resolveOwningProjectConfig", "isFile"],
          ["ProjectRootFiles", "changedAt"],
          ["createFilesystemPathIdentityContext", "physicalRealpath"],
        ] as const
      ).map(([file, name]) => [
        name,
        result
          .filter(({ url }) =>
            url.replaceAll("\\", "/").endsWith(`/${file}.ts`),
          )
          .flatMap(({ functions }) => functions)
          .filter(({ functionName }) => functionName === name)
          .reduce((sum, { ranges }) => sum + ranges[0]!.count, 0),
      ]),
    );
  };
  try {
    await session.post("Profiler.enable");
    await session.post("Profiler.startPreciseCoverage", {
      callCount: true,
      detailed: false,
    });
    for (const width of [1, 6]) {
      const others = Array.from({ length: width }, (_, index) => {
        const other = path.join(root, `tsconfig.wide${index}.json`);
        fs.writeFileSync(other, "{}");
        return { path: other };
      });
      fs.writeFileSync(library, "{}");
      fs.writeFileSync(
        middle,
        JSON.stringify({ references: [{ path: library }] }),
      );
      fs.writeFileSync(
        nearest,
        JSON.stringify({ references: [...others, { path: middle }] }),
      );
      const run: Partial<Props> = {
        configs: new Map(),
        expansions: new Map(),
      };
      // A file that changed after the question is asked for again.
      passClock(fs.statSync(created).ctimeMs);
      const first = lookup(run);
      assert.equal(first.owner, library);
      assert.equal(first.asked.length, width + 3);
      // Nothing that was found is asked for again, so nothing misses it.
      for (const file of [
        middle,
        library,
        ...others.map((other) => other.path),
      ])
        fs.rmSync(file);
      // A name that the product no longer has would count zero for ever.
      for (const [name, count] of Object.entries(await requests()))
        assert.ok(count > 0, `the first lookup never calls ${name}`);
      const later = lookup({ ...run, file: created });
      const calls = await requests();
      assert.equal(later.owner, library);
      assert.deepEqual(later.asked, []);
      assert.deepEqual(
        calls,
        {
          configSignature: 1,
          isFile: 0,
          changedAt: 1,
          physicalRealpath: 1,
        },
        `${width} references`,
      );
    }
    await session.post("Profiler.stopPreciseCoverage");
  } finally {
    session.disconnect();
  }
}
