import assert from "node:assert/strict";
import fs from "node:fs";
import { Session } from "node:inspector/promises";
import path from "node:path";
import { isMainThread } from "node:worker_threads";

import { CompilerRootNames } from "../../../../../packages/ttsc/src/compiler/internal/build/CompilerRootNames";
import { CompilerTraceObservations } from "../../../../../packages/ttsc/src/compiler/internal/build/CompilerTraceObservations";
import { RuntimeInputContents } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputContents";
import { RuntimeInputProof } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputProof";
import { readJsoncFile } from "../../../../../packages/ttsc/src/compiler/internal/project/readJsoncFile";
import { TestProject } from "../../../../utils/src/TestProject";
import { runCoverageCase } from "../../../../utils/src/internal/runCoverageCase";

/**
 * Verifies the answers recorded from a compiler's report move with every change
 * its compile depends on, and hold through every change it never reads.
 *
 * A warm run reuses a stored build on these answers alone, without starting the
 * compiler (samchon/ttsc#1852). A missed change runs stale output, and a change
 * the compiler never looks at would rebuild the whole project for nothing.
 *
 * 1. Record a project from an authored file list and resolution trace: an import
 *    past a missing candidate, a package, a manifest imported as JSON, `types:
 *    ["*"]`, an excluded directory and a referenced project.
 * 2. Make one change at a time and replay: the replay names the moved input, or
 *    nothing. Replay an unread manifest edit without the projections: it
 *    moves.
 * 3. Record without `types`, whose type roots the compiler never lists, and with
 *    `--types` restated, which leaves nothing recorded. Add a JavaScript file
 *    without `allowJs`, with an inherited one and with a restated one: only the
 *    first record holds (samchon/ttsc#2460).
 * 4. Link the source directory twice into itself: the walk ends there, and a link
 *    that comes to lead to an equal copy moves (samchon/ttsc#2473). Refer to a
 *    project whose source root is derived: a source beside that root moves it,
 *    and the recording and the replay parse each config once
 *    (samchon/ttsc#2456).
 *
 * @evidence contracts/testing.md#behavioral-verification The production recorder reads an authored report over real files, and the production replay judges real edits; the returned path is the verdict.
 * @evidence contracts/testing.md#independent-expectations The report lines copy the compiler's published trace messages. Which change matters follows from TypeScript's rules for includes, excludes, automatic types and package metadata, written literally per row.
 * @evidence contracts/testing.md#distinguishing-cases Content, a preferred candidate, membership at depth, an installed and a withdrawn type package, read and unread manifest members, a manifest imported whole, a referenced config, its redirected declaration and the config move or hold separately; excluded and package directories and an unimported referenced source (samchon/ttsc#2154) hold.
 * @evidence contracts/testing.md#execution-ownership This source unit owns one temporary project and starts no process. The ttsx E2E scenes that reuse a build after a manifest edit own the real compiler's report.
 */
