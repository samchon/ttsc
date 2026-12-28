import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { readProjectConfig } from "../../../../../packages/ttsc/src/compiler/internal/project/readProjectConfig";
import type { LSPLaunchEdges } from "../../../../../packages/ttsc/src/launcher/internal/ttscserver/LSPLaunchEdges";
import { runTtscserver } from "../../../../../packages/ttsc/src/launcher/internal/ttscserver/runTtscserver";
import { hashHostInputPaths } from "../../../../../packages/ttsc/src/plugin/internal/load/hashHostInputPaths";
import { realpathHostInputPaths } from "../../../../../packages/ttsc/src/plugin/internal/load/realpathHostInputPaths";
import { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentWitness";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { waitPastFileTimeSlack } from "../../internal/waitPastFileTimeSlack";

/** The files of one row, below its own directory. */
type Place = (...segments: string[]) => string;

type Row = {
  /** What happens while the plugin sources are asked for their state. */
  asked?: (at: Place, ordinal: number) => void;
  /** What selecting the compiler reads, and what happens meanwhile. */
  compiler?: (at: Place, load: number, read: (file: string) => void) => void;
  /** What the manifest holds beside its kinds of selection inputs. */
  handed?: (at: Place, inputs: Record<string, any>) => void;
  /** The number of loads the launch takes. */
  loads: number;
  /** What a load reports beside its plugins. */
  loaded?: (at: Place, load: number) => Record<string, unknown>;
  /** What the native host makes of the arguments. */
  launch?: (at: Place) => Record<string, unknown>;
  /** The loads whose proven inputs moved, which only another load confirms. */
  moved?: readonly number[];
  name: string;
  /** What happens during a load, before a host is asked. */
  move?: (at: Place, load: number) => void;
  /** What differs in the plugin of a load. */
  plugin?: (load: number) => Record<string, unknown>;
  /** Whether the project has a plugin at all; it has by default. */
  plugins?: false;
  /** What the plugin's host reports as project inputs in a load. */
  reported?: (at: Place, load: number) => Record<string, unknown>;
  /** The kinds of selection inputs the session is handed. */
  selected?: readonly string[];
};

/**
 * Verifies when a language-server launch loads its plugins again: what its
 * hosts report decides whether one load stood, and every part of two reports
 * decides whether the second repeats the first.
 *
 * 1. A reload directory, a reload file and a host input without a digest or a
 *    target that move during the load cost a second one; an entry a host does
 *    not count, a deferred input and a proven input do not.
 * 2. When a second load is needed anyway, a report or a plugin that differs in any
 *    one part starts over, and one that lists the same in another order does
 *    not. A reload file edited after the second report starts over too, and so
 *    does an input that moved during the second load (samchon/ttsc#2883). One
 *    that no load proves is accepted while it stands.
 * 3. A config the caller named in another folder is judged from that folder, in
 *    the first attempt and in a later one. A config nobody named that is
 *    missing, or lacks its base, starts without plugins and hands over the
 *    files that would make it readable. One created while its absence is
 *    recorded is read after all.
 * 4. Plugin sources alone, external inputs alone and descriptors alone are each
 *    handed to the session of a project without plugins. So are the installed
 *    files of the compiler and the places without one, but not the manifests
 *    that declare it. A compiler replaced during its selection is selected
 *    again.
 *
 * @evidence contracts/testing.md#behavioral-verification The real launcher, witness and capture run over real files; the number of loads, the exit code and the manifest are observed.
 * @evidence contracts/testing.md#independent-expectations The loads of each row follow from the acceptance rule: one when all stood, two when the second repeats the first, four when the second attempt has to confirm too.
 * @evidence contracts/testing.md#distinguishing-cases Each part of a report, of a plugin and of the handed inputs has a row in which it alone differs, beside rows where nothing that counts differs.
 * @evidence contracts/testing.md#execution-ownership The unit owns its temporary projects; every program and the Go tool's answer are supplied, so no process starts.
 */
export async function test_ttscserver_launch_confirms_what_its_hosts_report(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttscserver-confirm-"),
  );
  const append = (file: string): void => fs.appendFileSync(file, "\n");
  /** What a load records of a file that did not move meanwhile. */
  const proven = (file: string): Record<string, unknown> => ({
    hostInputHashes: hashHostInputPaths([file]),
    hostInputRealpaths: realpathHostInputPaths([file]),
    hostInputs: [file],
  });
  /** The first load differs, and each attempt needs its second one. */
  const differing = (
    name: string,
    row: Omit<Row, "loads" | "moved" | "name">,
  ): Row => ({ ...row, loads: 4, moved: [1, 3], name: `another ${name}` });
  const reordered = (
    name: string,
    values: (at: Place) => readonly string[],
  ): Row => ({
    loads: 2,
    moved: [1],
    name: `${name} in another order`,
    reported: (at, load) => ({
      [name]: load === 1 ? [...values(at)].reverse() : values(at),
    }),
  });

  const rows: Row[] = [
    // 1.
    {
      loads: 1,
      name: "everything stood",
      loaded: (at) => ({ hostInputs: [at("app", "input.json")] }),
      reported: (at) => ({
        reloadDirectories: [at("app", "first")],
        reloadFiles: [at("app", "rules.json")],
      }),
    },
    {
      loads: 2,
      move: (at, load) =>
        load === 1 && fs.writeFileSync(at("app", "first", "added.ts"), ""),
      name: "reload directory moved",
      reported: (at) => ({ reloadDirectories: [at("app", "first")] }),
    },
    {
      loads: 1,
      move: (at, load) =>
        load === 1 && fs.writeFileSync(at("app", "unrelated.log"), ""),
      name: "project folder gained an entry that does not count",
      reported: (at) => ({
        reloadDirectories: [at("app")],
        reloadDirectoryEntries: { [at("app")]: ["rules.json"] },
      }),
    },
    {
      loads: 2,
      move: (at, load) => load === 1 && append(at("app", "rules.json")),
      name: "reload file moved",
      reported: (at) => ({ reloadFiles: [at("app", "rules.json")] }),
    },
    {
      loaded: (at) => ({ hostInputs: [at("app", "input.json")] }),
      loads: 2,
      move: (at, load) => load === 1 && append(at("app", "input.json")),
      name: "host input without a digest moved",
    },
    {
      loaded: (at) => ({
        deferredHostInputs: [at("app", "input.json")],
        hostInputs: [at("app", "input.json")],
      }),
      loads: 1,
      move: (at, load) => load === 1 && append(at("app", "input.json")),
      name: "deferred host input moved",
    },
    {
      loaded: (at) => proven(at("app", "input.json")),
      loads: 1,
      move: (at, load) =>
        load === 1 && fs.writeFileSync(at("app", "input.json"), "{}\n"),
      name: "proven host input written again",
    },
    {
      loaded: (at) => ({
        ...proven(at("app", "input.json")),
        hostInputRealpaths: {},
      }),
      loads: 2,
      move: (at, load) =>
        load === 1 && fs.writeFileSync(at("app", "input.json"), "{}\n"),
      name: "host input without a target written again",
    },
    // 2.
    { loads: 2, moved: [1], name: "a repeated selection" },
    {
      loaded: (at) => ({ hostInputs: [at("app", "input.json")] }),
      loads: 2,
      moved: [1],
      name: "an input that no load proves",
    },
    // A load leaves out the proof of what moved while it ran.
    ...[true, false].map(
      (before): Row => ({
        loaded: (at, load) =>
          load === 2 || !before
            ? { hostInputs: [at("app", "input.json")] }
            : proven(at("app", "input.json")),
        loads: 4,
        move: (at, load) => load === 2 && append(at("app", "input.json")),
        moved: [1, 3],
        name: `an input edited in the second load, ${before ? "" : "not "}proven before`,
      }),
    ),
    {
      loaded: (at, load) => ({
        ...proven(at("app", "linked", "entry.ts")),
        ...(load === 2 && { hostInputRealpaths: {} }),
      }),
      loads: 4,
      move: (at, load) => {
        if (load !== 2) return;
        fs.writeFileSync(at("app", "second", "entry.ts"), "");
        fs.unlinkSync(at("app", "linked"));
        fs.symlinkSync(at("app", "second"), at("app", "linked"), "junction");
      },
      moved: [1, 3],
      name: "an equal file under a link pointed elsewhere in the second load",
    },
    ...["files", "globs"].flatMap((name) => [
      differing(name, {
        reported: (_, load) => ({ [name]: load === 1 ? ["a"] : ["b"] }),
      }),
      reordered(name, () => ["a", "b"]),
    ]),
    differing("root", {
      reported: (at, load) => ({
        root: load === 1 ? at("app", "first") : at("app"),
      }),
    }),
    differing("reload directory", {
      reported: (at, load) => ({
        reloadDirectories: [at("app", load === 1 ? "first" : "second")],
      }),
    }),
    differing("state of a reload directory", {
      move: (at, load) =>
        load === 2 && fs.writeFileSync(at("app", "first", "added.ts"), ""),
      reported: (at) => ({ reloadDirectories: [at("app", "first")] }),
    }),
    differing("counted entry of a reload directory", {
      reported: (at, load) => ({
        reloadDirectories: [at("app", "first")],
        reloadDirectoryEntries: {
          [at("app", "first")]: [load === 1 ? "absent" : "missing"],
        },
      }),
    }),
    reordered("reloadDirectories", (at) => [
      at("app", "first"),
      at("app", "second"),
    ]),
    differing("reload file of the same content", {
      reported: (at, load) => ({
        reloadFiles: [at("app", load === 1 ? "rules.json" : "input.json")],
      }),
    }),
    differing("state of a reload file", {
      move: (at, load) => load === 2 && append(at("app", "rules.json")),
      reported: (at) => ({ reloadFiles: [at("app", "rules.json")] }),
    }),
    reordered("reloadFiles", (at) => [
      at("app", "input.json"),
      at("app", "rules.json"),
    ]),
    ...Object.entries({
      binary: "other-host",
      capabilities: { lsp: true, projectDiagnostics: true },
      config: { transform: "other" },
      contributors: ["other"],
      kind: "source",
      name: "other",
      source: "other",
      stage: "transform",
    }).map(([name, value]) =>
      differing(`${name} of the plugin`, {
        plugin: (load) => ({
          capabilities: { lsp: true },
          ...(load === 1 && { [name]: value }),
        }),
      }),
    ),
    differing("project", {
      loaded: (at, load) => {
        const project = readProjectConfig({ cwd: at("app") });
        return {
          project:
            load === 1
              ? {
                  ...project,
                  identity: {
                    ...project.identity,
                    pluginConfigOrigin: at("app", "first"),
                  },
                }
              : project,
        };
      },
    }),
    {
      asked: (at, ordinal) => ordinal === 1 && append(at("app", "rules.json")),
      loaded: (at) => ({ pluginSources: { [at("app", "first")]: "state" } }),
      loads: 4,
      moved: [1, 3],
      name: "a reload file edited after the second report",
      reported: (at) => ({ reloadFiles: [at("app", "rules.json")] }),
    },
    // 3.
    ...[1, 3].map(
      (last): Row => ({
        launch: (at) => ({
          tsconfig: at("other", "tsconfig.json"),
          tsconfigExplicit: true,
        }),
        loaded: (at) => ({ hostInputs: [at("other", "input.json")] }),
        loads: last,
        move: (at, load) =>
          load === last && fs.writeFileSync(at("other", "unrelated.log"), ""),
        moved: last === 3 ? [1] : [],
        name: `a config of another folder, judged at load ${last}`,
        plugin: (load) => ({
          name: load === 1 && last === 3 ? "before" : "after",
        }),
      }),
    ),
    {
      launch: (at) => ({ cwd: at("bare"), tsconfig: "absent.json" }),
      loads: 0,
      handed: (at, { descriptorFiles }) =>
        assert.match(
          descriptorFiles[at("bare")]["tsconfig.json"],
          /^[0-9a-f]{64}$/,
        ),
      name: "a missing config nobody named",
      selected: ["descriptorFiles"],
    },
    {
      launch: (at) => {
        fs.writeFileSync(
          at("bare", "tsconfig.json"),
          '{ "extends": "./base.json" }',
        );
        return { cwd: at("bare") };
      },
      loads: 0,
      handed: (at, { descriptorFiles }) =>
        assert.deepEqual(
          ["base.json", "tsconfig.json"].filter(
            (name) => descriptorFiles[at("bare")][name] === undefined,
          ),
          [],
        ),
      name: "a config without its base nobody named",
      selected: ["descriptorFiles"],
    },
    {
      launch: (at) => {
        fs.writeFileSync(
          at("bare", "tsconfig.json"),
          '{ "extends": "@absent/preset/base.json" }',
        );
        return { cwd: at("bare") };
      },
      loads: 0,
      handed: (at, { descriptorFiles }) =>
        assert.notEqual(
          descriptorFiles[at("bare", "node_modules", "@absent", "preset")]?.[
            "package.json"
          ],
          undefined,
        ),
      name: "a config whose preset is not installed nobody named",
      selected: ["descriptorFiles"],
    },
    {
      compiler: (at, load) =>
        load === 0 && fs.writeFileSync(at("bare", "tsconfig.json"), "{}\n"),
      launch: (at) => ({ cwd: at("bare") }),
      loads: 1,
      name: "a config created while its absence was recorded",
    },
    // 4.
    { loads: 1, name: "nothing to hand over", plugins: false, selected: [] },
    {
      loaded: (at) => ({ hostInputs: [at("app", "input.json")] }),
      loads: 1,
      name: "a descriptor alone",
      plugins: false,
      selected: ["descriptorFiles"],
    },
    {
      loaded: (at) => ({ pluginSources: { [at("app", "first")]: "state" } }),
      loads: 1,
      name: "a plugin source alone",
      plugins: false,
      selected: ["sourceFiles"],
    },
    {
      loaded: (at) => {
        const witness: PluginBuildEnvironmentWitness.Record = new Map();
        PluginBuildEnvironmentWitness.add(witness, at("app", "input.json"));
        return {
          workspaceInputs: PluginBuildEnvironmentWitness.watchInputs(
            [witness],
            at("app"),
          ),
        };
      },
      loads: 1,
      name: "an external input alone",
      plugins: false,
      selected: ["workspaceFiles"],
    },
    {
      compiler: (at, _, read) => {
        read(at("app", "package.json"));
        read(at("package.json"));
        read(at("app", "absent", "package.json"));
        read(at("app", "input.json"));
      },
      handed: (at, { compilerFiles }) =>
        assert.deepEqual(
          compilerFiles.map((file: Record<string, unknown>) => [
            Buffer.from(String(file.path), "base64").toString(),
            file.kind,
            file.mode === undefined,
            file.changed,
          ]),
          [
            [at("app", "absent", "package.json"), "stat", true, undefined],
            [at("app", "input.json"), "stat", false, undefined],
          ],
        ),
      loads: 1,
      name: "an installed compiler alone",
      plugins: false,
      selected: ["compilerFiles"],
    },
    {
      compiler: (at, _, read) => read(at("app", "package.json")),
      loads: 1,
      name: "a manifest that only declares the compiler",
      plugins: false,
      selected: [],
    },
    {
      compiler: (at, load, read) => {
        read(at("app", "input.json"));
        if (load === 1) append(at("app", "input.json"));
      },
      loads: 2,
      name: "a compiler replaced while it was selected",
    },
  ];
  const places = rows.map((_, index): Place => {
    const at: Place = (...segments) => path.join(root, `${index}`, ...segments);
    for (const directory of [
      "bare",
      "other",
      path.join("app", "first"),
      path.join("app", "second"),
    ])
      fs.mkdirSync(at(directory), { recursive: true });
    for (const project of ["app", "other"])
      for (const file of ["input.json", "rules.json", "tsconfig.json"])
        fs.writeFileSync(at(project, file), "{}\n");
    fs.writeFileSync(at("app", "first", "entry.ts"), "");
    fs.symlinkSync(at("app", "first"), at("app", "linked"), "junction");
    return at;
  });
  // File times keep a slack before the witness that follows them.
  await waitPastFileTimeSlack(root);

  const ledger = new TestFailureLedger();
  for (const [index, row] of rows.entries())
    ledger.row(row.name, () => {
      const { code, loads, manifest, stderr } = launch(row, places[index]!);
      assert.deepEqual([code, loads, stderr], [0, row.loads, ""]);
      if (row.selected !== undefined)
        assert.deepEqual(
          [
            "compilerFiles",
            "descriptorFiles",
            "sourceFiles",
            "workspaceFiles",
          ].filter(
            (kind) =>
              Object.keys(manifest?.selectionInputs?.[kind] ?? {}).length !== 0,
          ),
          row.selected,
        );
      row.handed?.(places[index]!, manifest!.selectionInputs);
      if (row.selected?.length === 0)
        assert.equal(manifest, undefined, "nothing is handed over");
    });
  ledger.throwIfFailed("launches misjudged what their hosts report");
}

