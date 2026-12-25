import assert from "node:assert/strict";
import fs from "node:fs";
import Module, { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import vm from "node:vm";

import { RESOLUTION_INPUT_RECORDER_PATH } from "../../../../../packages/ttsc/src/plugin/internal/load/RESOLUTION_INPUT_RECORDER_PATH";
import type { createResolutionInputRecorder } from "../../../../../packages/ttsc/src/plugin/internal/load/createResolutionInputRecorder";
import { TestProject } from "../../../../utils/src/TestProject";
import { nextFilesystemTick } from "../../../../utils/src/internal/nextFilesystemTick";

type Hooks = Parameters<typeof Module.registerHooks>[0];
type Load = NonNullable<Hooks["load"]>;
type Resolve = NonNullable<Hooks["resolve"]>;
interface Host {
  registerHooks?: (hooks: Hooks) => { deregister: () => void };
}

interface Recording {
  createResolutionInputRecorder(options: {
    extensions: string[];
    now: () => bigint;
  }): createResolutionInputRecorder.Recorder;
  moduleResolutionBaseSelects(
    base: string,
    resolved: string | undefined,
    extensions: readonly string[],
  ): boolean;
  observeResolutions(
    recorder: createResolutionInputRecorder.Recorder,
    host?: Host,
  ): void;
  requireResolveConsultsHooks(host?: Host): boolean;
}

// A Go plugin sends the recorder's text around these two names, so a third one
// of a CommonJS file must not be used.
const program: { exports: unknown } = { exports: {} };
vm.compileFunction(fs.readFileSync(RESOLUTION_INPUT_RECORDER_PATH, "utf8"), [
  "module",
  "require",
])(program, createRequire(import.meta.url));
const recording = program.exports as Recording;

interface Row {
  /** The importer, `entry.cjs` by default. */
  from?: string;

  /** What the importer asks for; the row's directory replaces `<root>`. */
  request: string;

  /** The file the resolver chose, or none for a failure. */
  chosen?: string;

  /** The files beside the importer. */
  files?: Record<string, string>;

  /** Files that are inputs. */
  read?: string[];

  /** Files that are none. */
  unread?: string[];
}

/**
 * Verifies the inputs of one resolution are the files the resolver could have
 * chosen, whatever form the request and the manifests have.
 *
 * A file that is missing among the inputs can appear without anybody asking the
 * descriptor again. One that is no candidate makes every later load prove it.
 *
 * 1. Settle one request per form of a map, a manifest, a path, an importer and a
 *    failure, and look for the files it names. Refuse the requests that name no
 *    file.
 * 2. Let a file appear beside a request whose resolver chose freely, unrelated
 *    ones in the directories a search passed, and a state that only the
 *    resolver met before it was gone. Look which answers stay proven, for a
 *    caller that ends the evaluation, one that verifies it early and one that
 *    learns of a file late.
 * 3. Ask which base a selected file belongs to.
 * 4. Install the hooks on hosts that support, lack and refuse them.
 * 5. Load files in each format beside each manifest, one that no resolution
 *    selected, and one while the evaluated program has a hook of its own.
 *
 * @evidence contracts/testing.md#behavioral-verification The production recorder reads real files between the two calls that bracket a resolution, and its hook is called as Node calls it.
 * @evidence contracts/testing.md#independent-expectations Each row lists its files by hand from Node's documented resolution of the authored layout.
 * @evidence contracts/testing.md#distinguishing-cases Every row names files that are inputs beside near ones that are not: another extension, the index a manifest hides, a pattern that does not match, a source beside a JavaScript importer. The moments that withdraw a proof stand beside harmless ones that differ only in the error, the place or the time of an entry.
 * @evidence contracts/testing.md#execution-ownership A unit over one private folder that starts nothing. The hook of the running Node is asked once and removed by the product; the others belong to authored hosts.
 */
export function test_resolution_inputs_name_every_file_a_resolver_could_choose(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-resolution-inputs-"),
  );
  const extensions = [".cjs", ".js"];
  // A clock far ahead makes every fixture old enough to be proven.
  const open = (now = () => 1n << 62n) =>
    recording.createResolutionInputRecorder({ extensions, now });
  const failures: Error[] = [];
  const check = (name: string, run: (directory: string) => void): void => {
    try {
      const directory = path.join(root, name.replace(/\W+/g, "-"));
      fs.mkdirSync(directory);
      run(directory);
    } catch (cause) {
      failures.push(new Error(name, { cause }));
    }
  };
  const imports = (map: object): Record<string, string> => ({
    "package.json": JSON.stringify({ imports: map }),
  });
  const pkg = (manifest: object): string => JSON.stringify(manifest);

  // 1. One request each.
  const rows: Record<string, Row> = {
    "a map without the request": {
      files: imports({ "#other": "./other.cjs" }),
      request: "#dep",
      read: ["package.json"],
      unread: ["other.cjs"],
    },
    "every condition of a map": {
      files: imports({ "#dep": ["./one.cjs", { node: "./two.cjs" }] }),
      request: "#dep",
      read: ["one.cjs", "two.cjs"],
    },
    "a pattern beside the exact key": {
      files: imports({ "#*": "./any/*.cjs", "#dep": "./dep.cjs" }),
      request: "#dep",
      read: ["any/dep.cjs", "dep.cjs"],
    },
    "a pattern with a suffix": {
      files: imports({ "#lib/*.cjs": "./src/*.cjs" }),
      request: "#lib/a/b.cjs",
      read: ["src/a/b.cjs"],
    },
    "a pattern with another suffix": {
      files: imports({ "#lib/*.cjs": "./src/*.cjs" }),
      request: "#lib/long.js",
      read: ["package.json"],
      unread: ["src/lon.cjs"],
    },
    "a request shorter than the pattern": {
      files: imports({ "#ab*ba": "./src/*.cjs" }),
      request: "#aba",
      unread: ["src/.cjs"],
    },
    "a key with two stars": {
      files: imports({ "#x/*/*": "./src/*.cjs" }),
      request: "#x/1/*",
      unread: ["src/1.cjs"],
    },
    "a main without its extension": {
      files: {
        "pkg/lib.cjs": "",
        "pkg/package.json": pkg({ main: "lib", module: "esm" }),
      },
      request: "./pkg",
      chosen: "pkg/lib.cjs",
      read: ["pkg/lib", "pkg/lib.cjs", "pkg/package.json"],
      unread: ["pkg.mts", "pkg/esm", "pkg/index.cjs"],
    },
    "a main that is a directory": {
      files: {
        "pkg/lib/index.cjs": "",
        "pkg/package.json": pkg({ main: "lib" }),
      },
      request: "./pkg",
      chosen: "pkg/lib/index.cjs",
      read: ["pkg/lib", "pkg/lib/index.cjs"],
      unread: ["pkg.mts", "pkg/index.cjs"],
    },
    "a main that is gone": {
      files: {
        "pkg/index.cjs": "",
        "pkg/package.json": pkg({ main: "gone" }),
      },
      request: "./pkg",
      chosen: "pkg/index.cjs",
      read: ["pkg/gone", "pkg/gone.cjs", "pkg/index.cjs"],
      unread: ["pkg.mts"],
    },
    "exports that are null": {
      files: {
        "node_modules/pkg/main.cjs": "",
        "node_modules/pkg/package.json": pkg({
          exports: null,
          main: "main.cjs",
        }),
      },
      request: "pkg",
      chosen: "node_modules/pkg/main.cjs",
      read: ["node_modules/pkg/main.cjs"],
      unread: ["node_modules/pkg.mts"],
    },
    "a path with a query": {
      files: { "data.cjs": "" },
      request: "./data.cjs?raw",
      chosen: "data.cjs",
      read: ["data.cjs"],
    },
    "a path with a fragment": {
      files: { "data.cjs": "" },
      request: "./data.cjs#part",
      chosen: "data.cjs",
      read: ["data.cjs"],
    },
    "a file URL": {
      files: { "data.cjs": "" },
      request: "<root>/data.cjs?raw",
      chosen: "data.cjs",
      read: ["data.cjs", "package.json"],
      unread: ["data.cjs.mts"],
    },
    "a TypeScript importer": {
      files: { "a.js": "" },
      from: "entry.mts",
      request: "./a.js",
      chosen: "a.js",
      read: ["a.js", "a.ts", "a.tsx"],
    },
    "a JavaScript importer": {
      files: { "a.js": "" },
      from: "entry.mjs",
      request: "./a.js",
      chosen: "a.js",
      read: ["a.js"],
      unread: ["a.ts"],
    },
    "a path that names nothing": {
      files: { "dir/package.json": pkg({ module: "esm" }) },
      request: "./dir",
      read: ["dir.cts", "dir.json", "dir.mts", "dir/esm", "dir/index.mts"],
    },
    // Node finds none, and in which order the ttsx hooks look is their own.
    "a path only the ttsx hooks serve": {
      files: { "gone.mts": "" },
      request: "./gone",
      chosen: "gone.mts",
      read: ["gone.ts", "gone.mts", "gone.cts", "gone.json"],
    },
    "a file the resolver refused": {
      files: { "data.cjs": "" },
      request: "./data",
      read: ["data.cjs", "data.mts"],
    },
    "a path a resolver mapped": {
      files: { "data.cjs": "", "other/real.cjs": "" },
      request: "./data",
      chosen: "other/real.cjs",
      read: ["data.mts", "other/real.cjs"],
    },
    "a package a resolver mapped": {
      files: {
        "node_modules/pkg/index.cjs": "",
        "node_modules/pkg/package.json": "{}",
        "other/real.cjs": "",
      },
      request: "pkg",
      chosen: "other/real.cjs",
      read: ["node_modules/pkg.mts", "other/real.cjs"],
    },
    "a package a resolver left alone": {
      files: {
        "node_modules/pkg/index.cjs": "",
        "node_modules/pkg/package.json": "{}",
      },
      request: "pkg",
      chosen: "node_modules/pkg/index.cjs",
      read: ["node_modules/pkg/index.cjs"],
      unread: ["node_modules/pkg.mts"],
    },
  };
  for (const [name, row] of Object.entries(rows))
    check(name, (directory) => {
      const from = row.from ?? "entry.cjs";
      TestProject.writeFiles(directory, {
        "package.json": "{}",
        [from]: "",
        ...row.files,
      });
      const recorder = open();
      const token = recorder.beginResolution(
        row.request.replace("<root>", pathToFileURL(directory).href),
        path.join(directory, from),
      );
      recorder.endResolution(
        token,
        row.chosen === undefined
          ? undefined
          : path.join(directory, ...row.chosen.split("/")),
      );
      const inputs = new Set(recorder.finish().inputs);
      const known = (file: string): boolean =>
        inputs.has(path.join(directory, ...file.split("/")));
      assert.deepEqual(
        {
          read: (row.read ?? []).filter((file) => !known(file)),
          unread: (row.unread ?? []).filter(known),
        },
        { read: [], unread: [] },
      );
    });

  const junction = process.platform === "win32" ? "junction" : "dir";
  check("a linked package that exports its entry", (directory) => {
    TestProject.writeFiles(directory, {
      "app/entry.cjs": "",
      "store/pkg/index.cjs": "",
      "store/pkg/package.json": pkg({ exports: { ".": "./index.cjs" } }),
    });
    const link = path.join(directory, "app", "node_modules", "pkg");
    fs.mkdirSync(path.dirname(link));
    fs.symlinkSync(path.join(directory, "store", "pkg"), link, junction);
    const recorder = open();
    recorder.endResolution(
      recorder.beginResolution("pkg", path.join(directory, "app", "entry.cjs")),
      path.join(directory, "store", "pkg", "index.cjs"),
    );
    const { inputs } = recorder.finish();
    assert.ok(inputs.includes(link));
    assert.ok(!inputs.includes(`${link}.mts`), "the map answered");
  });
  check("a link above the package", (directory) => {
    TestProject.writeFiles(directory, {
      "real/app/a.cjs": "",
      "real/app/entry.cjs": "",
      "real/app/package.json": "{}",
    });
    const link = path.join(directory, "linked");
    fs.symlinkSync(path.join(directory, "real"), link, junction);
    const recorder = open();
    recorder.endResolution(
      recorder.beginResolution("./a.cjs", path.join(link, "app", "entry.cjs")),
      path.join(link, "app", "a.cjs"),
    );
    const { hashes, inputs, realpaths } = recorder.finish();
    assert.ok(inputs.includes(link), "another target is another file");
    assert.equal(realpaths[link], path.join(directory, "real"));
    // The Go plugins compare a directory with this digest, which the strip case
    // TestConfigEvaluationsStandWhileTheirInputsDo holds as well.
    assert.equal(
      hashes[link],
      "fd0fa85627c31fbf7205edf2a65a517a63bc9e66d7907804e0c613cf5b691cb1",
    );
  });

  // Requests that name no file.
  check("no file", (directory) => {
    const importer = path.join(directory, "entry.cjs");
    for (const [request, parent] of [
      ["data:text/javascript,1", importer],
      ["https://example.com/a.js", importer],
      ["node:fs", importer],
      ["file:///a%2Fb.cjs", importer],
      ["./a.cjs", undefined],
      ["pkg", undefined],
      ["@scope", importer],
      ["@scope//pkg", importer],
    ] as const) {
      const recorder = open();
      recorder.endResolution(
        recorder.beginResolution(request, parent),
        undefined,
      );
      assert.deepEqual(recorder.finish(), {
        complete: true,
        hashes: {},
        inputs: [],
        realpaths: {},
      });
    }
  });

  // 2. What is read after the choice proves only what did not move. The clock
  // stands where all that is written so far is just old enough to show a change,
  // and all that is written from here on is not.
  const settle = (): bigint => nextFilesystemTick() + 20_000_000n;
  for (const moves of [false, true])
    check(`a spelling beside a mapped path ${moves}`, (directory) => {
      TestProject.writeFiles(directory, {
        "app/data.cjs": "",
        "app/entry.cjs": "",
        "other/real.cjs": "",
      });
      const begun = settle();
      const recorder = open(() => begun);
      const app = path.join(directory, "app");
      const token = recorder.beginResolution(
        "./data",
        path.join(app, "entry.cjs"),
      );
      const later = path.join(app, "data.mts");
      if (moves) fs.writeFileSync(later, "");
      recorder.endResolution(token, path.join(directory, "other", "real.cjs"));
      const { hashes, inputs } = recorder.finish();
      assert.ok(inputs.includes(later));
      assert.equal(hashes[later], moves ? undefined : null);
    });

  // What was read before the choice stands beside any other entry.
  check("an unrelated entry", (directory) => {
    TestProject.writeFiles(directory, {
      "app/entry.cjs": "",
      "node_modules/pkg/index.cjs": "",
      "node_modules/pkg/package.json": "{}",
    });
    const recorder = open();
    const found = path.join(directory, "node_modules", "pkg");
    const nearer = path.join(directory, "app", "node_modules", "pkg");
    recorder.endResolution(
      recorder.beginResolution("pkg", path.join(directory, "app", "entry.cjs")),
      path.join(found, "index.cjs"),
    );
    TestProject.writeFiles(directory, {
      "app/unrelated.txt": "",
      "node_modules/pkg/unrelated.txt": "",
    });
    const beside = recorder.finish().hashes;
    assert.equal(beside[nearer], null, "still absent");
    assert.equal(typeof beside[found], "string", "still a directory");
    fs.mkdirSync(nearer, { recursive: true });
    assert.equal(recorder.finish().hashes[nearer], undefined, "it arrived");
  });

  // An answer is proven when the state the recorder read gives it and nothing
  // else could have been there for a moment. Entries that appear beside what was
  // read cost no proof unless the answer needs an explanation.
  const manifestPasses =
    (manifest: object) =>
    (found: string): void => {
      const file = path.join(found, "package.json");
      fs.writeFileSync(file, pkg(manifest));
      fs.rmSync(file);
    };
  const away = (found: string): void => {
    fs.renameSync(found, `${found}-away`);
    fs.renameSync(`${found}-away`, found);
  };
  const beside = (found: string): void =>
    fs.writeFileSync(path.join(path.dirname(found), "unrelated.txt"), "");
  const within = (found: string): void =>
    fs.writeFileSync(path.join(found, "unrelated.txt"), "");
  // Entries in the package and beside it move all that a rename of it moves.
  const both = (found: string): void => {
    beside(found);
    within(found);
  };
  const swapped = (found: string): void => {
    const twin = path.join(found, "..", "twin");
    fs.renameSync(found, `${found}-away`);
    fs.renameSync(twin, found);
    fs.renameSync(found, twin);
    fs.renameSync(`${found}-away`, found);
  };
  const choice = {
    exports: { import: "./other.cjs", default: "./index.cjs" },
  };
  const passing: Record<
    string,
    {
      /** Whether an earlier importer resolved the package. */
      again?: boolean;
      /** What happens between the earlier request and this one. */
      before?: (found: string) => void;
      chosen?: string;
      /** The code of the failure, when nothing was chosen. */
      code?: string;
      /** The conditions the resolver has, when it tells them. */
      conditions?: string[];
      /** The text the chosen file is loaded with, when it is loaded. */
      loads?: string;
      manifest?: object;
      /** What happens while the request runs. */
      passes?: (found: string) => void;
      /** The file asked for its proof, the manifest by default. */
      proves?: string;
      request?: string;
      /** Whether that file of the requested package stays proven. */
      stands: boolean;
      /** Whether the fixtures are too new to show a change. */
      young?: boolean;
    }
  > = {
    "a package that was away": {
      code: "MODULE_NOT_FOUND",
      passes: away,
      stands: false,
    },
    "an exporting package that was away for the second importer": {
      again: true,
      code: "MODULE_NOT_FOUND",
      manifest: { exports: "./index.cjs" },
      passes: away,
      stands: false,
    },
    "another package in its place for a moment": {
      chosen: "index.cjs",
      manifest: { exports: "./index.cjs" },
      passes: swapped,
      stands: false,
    },
    "a map that refused": {
      code: "ERR_PACKAGE_PATH_NOT_EXPORTED",
      passes: manifestPasses({ exports: {} }),
      stands: false,
    },
    "a main for the second importer": {
      again: true,
      chosen: "other.cjs",
      passes: manifestPasses({ main: "other.cjs" }),
      stands: false,
    },
    "a package that was never there": {
      code: "MODULE_NOT_FOUND",
      passes: beside,
      request: "gone",
      stands: true,
    },
    "a failure nothing explains": {
      passes: beside,
      request: "gone",
      stands: false,
    },
    "a failure nothing explains after an entry": {
      again: true,
      before: within,
      stands: true,
    },
    "a map whose conditions refuse": {
      code: "ERR_PACKAGE_PATH_NOT_EXPORTED",
      manifest: { exports: { unknown: "./index.cjs" } },
      passes: beside,
      stands: true,
    },
    "an entry beside the package": {
      chosen: "index.cjs",
      passes: beside,
      stands: true,
    },
    "an entry in the package": {
      chosen: "index.cjs",
      passes: within,
      stands: true,
    },
    // The stamps decide nothing now. The answer does, when it is the only one the
    // recorded state gives.
    "an entry in the package and one beside it": {
      chosen: "index.cjs",
      passes: both,
      stands: true,
    },
    "both entries and an answer of another state": {
      chosen: "other.cjs",
      passes: both,
      stands: false,
    },
    "both entries and a package that is not there": {
      code: "MODULE_NOT_FOUND",
      passes: both,
      stands: false,
    },
    "both entries and the target of a map": {
      chosen: "index.cjs",
      conditions: ["require"],
      manifest: choice,
      passes: both,
      stands: true,
    },
    "both entries and the target of another condition": {
      chosen: "index.cjs",
      conditions: ["import"],
      manifest: choice,
      passes: both,
      stands: false,
    },
    "both entries and a map without known conditions": {
      chosen: "index.cjs",
      manifest: choice,
      passes: both,
      stands: false,
    },
    "both entries and the longest pattern of a map": {
      chosen: "index.cjs",
      conditions: ["require"],
      manifest: {
        exports: { "./*": "./*.cjs", "./in*": { default: "./in*.cjs" } },
      },
      passes: both,
      request: "pkg/index",
      stands: true,
    },
    // Node takes the first item of a list that can be a target, there or not.
    "both entries and the first target of a list": {
      chosen: "index.cjs",
      conditions: ["require"],
      manifest: {
        exports: [
          "index.cjs",
          null,
          { import: "./other.cjs" },
          "./index.cjs",
          "./other.cjs",
        ],
      },
      passes: both,
      stands: true,
    },
    "both entries and a later target of a list": {
      chosen: "other.cjs",
      conditions: ["require"],
      manifest: { exports: ["./index.cjs", "./other.cjs"] },
      passes: both,
      stands: false,
    },
    "both entries and a list with a relative segment": {
      chosen: "index.cjs",
      conditions: ["require"],
      manifest: { exports: ["./lib/../index.cjs", "./index.cjs"] },
      passes: both,
      stands: false,
    },
    "both entries and the text of the file": {
      chosen: "index.cjs",
      loads: "",
      passes: both,
      proves: "index.cjs",
      stands: true,
    },
    "both entries and another text": {
      chosen: "index.cjs",
      loads: "// twin",
      passes: both,
      proves: "index.cjs",
      stands: false,
    },
    "both entries and a file nobody saw loaded": {
      chosen: "index.cjs",
      passes: both,
      proves: "index.cjs",
      stands: false,
    },
    "another package hidden by entries, and its text": {
      chosen: "index.cjs",
      loads: "// twin",
      passes: (found) => {
        swapped(found);
        both(found);
      },
      proves: "index.cjs",
      stands: false,
    },
    // Nothing of the other package was read, whatever the stamps would show.
    "another package hidden by entries, and nothing of it": {
      chosen: "index.cjs",
      loads: "",
      passes: (found) => {
        swapped(found);
        both(found);
      },
      proves: "index.cjs",
      stands: true,
    },
    // A package that was away gives no other answer than a failure. Without one
    // the program saw what is recorded.
    "a package hidden by entries that was away unasked": {
      chosen: "index.cjs",
      loads: "",
      passes: (found) => {
        away(found);
        both(found);
      },
      proves: "index.cjs",
      stands: true,
    },
    "a package hidden by entries that was away when asked again": {
      again: true,
      code: "MODULE_NOT_FOUND",
      passes: (found) => {
        away(found);
        both(found);
      },
      proves: "index.cjs",
      stands: false,
    },
    "folders written just now": {
      chosen: "index.cjs",
      stands: true,
      young: true,
    },
    "a manifest written just now": {
      chosen: "index.cjs",
      manifest: {},
      stands: false,
      young: true,
    },
  };
  for (const [name, row] of Object.entries(passing))
    check(name, (directory) => {
      TestProject.writeFiles(directory, {
        "entry.cjs": "",
        "node_modules/pkg/index.cjs": "",
        "node_modules/pkg/other.cjs": "",
        "node_modules/twin/index.cjs": "",
        ...(row.manifest && {
          "node_modules/pkg/package.json": pkg(row.manifest),
          "node_modules/twin/package.json": pkg(row.manifest),
        }),
      });
      let clock = row.young ? 1n : settle();
      const importer = path.join(directory, "entry.cjs");
      const found = path.join(directory, "node_modules", "pkg");
      const request = row.request ?? "pkg";
      const recorder = open(() => clock);
      if (row.again)
        recorder.endResolution(
          recorder.beginResolution(request, importer),
          path.join(found, "index.cjs"),
        );
      if (row.before) {
        row.before(found);
        clock = settle();
      }
      const token = recorder.beginResolution(request, importer, row.conditions);
      row.passes?.(found);
      if (row.chosen !== undefined)
        recorder.endResolution(token, path.join(found, row.chosen));
      else
        recorder.endResolution(
          token,
          undefined,
          Object.assign(new Error("refused"), { code: row.code }),
        );
      if (row.loads !== undefined)
        recorder.endLoad(recorder.beginLoad(path.join(found, row.chosen!)), {
          result: { format: "commonjs", source: row.loads },
        });
      const asked = path.join(
        found,
        "..",
        request.split("/")[0]!,
        row.proves ?? "package.json",
      );
      const { hashes, inputs } = recorder.finish();
      assert.ok(inputs.includes(asked));
      assert.equal(Object.hasOwn(hashes, asked), row.stands);
      if (row.stands)
        assert.equal(
          typeof hashes[asked],
          row.manifest || row.proves ? "string" : "object",
          "present or null",
        );
    });

  // A caller that reads the content again itself asks for the moves alone, and
  // one that learns of a file late says since when it can have been read.
  check("a caller of its own", (directory) => {
    TestProject.writeFiles(directory, {
      "entry.cjs": "",
      "node_modules/pkg/index.cjs": "",
      "node_modules/pkg/package.json": "{}",
      "package.json": "{}",
    });
    settle();
    const found = path.join(directory, "node_modules", "pkg");
    const file = path.join(found, "index.cjs");
    const recorder = open();
    recorder.endResolution(
      recorder.beginResolution("pkg", path.join(directory, "entry.cjs")),
      file,
    );
    recorder.takeInputs();
    beside(found);
    recorder.verify();
    assert.deepEqual(recorder.takeInputs(), [], "another program's entry");
    away(found);
    recorder.verify();
    assert.ok(
      recorder
        .takeInputs()
        .some(({ resolved, unstable }) => resolved === file && unstable),
    );
    for (const [since, proven] of [
      [1, false],
      [4_000_000_000_000, true],
    ] as const) {
      const late = open();
      late.recordFile(file, since);
      assert.equal(Object.hasOwn(late.finish().hashes, file), proven);
    }
  });

  // 3. The base of a selected file.
  check("bases", (directory) => {
    TestProject.writeFiles(directory, {
      "a.cjs": "",
      "ab.cjs": "",
      "dir/..name.cjs": "",
      "dir/deep/x.cjs": "",
      "dir2/x.cjs": "",
    });
    for (const [base, selected, expected] of [
      ["a", "a.cjs", true],
      ["a", "ab.cjs", false],
      ["a.cjs", "ab.cjs", false],
      ["dir", "dir/..name.cjs", true],
      ["dir", "dir/deep/x.cjs", true],
      ["dir", "dir2/x.cjs", false],
      ["dir/deep", "dir/..name.cjs", false],
      ["gone", "a.cjs", false],
      ["dir", undefined, false],
    ] as const)
      assert.equal(
        recording.moduleResolutionBaseSelects(
          path.join(directory, base),
          selected && path.join(directory, selected),
          extensions,
        ),
        expected,
        `${base} of ${selected}`,
      );
  });

  // 4. The hooks of a runtime.
  check("hooks", (directory) => {
    TestProject.writeFiles(directory, { "a.cjs": "", "entry.cjs": "" });
    const file = path.join(directory, "a.cjs");
    const parentURL = pathToFileURL(path.join(directory, "entry.cjs")).href;
    const refused = (): never => {
      throw new Error("no hooks");
    };
    for (const host of [{}, { registerHooks: refused }]) {
      assert.equal(recording.requireResolveConsultsHooks(host), false);
      const recorder = open();
      recording.observeResolutions(recorder, host);
      assert.equal(recorder.finish().complete, false);
    }
    const installed: { hooks: Hooks; removed: boolean }[] = [];
    const host = {
      registerHooks: (hooks: Hooks) => {
        const entry = { hooks, removed: false };
        installed.push(entry);
        return { deregister: () => void (entry.removed = true) };
      },
    };
    const recorder = open();
    const { endResolution } = recorder;
    const errors: unknown[] = [];
    recorder.endResolution = (token, resolved, error) => {
      errors.push(error);
      endResolution(token, resolved, error);
    };
    recording.observeResolutions(recorder, host);
    assert.deepEqual(
      installed.map(({ removed }) => removed),
      [true, false, true],
      "the probes go, the observer stays",
    );
    const resolve = (specifier: string, next: Parameters<Resolve>[2]) =>
      installed[1]!.hooks.resolve!(
        specifier,
        { conditions: [], importAttributes: {}, parentURL },
        next,
      );
    const answer = { shortCircuit: true, url: pathToFileURL(file).href };
    assert.equal(
      resolve("./a.cjs", () => answer),
      answer,
    );
    const missing = new Error("not found");
    assert.throws(
      () =>
        resolve("./b.cjs", () => {
          throw missing;
        }),
      (error) => error === missing,
    );
    assert.equal(errors.length, 2);
    assert.equal(errors[0], undefined);
    assert.equal(errors[1], missing, "it tells whether it is explained");
    const { complete, hashes } = recorder.finish();
    assert.equal(complete, false, "this host never asked or counted");
    assert.equal(typeof hashes[file], "string");
    assert.equal(hashes[path.join(directory, "b.cjs")], null);

    // The running Node decides for itself, as a hook of this case finds out, and
    // keeps no probe. Only a runtime that asks leaves a complete record.
    let asked = false;
    const own = Module.registerHooks({
      resolve: (specifier, context, next) => {
        if (specifier !== "./asked.cjs") return next(specifier, context);
        asked = true;
        return answer;
      },
    });
    try {
      createRequire(file).resolve("./asked.cjs");
    } catch {
      assert.equal(asked, false);
    } finally {
      own.deregister();
    }
    assert.equal(recording.requireResolveConsultsHooks(), asked);
    const observed = open();
    const observers = observeHere(observed);
    assert.equal(observers.size, 1, "the observer stays");
    for (const remove of observers) remove();
    assert.equal(observed.finish().complete, asked);
    assert.throws(() =>
      createRequire(file).resolve(
        `./.ttsc-require-resolve-probe-${process.pid}`,
      ),
    );
  });

  // 5. What only the load shows. The format of a file is what the manifests of
  // its scope gave the loader, and the recorded ones have to give it as well.
  const typed = (type: string) => ({ type });
  const formats: Record<
    string,
    {
      /** The format the resolver gave the load. */
      format?: string;
      /** The manifest beside the file. */
      manifest?: object;
      /** What happens while the file is resolved and loaded. */
      passes?: (found: string) => void;
      /** The format the file ran in. */
      ran: string;
      stands: boolean;
    }
  > = {
    "a module by its manifest": {
      format: "module",
      manifest: typed("module"),
      ran: "module",
      stands: true,
    },
    "a script by its manifest": {
      format: "commonjs",
      manifest: typed("commonjs"),
      ran: "commonjs",
      stands: true,
    },
    "a script without a manifest": { ran: "commonjs", stands: true },
    "a module by its syntax": { ran: "module", stands: true },
    "a module by its syntax beside a manifest": {
      manifest: {},
      ran: "module",
      stands: true,
    },
    "a script while an entry arrives": {
      passes: within,
      ran: "commonjs",
      stands: true,
    },
    "a module by its manifest while entries arrive": {
      format: "module",
      manifest: typed("module"),
      passes: both,
      ran: "module",
      stands: true,
    },
    "a script a manifest calls a module": {
      format: "commonjs",
      manifest: typed("module"),
      ran: "commonjs",
      stands: false,
    },
    "a module a manifest calls a script": {
      format: "module",
      manifest: typed("commonjs"),
      ran: "module",
      stands: false,
    },
    "a module by a manifest that passed": {
      format: "module",
      passes: manifestPasses(typed("module")),
      ran: "module",
      stands: false,
    },
    "a module by a manifest the resolver did not tell": {
      passes: manifestPasses(typed("module")),
      ran: "module",
      stands: false,
    },
  };
  for (const [name, row] of Object.entries(formats))
    check(name, (directory) => {
      TestProject.writeFiles(directory, {
        "entry.cjs": "",
        "node_modules/pkg/index.js": "",
        "package.json": "{}",
        ...(row.manifest && {
          "node_modules/pkg/package.json": pkg(row.manifest),
        }),
      });
      const begun = settle();
      const recorder = open(() => begun);
      const [hooks] = observeApart(recorder);
      const found = path.join(directory, "node_modules", "pkg");
      const url = pathToFileURL(path.join(found, "index.js")).href;
      hooks!.resolve!(
        "pkg",
        {
          conditions: ["require"],
          importAttributes: {},
          parentURL: pathToFileURL(path.join(directory, "entry.cjs")).href,
        },
        () => ({ url }),
      );
      const result = { format: row.ran, source: "" };
      const next = (() => {
        row.passes?.(found);
        return result;
      }) as unknown as Parameters<Load>[2];
      const context = { conditions: [], format: row.format } as unknown;
      // A recorder without the step proves what the resolution alone shows.
      const given = hooks!.load
        ? hooks!.load(url, context as Parameters<Load>[1], next)
        : next(url);
      assert.equal(given, result);
      const manifest = path.join(found, "package.json");
      const { hashes, inputs } = recorder.finish();
      assert.ok(inputs.includes(manifest));
      assert.equal(Object.hasOwn(hashes, manifest), row.stands);
    });

  check("a file only the load names", (directory) => {
    TestProject.writeFiles(directory, { "a.cjs": "", "package.json": "{}" });
    const file = path.join(directory, "a.cjs");
    const url = pathToFileURL(file).href;
    const recorder = open();
    const [hooks] = observeApart(recorder);
    const context = { conditions: [] } as unknown as Parameters<Load>[1];
    const refusal = new Error("not loaded");
    assert.throws(
      () =>
        hooks!.load!(url, context, () => {
          throw refusal;
        }),
      (error) => error === refusal,
    );
    hooks!.load!("node:fs", context, () => ({ format: "builtin" }));
    const { hashes, inputs } = recorder.finish();
    assert.equal(typeof hashes[file], "string");
    assert.deepEqual(inputs, [file, path.join(directory, "package.json")]);
  });

  // A program can put its own hooks in front of the recorder's.
  const answers: Record<string, (file: string) => Hooks> = {
    resolve: (file) => ({
      resolve: (specifier, context, next) =>
        specifier === "./a.cjs"
          ? { shortCircuit: true, url: pathToFileURL(file).href }
          : next(specifier, context),
    }),
    load: (file) => ({
      load: (url, context, next) =>
        url === pathToFileURL(file).href
          ? { format: "commonjs", shortCircuit: true, source: "" }
          : next(url, context),
    }),
  };
  for (const [step, hooks] of [
    ["none", undefined],
    ["loader", undefined],
    ["resolve", answers.resolve],
    ["load", answers.load],
  ] as const)
    for (const removed of hooks === undefined ? [true] : [false, true])
      check(`a program with a hook ${step} ${removed}`, (directory) => {
        TestProject.writeFiles(directory, {
          "a.cjs": "",
          "b.cjs": "",
          "entry.cjs": "",
        });
        // A hook the loader needs for a moment belongs to no program.
        const below =
          step === "loader"
            ? Module.registerHooks({
                resolve: (specifier, context, next) => {
                  Module.registerHooks({}).deregister();
                  return next(specifier, context);
                },
              })
            : undefined;
        const recorder = open();
        const observers = observeHere(recorder);
        const own =
          hooks && Module.registerHooks(hooks(path.join(directory, "b.cjs")));
        try {
          createRequire(path.join(directory, "entry.cjs"))("./a.cjs");
          if (removed) own?.deregister();
          assert.equal(
            recorder.finish().complete,
            hooks === undefined && recording.requireResolveConsultsHooks(),
          );
        } finally {
          own?.deregister();
          for (const remove of observers) remove();
          below?.deregister();
        }
      });
  if (failures.length !== 0)
    throw new AggregateError(failures, "Resolution inputs");
}

/** Install the recorder's hooks on a host that only keeps those that observe. */
function observeApart(
  recorder: createResolutionInputRecorder.Recorder,
): Hooks[] {
  const kept: Hooks[] = [];
  recording.observeResolutions(recorder, {
    registerHooks: (hooks) => {
      kept.push(hooks);
      return { deregister: () => void kept.splice(kept.indexOf(hooks), 1) };
    },
  });
  return kept;
}

/** Install the recorder's hooks in this process, and return how each goes. */
function observeHere(
  recorder: createResolutionInputRecorder.Recorder,
): Set<() => void> {
  const removals = new Set<() => void>();
  recording.observeResolutions(recorder, {
    registerHooks: (hooks) => {
      const handle = Module.registerHooks(hooks);
      const remove = handle.deregister.bind(handle);
      removals.add(remove);
      // Node freezes its handle. The copy carries the number of the hook.
      return {
        ...handle,
        deregister: () => {
          removals.delete(remove);
          remove();
        },
      };
    },
  });
  return removals;
}