export async function test_compilertraceobservations_move_with_every_answer_the_compiler_read(): Promise<void> {
  if (isMainThread) return runCoverageCase(import.meta.url);
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-trace-observations-"),
  );
  const at = (name: string): string => path.join(root, ...name.split("/"));
  const write = (name: string, value: unknown): void => {
    fs.mkdirSync(path.dirname(at(name)), { recursive: true });
    fs.writeFileSync(
      at(name),
      typeof value === "string" ? value : JSON.stringify(value),
    );
  };
  const config = (compilerOptions: Record<string, unknown>) => ({
    compilerOptions: {
      module: "nodenext",
      resolveJsonModule: true,
      ...compilerOptions,
    },
    include: ["src"],
    exclude: ["src/generated"],
    references: ["./lib", "./absent", "./gone.json", "./empty"].map((path) => ({
      path,
    })),
  });
  const referenced = (extra: Record<string, unknown> = {}) => ({
    compilerOptions: {
      composite: true,
      rootDir: "./src",
      outDir: "./dist",
      ...extra,
    },
    include: ["src"],
    references: [{ path: "../deep" }, { path: ".." }],
  });
  const app = {
    name: "app",
    type: "commonjs",
    scripts: { start: "ttsx src/main.ts" },
  };
  const dependency = {
    name: "dep",
    description: "a dependency",
    exports: { ".": { types: "./index.d.ts" } },
  };
  write("tsconfig.json", config({ types: ["*"] }));
  write("package.json", app);
  write("src/main.ts", "export const main = 1;\n");
  write("src/helper.tsx", "export const helper = 1;\n");
  write("src/nested/inner.ts", "export const inner = 1;\n");
  write("src/generated/gen.ts", "export const gen = 1;\n");
  write("src/node_modules/pkg/index.ts", "export const pkg = 1;\n");
  write("src/data/package.json", { name: "data", description: "imported" });
  write("lib/tsconfig.json", referenced());
  write("lib/src/index.ts", "export const lib: number = 1;\n");
  write("lib/dist/index.d.ts", "export declare const lib: number;\n");
  // Keep the referenced child valid regardless of the library's file count.
  write("deep/tsconfig.json", {
    compilerOptions: { composite: true },
    files: [],
  });
  write("empty/readme.md", "");
  write("node_modules/dep/extra.js", "");
  write("node_modules/dep/package.json", dependency);
  write("node_modules/dep/index.d.ts", "export declare const dep: number;\n");
  write("node_modules/@types/foo/package.json", { name: "@types/foo" });
  write("node_modules/@types/foo/index.d.ts", "declare const foo: number;\n");

  const report = [
    `======== Resolving module './helper' from '${at("src/main.ts")}'. ========`,
    `File '${at("src/helper.ts")}' does not exist.`,
    `File '${at("src/helper.tsx")}' exists - use it as a name resolution result.`,
    `File '${at("src/late.ts")}' does not exist according to earlier cached lookups.`,
    `Directory '${at("src/nested/node_modules")}' does not exist, skipping all lookups in it.`,
    `File '${at("node_modules/dep/extra.js")}' exists according to earlier cached lookups.`,
    `Found 'package.json' at '${at("node_modules/dep/package.json")}'.`,
    `File '${at("node_modules/dep/index.d.ts")}' exists - use it as a name resolution result.`,
    `Resolving real path for '${at("node_modules/dep/index.d.ts")}', result '${at("node_modules/dep/index.d.ts")}'.`,
    at("lib/dist/index.d.ts"),
    at("node_modules/dep/index.d.ts"),
    at("node_modules/@types/foo/index.d.ts"),
    at("src/helper.tsx"),
    at("src/data/package.json"),
    at("src/main.ts"),
    at("src/nested/inner.ts"),
    "",
  ].join("\n");
  const session = () =>
    RuntimeInputContents.open(
      at("tsconfig.json"),
      undefined,
      RuntimeInputProof.textCodec,
    );
  const record = (
    compilerArgs: string[] = [],
    configPaths = [at("tsconfig.json")],
    output = report,
    manifestLine: "7.1" | null = "7.1",
  ) => {
    const manifests: Record<string, string> = {};
    const contents = session();
    try {
      const observations = CompilerTraceObservations.observe({
        output,
        configPaths,
        configInputs: [],
        compilerArgs,
        contents,
        manifests,
        manifestLine: manifestLine ?? undefined,
      });
      return { manifests, observations };
    } finally {
      contents.close();
    }
  };
  const replay = (
    { manifests, observations }: ReturnType<typeof record>,
    projected = true,
  ): string | undefined => {
    const contents = session();
    try {
      return RuntimeInputProof.replay(
        observations!,
        at("private-emit"),
        contents,
        [],
        projected ? manifests : undefined,
      );
    } finally {
      contents.close();
    }
  };

  const recorded = record();
  assert.ok(recorded.observations !== undefined, "the report is recorded");
  assert.equal(replay(recorded), undefined, "an unchanged tree holds");

  const source = "export const added = 1;\n";
  interface Row {
    /** The file the change writes over, creates or, without a text, removes. */
    file: string;

    text?: unknown;

    /** The input the replay names; absent when the build stays valid. */
    moved?: string;

    /** The input a replay without manifest projections names. */
    whole?: string;
  }
  const rows: Row[] = [
    { file: "src/main.ts", text: source, moved: "src/main.ts" },
    // The missing candidate precedes the listing that also changed.
    { file: "src/helper.ts", text: source, moved: "src/helper.ts" },
    { file: "src/nested/added.ts", text: source, moved: "src/nested" },
    { file: "src/generated/added.ts", text: source },
    { file: "src/node_modules/pkg/added.ts", text: source },
    {
      file: "node_modules/@types/bar/index.d.ts",
      text: "declare const bar: number;\n",
      moved: "node_modules/@types",
    },
    {
      file: "node_modules/@types/foo/package.json",
      text: { name: "@types/foo", typings: null },
      moved: "node_modules/@types/foo/package.json",
    },
    {
      file: "package.json",
      text: { ...app, scripts: { start: "node lib/main.js" } },
      whole: "package.json",
    },
    {
      file: "node_modules/dep/package.json",
      text: { ...dependency, description: "edited" },
      whole: "node_modules/dep/package.json",
    },
    {
      file: "package.json",
      text: { ...app, type: "module" },
      moved: "package.json",
    },
    {
      file: "package.json",
      text: { ...app, typescript: { contentMapper: "./mapper.js" } },
      moved: "package.json",
    },
    {
      file: "node_modules/dep/package.json",
      text: { ...dependency, exports: { ".": "./index.js" } },
      moved: "node_modules/dep/package.json",
    },
    // A reference enters by its config and the declaration it redirects to.
    {
      file: "lib/tsconfig.json",
      text: referenced({ strict: true }),
      moved: "lib/tsconfig.json",
    },
    { file: "lib/src/added.ts", text: source },
    {
      file: "lib/dist/index.d.ts",
      text: "export declare const lib: string;\n",
      moved: "lib/dist/index.d.ts",
    },
    // The program reads the imported manifest whole.
    {
      file: "src/data/package.json",
      text: { name: "data" },
      moved: "src/data/package.json",
    },
    {
      file: "tsconfig.json",
      text: config({ types: ["*"], strict: true }),
      moved: "tsconfig.json",
    },
    // What was missing or there according to an earlier lookup counts as well.
    { file: "src/late.ts", text: source, moved: "src/late.ts" },
    {
      file: "src/nested/node_modules/dep/index.d.ts",
      text: "export declare const dep: string;\n",
      moved: "src/nested/node_modules",
    },
    { file: "node_modules/dep/extra.js", moved: "node_modules/dep/extra.js" },
    // A nearer manifest decides the module format of the files beside it.
    {
      file: "src/nested/package.json",
      text: { type: "module" },
      moved: "src/nested/package.json",
    },
    { file: "deep/tsconfig.json", text: {}, moved: "deep/tsconfig.json" },
    { file: "absent/tsconfig.json", text: {}, moved: "absent" },
    { file: "gone.json", text: {}, moved: "gone.json" },
    { file: "empty/tsconfig.json", text: {}, moved: "empty/tsconfig.json" },
  ];
  /** Make the change, judge it, and put the earlier tree back. */
  const changed = <T>(row: Row, judge: () => T): T => {
    const file = at(row.file);
    const before = fs.existsSync(file) ? fs.readFileSync(file) : undefined;
    let created = file;
    while (!fs.existsSync(path.dirname(created)))
      created = path.dirname(created);
    if (row.text === undefined) fs.rmSync(file);
    else write(row.file, row.text);
    try {
      return judge();
    } finally {
      if (before !== undefined) fs.writeFileSync(file, before);
      else fs.rmSync(created, { recursive: true });
    }
  };
  const named = (name: string | undefined): string | undefined =>
    name === undefined ? undefined : at(name);
  const failures: Error[] = [];
  for (const [index, row] of rows.entries())
    try {
      changed(row, () => {
        assert.equal(replay(recorded), named(row.moved));
        if (row.whole !== undefined)
          assert.equal(replay(recorded, false), named(row.whole));
      });
    } catch (cause) {
      failures.push(new Error(`${index}: ${row.file}`, { cause }));
    }
  if (failures.length !== 0)
    throw new AggregateError(failures, "changes judged against the record");

  // A report that names no file, one the tree does not have, or one it calls
  // missing is not the report of this tree.
  for (const output of [
    "",
    `${report}${at("src/unwritten.ts")}\n`,
    `${report}File '${at("src/main.ts")}' does not exist.\n`,
  ])
    assert.equal(record([], undefined, output).observations, undefined, output);
  assert.equal(
    changed({ file: "lib/tsconfig.json", text: "{" }, () => record())
      .observations,
    undefined,
    "a referenced project nobody can read",
  );
  // Another compiler may read other members, so its manifests count whole.
  assert.notDeepEqual(recorded.manifests, {});
  assert.deepEqual(record([], undefined, report, null).manifests, {});

  assert.equal(record(["--types", "*"]).observations, undefined);
  // Declared type roots replace the installed ones.
  write("types/own/index.d.ts", "declare const own: number;\n");
  write("tsconfig.json", config({ types: ["*"], typeRoots: ["./types"] }));
  const declared = record();
  changed(rows[5]!, () => assert.equal(replay(declared), undefined));
  for (const row of [
    { file: "types/more/index.d.ts", text: "", moved: "types" },
    {
      file: "types/own/package.json",
      text: { typings: null },
      moved: "types/own/package.json",
    },
  ])
    changed(row, () => assert.equal(replay(declared), at(row.moved)));
  write("tsconfig.json", config({}));
  const unlisted = record();
  assert.ok(unlisted.observations !== undefined);
  changed(rows[5]!, () =>
    assert.equal(replay(unlisted), undefined, "an unlisted type root holds"),
  );

  // A JavaScript file is a root only under the options the compile ran with.
  write("base.json", { compilerOptions: { allowJs: true } });
  const chain = [at("base.json"), at("tsconfig.json")];
  const script: Row = { file: "src/added.js", text: source };
  for (const [name, observed, moved] of [
    ["no option", unlisted, undefined],
    ["an inherited option", record([], chain), "src"],
    ["a restated option", record(["--allowJs", "true"]), "src"],
  ] as const)
    changed(script, () => assert.equal(replay(observed), named(moved), name));

  // Two links back to the source directory: each is listed where it is met,
  // and again below no other. A link that comes to lead elsewhere moves.
  const link = (name: string, target: string): void =>
    fs.symlinkSync(at(target), at(name), "junction");
  link("src/loop", "src");
  link("src/turn", "src");
  const looped = record();
  assert.deepEqual(
    Object.entries(looped.observations!)
      .filter(([, observed]) => observed.accessibleEntries !== undefined)
      .map(([file]) => path.relative(root, file).replaceAll(path.sep, "/"))
      .sort(),
    ["src", "src/data", "src/loop", "src/nested", "src/turn"],
  );
  assert.equal(replay(looped), undefined);
  assert.equal(
    CompilerRootNames.sourceRoot([at("tsconfig.json")], readJsoncFile),
    at("src"),
    "the derived source root ends at the links too",
  );
  fs.cpSync(at("src"), at("copy"), {
    filter: (file) => !/[\\/](?:loop|turn)$/.test(file),
    recursive: true,
  });
  link("copy/loop", "copy");
  link("copy/turn", "copy");
  fs.unlinkSync(at("src/turn"));
  link("src/turn", "copy");
  assert.equal(replay(looped), at("src/turn"));

  // An unknown compiler line can infer the root from its sources (#3291).
  write("lib/tsconfig.json", { include: ["src", "other"] });
  const inspector = new Session();
  inspector.connect();
  try {
    await inspector.post("Profiler.enable");
    await inspector.post("Profiler.startPreciseCoverage", {
      callCount: true,
      detailed: false,
    });
    const parsed = async <T>(work: () => T): Promise<[T, number]> => {
      await inspector.post("Profiler.takePreciseCoverage");
      const value = work();
      const { result } = await inspector.post("Profiler.takePreciseCoverage");
      return [
        value,
        result
          .flatMap(({ functions }) => functions)
          .filter(({ functionName }) => functionName === "readJsoncFile")
          .reduce((sum, { ranges }) => sum + ranges[0]!.count, 0),
      ];
    };
    const [derived, recordedConfigs] = await parsed(() =>
      record([], undefined, report, null),
    );
    assert.equal(recordedConfigs, 2, "the project's config and the reference");
    assert.deepEqual(await parsed(() => replay(derived)), [undefined, 1]);
    changed({ file: "lib/other/added.ts", text: source }, () =>
      assert.equal(replay(derived), at("lib/tsconfig.json"), "a moved root"),
    );
  } finally {
    inspector.disconnect();
  }
}