/** Launch one row's session from its `app` folder. */
function launch(
  row: Row,
  at: Place,
): {
  code: number;
  loads: number;
  manifest?: Record<string, any>;
  stderr: string;
} {
  const config = at("app", "tsconfig.json");
  const ended = (stdout: string) => ({
    output: [],
    pid: 1,
    signal: null,
    status: 0,
    stderr: "",
    stdout,
  });
  let asked = 0;
  let loads = 0;
  let manifest: Record<string, any> | undefined;
  let stderr = "";
  const edges: LSPLaunchEdges = {
    binary: () => "server",
    env: {},
    helper: () => null,
    node: () => "node",
    plugins: () => {
      const load = ++loads;
      // Reported before anything moves, as a load reads its inputs first.
      const loaded = row.loaded?.(at, load);
      row.move?.(at, load);
      const moved = row.moved?.includes(load) === true;
      return {
        deferredHostInputs: [],
        hostInputRealpaths: {},
        nativePlugins:
          row.plugins === false
            ? []
            : [
                {
                  binary: "lint-host",
                  capabilities: { lsp: true, projectInputs: true },
                  config: { transform: "lint" },
                  contributors: [],
                  kind: "executable",
                  name: "lint",
                  source: "lint",
                  stage: "check",
                  ...row.plugin?.(load),
                },
              ],
        pluginSources: {},
        project: readProjectConfig({ cwd: at("app") }),
        ...loaded,
        hostInputHashes: {
          ...(loaded?.hostInputHashes as object | undefined),
          ...(moved && { [config]: "another state" }),
        },
        hostInputs: [
          ...((loaded?.hostInputs as string[] | undefined) ?? []),
          ...(moved ? [config] : []),
        ],
      } as unknown as ReturnType<LSPLaunchEdges["plugins"]>;
    },
    prepare: () => undefined,
    sourceHolds: () => {
      row.asked?.(at, ++asked);
      return true;
    },
    spawn: () =>
      ended(
        JSON.stringify({
          files: [],
          globs: [],
          root: at("app"),
          ...row.reported?.(at, loads),
        }),
      ),
    start: (_, args) => {
      if (args[0] === "--ttsc-resolve-launch")
        return ended(
          JSON.stringify({
            cwd: at("app"),
            lsp: true,
            tsconfig: "",
            tsconfigExplicit: false,
            tsgo: "",
            ...row.launch?.(at),
          }),
        );
      if (args[0] === "--lsp-plugins-file")
        manifest = JSON.parse(fs.readFileSync(args[1]!, "utf8"));
      return ended("");
    },
    stderr: { write: (text) => (stderr += String(text)) },
    stdout: { write: () => true },
    tsgo: (request) => {
      row.compiler?.(at, loads, (file) => request?.onCompilerInput?.(file));
      return {
        binary: "tsgo",
        packageJson: "",
        packageRoot: "",
        version: "custom",
      };
    },
  };
  const code = runTtscserver(["--stdio"], edges);
  return { code, loads, manifest, stderr };
}
