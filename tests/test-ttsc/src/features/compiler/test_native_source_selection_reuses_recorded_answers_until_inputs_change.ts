import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { NativeSourcePackages } from "../../../../../packages/ttsc/src/plugin/internal/source/NativeSourcePackages";
import { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentWitness";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { SourceBuildCacheLayout } from "../../../../../packages/ttsc/src/plugin/internal/source/SourceBuildCacheLayout";
import { SourcePluginAdmission } from "../../../../../packages/ttsc/src/plugin/internal/source/SourcePluginAdmission";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredGoTool } from "../../internal/AuthoredGoTool";

/**
 * Verifies a Go package selection is answered from its record until an input of
 * the selection moves.
 *
 * A warm load used to copy the plugin module and run `go list` twice on every
 * launch (samchon/ttsc#1721). Its generated workspace was then asked again when
 * a bundler switched `NODE_ENV`, which Go never reads (samchon/ttsc#1951), and
 * a declared compiler source was missing from one of the two compared digests
 * (samchon/ttsc#1877).
 *
 * 1. Select once, then again: the second answer needs no Go. Move each input of
 *    the selection, one at a time.
 * 2. Count contributor reads, vary paths and share observations until Go runs.
 * 3. Select a directory Go refuses, and select in proposal mode.
 * 4. Move an input between its identity and Go's answer, then move it back.
 * 5. Take the manifests of a host without checksums, and of one whose checksums
 *    are no file. Then change the record in every way.
 *
 * @evidence contracts/testing.md#behavioral-verification NativeSourcePackages.ownPackages, inspect and propose run with a fresh record store per call. The case counts Go commands and reads of the supplied contributor entries.
 * @evidence contracts/testing.md#independent-expectations Each row predicts `go list` from the module, contributors, overlays, declared compiler source, Go variables and settings. A conflicting observation requires one settings query. Editing GOFLAGS in the file selects the tagged source.
 * @evidence contracts/testing.md#distinguishing-cases Unchanged inputs against one edit per input, an unrelated variable against the toolchain lookup path, actual against proposal mode, a valid against an erroneous selection, an input that stood still against one that moved during the answer, a plugin with its own checksums against a host without, and a whole against a damaged record.
 * @evidence contracts/testing.md#execution-ownership A unit that starts no process: `AuthoredGoTool` lists the copied files. `test_go_commands_are_sent_exactly_and_their_failures_named` owns the request and every other answer.
 */
export function test_native_source_selection_reuses_recorded_answers_until_inputs_change(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-selection-answers-"),
  );
  const module = path.join(root, "plugin");
  const tool = path.join(module, "cmd", "tool");
  const contributor = path.join(root, "contributor");
  const overlay = path.join(root, "overlay");
  const compiler = path.join(root, "compiler");
  const settings = path.join(root, "settings");
  TestProject.writeFiles(root, {
    "compiler/go.mod": "module github.com/microsoft/TypeScript/tsc\n",
    "compiler/revision.go": "package revision\n",
    "contributor/rule.go": "package rule\n",
    "host/go.mod": "module example.com/host\n",
    "host/go.sum": "",
    "overlay/go.mod": "module example.com/overlay\n",
    "overlay/overlay.go": "package overlay\n",
    "plugin/cmd/empty/notes.txt": "no Go file\n",
    "plugin/cmd/tool/main.go": "package main\n",
    "plugin/cmd/tool/tagged.go": "//go:build tagged\n\npackage main\n",
    "plugin/go.mod": "module example.com/plugin\n",
    settings: "",
  });
  const go = new AuthoredGoTool(path.join(root, "sdk"));
  AuthoredGoTool.settle();
  const base: NodeJS.ProcessEnv = {
    GOENV: settings,
    PATH: path.join(root, "bin"),
    TTSC_GO_BINARY: go.binary,
  };
  const declared = {
    ...base,
    [SourcePluginAdmission.COMPILER_SOURCE_ENV]: compiler,
  };
  const listed = <T>(
    select: (store: PluginContentIdentities.Store) => T,
  ): { listed: boolean; value: T } => {
    const store = PluginContentIdentities.open({
      projectRoot: root,
      cacheDir: path.join(root, "cache"),
      env: base,
    });
    assert.ok(store);
    const { commands, value } = go.record(() => select(store));
    if (!commands.includes("list"))
      assert.deepEqual(
        commands.filter((name) => name !== "env"),
        [],
        "a recorded answer prepares no workspace",
      );
    return { listed: commands.includes("list"), value };
  };
  const own = (
    env: NodeJS.ProcessEnv = base,
    source = tool,
    readings?: NativeSourcePackages.SelectionReadings,
  ) =>
    listed(
      (store) =>
        NativeSourcePackages.ownPackages(
          [{ source, label: "tool" }],
          env,
          undefined,
          store,
          readings ?? { overlays: [] },
        )[0]!,
    );
  const host = (readings?: NativeSourcePackages.SelectionReadings) =>
    listed(
      (store) =>
        NativeSourcePackages.inspect({
          source: module,
          pluginName: "tool",
          env: base,
          identities: store,
          packages: [
            { entry: "./contrib/rule", source: contributor, name: "rule" },
          ],
          readings: { overlays: [overlay], ...readings },
        })[0]!,
    );

  // 1. The record answers with the same package.
  const first = own();
  assert.equal(first.listed, true);
  assert.equal(first.value.Name, "main");
  assert.deepEqual(first.value.GoFiles, ["main.go"]);
  const again = own();
  assert.equal(again.listed, false);
  assert.equal(again.value.Name, "main");
  assert.deepEqual(again.value.GoFiles, ["main.go"]);
  const discarded: NodeJS.ProcessEnv[] = [{ GOTMPDIR: root }];
  if (process.platform !== "win32") discarded.push({ goflags: "-tags=tagged" });
  assert.deepEqual(
    discarded.map((extra) => own({ ...base, ...extra }).listed),
    discarded.map(() => false),
    "discarded variables triggered another package selection",
  );

  // A contributor already has a position in the identity of this request.
  let entryReads = 0;
  const linked = Array.from({ length: 12 }, (_, index) => ({
    name: `rule${index}`,
    source: contributor,
    get entry() {
      ++entryReads;
      return `./contrib/rule${index}`;
    },
  }));
  const selectContributors = () =>
    listed((identities) =>
      NativeSourcePackages.inspect({
        source: module,
        pluginName: "batch",
        env: base,
        identities,
        packages: [{ entry: "./cmd/tool" }, ...linked],
        readings: { overlays: [] },
      }),
    );
  const cold = selectContributors();
  assert.equal(cold.listed, true);
  assert.deepEqual(
    cold.value.map((item) => item.Name),
    ["main", ...linked.map(() => "rule")],
  );
  // The identity, the copy target and the list request each need the name.
  assert.ok(entryReads <= 3 * linked.length, "repeated selection entry scan");
  entryReads = 0;
  assert.equal(selectContributors().listed, false);
  assert.equal(entryReads, linked.length);

  // Each input is one row: unchanged it needs no Go, moved it does.
  const ledger = new TestFailureLedger();
  const append = (file: string) => () => {
    fs.appendFileSync(file, "\n// edited\n");
    AuthoredGoTool.settle();
  };
  for (const [input, select, change] of [
    ["entry source", own, append(path.join(tool, "main.go"))],
    ["module manifest", own, append(path.join(module, "go.mod"))],
    ["contributor", host, append(path.join(contributor, "rule.go"))],
    ["overlay", host, append(path.join(overlay, "overlay.go"))],
    [
      "declared compiler source",
      () => own(declared, tool, { overlays: [compiler] }),
      append(path.join(compiler, "revision.go")),
    ],
  ] as const)
    ledger.row(input, () => {
      select();
      assert.equal(select().listed, false, "it has not moved");
      change();
      assert.equal(select().listed, true, "it moved");
      assert.equal(select().listed, false, "it is recorded again");
    });
  // Without a load's readings, the identity and its proof each find the
  // installed overlays and the declared source themselves, and must agree.
  assert.equal(own(declared, tool, {}).listed, true);
  assert.equal(own(declared, tool, {}).listed, false);
  append(path.join(compiler, "revision.go"))();
  assert.equal(own(declared, tool, {}).listed, true);
  assert.deepEqual(
    own({ ...base, GOFLAGS: "-tags=tagged" }).value.GoFiles,
    ["main.go", "tagged.go"],
    "a variable of Go is an input",
  );
  fs.writeFileSync(settings, "GOFLAGS=-tags=tagged\n");
  const edited = own();
  assert.equal(edited.listed, true, "ignored the settings edit");
  assert.deepEqual(edited.value.GoFiles, ["main.go", "tagged.go"]);

  // 2. The workspace asks what can select another toolchain, and no more.
  const workspaces = () =>
    go.commands.filter((args) => args[0] === "work").length;
  let prepared = workspaces();
  assert.equal(
    own({ ...base, FORCE_COLOR: "1", NODE_ENV: "development" }).listed,
    false,
  );
  assert.equal(workspaces(), prepared);
  prepared = workspaces();
  assert.equal(own({ ...base, PATH: path.join(root, "other") }).listed, true);
  assert.ok(workspaces() > prepared);

  // One batch asks the file system once per input, and believes that answer.
  const shared = new Map<string, string>();
  const batch = () => {
    const start = PluginBuildEnvironmentWitness.observations();
    const { listed } = host({ currentWitnessReadings: shared });
    return {
      listed,
      observed: PluginBuildEnvironmentWitness.observations() - start,
    };
  };
  host();
  const observed = batch();
  assert.equal(observed.listed, false);
  assert.ok(observed.observed > 0);
  assert.equal(observed.observed, shared.size, "no input is asked twice");
  assert.deepEqual(batch(), { listed: false, observed: 0 });
  // A conflict requires a fresh settings query. It also ends the batch
  // (#3242), so the unchanged file can still prove the package selection.
  const signature = shared.get(settings);
  assert.ok(signature);
  const before = go.commands.length;
  shared.set(settings, "moved");
  assert.equal(
    batch().listed,
    false,
    "relisted unchanged packages after refreshing settings",
  );
  const queries = go.commands.slice(before);
  assert.equal(
    queries.filter((args) => args.includes("GOFLAGS")).length,
    1,
    "expected one settings query",
  );
  assert.equal(shared.get(settings), signature);
  assert.deepEqual(batch(), { listed: false, observed: 0 });

  // 3. Neither an error nor the other mode answers for a selection.
  const empty = path.join(module, "cmd", "empty");
  for (let attempt = 0; attempt < 2; ++attempt) {
    const selections = new Map<string, NativeSourcePackages.Package>();
    const refused = own(base, empty, { overlays: [], selections });
    assert.equal(refused.listed, true, "an erroneous selection is not kept");
    assert.equal(selections.size, 0, "nor is it shared");
    assert.ok(refused.value.Error);
  }
  own(base, tool, { overlays: [overlay] });
  const propose = () =>
    listed((store) =>
      NativeSourcePackages.propose(
        [{ source: tool, label: "tool" }],
        base,
        undefined,
        store,
        { overlays: [overlay] },
      ),
    );
  const proposed = propose();
  assert.equal(proposed.listed, true, "each mode keeps its own answer");
  assert.equal(proposed.value[0]!.observation.Name, "main");
  assert.equal(propose().listed, false);

  // 4. An input that moves around Go's answer, then returns, finds no record
  // of the answer that was given in between.
  const local = { ...base, GOTOOLCHAIN: "local" };
  const main = path.join(tool, "main.go");
  const rule = path.join(contributor, "rule.go");
  // A load reads its digests before the selection copies the directories.
  const digests = () =>
    new Map(
      [module, contributor, overlay].map((directory) => [
        directory,
        PluginContentIdentities.sourceDirectory(undefined, directory),
      ]),
    );
  const direct = (readings?: NativeSourcePackages.SelectionReadings) =>
    own(local, tool, readings);
  // A proposal takes its root manifests from the generic host, so they are
  // inputs of its answer although they lie in no copied directory.
  const generic = (readings?: NativeSourcePackages.SelectionReadings) =>
    listed((store) =>
      NativeSourcePackages.inspect({
        source: tool,
        pluginName: "tool",
        env: local,
        identities: store,
        packages: [{ entry: "./cmd/tool" }],
        proposal: true,
        proposalHost: path.join(root, "host"),
        readings,
      }),
    );
  for (const [input, file, select, early] of [
    ["module", main, direct, true],
    ["contributor", rule, host, true],
    ["overlay", path.join(overlay, "overlay.go"), host, false],
    ["settings", settings, direct, false],
    ["host manifest", path.join(root, "host", "go.mod"), generic, false],
    ["host checksums", path.join(root, "host", "go.sum"), generic, false],
  ] as [
    string,
    string,
    (readings?: NativeSourcePackages.SelectionReadings) => { listed: boolean },
    boolean,
  ][])
    ledger.row(`${input} moves and returns`, () => {
      const bytes = fs.readFileSync(file, "utf8");
      const comment = file === settings ? "#" : "//";
      const start = (text: string) => {
        fs.writeFileSync(file, text);
        AuthoredGoTool.settle();
      };
      // Every row starts from bytes no earlier row has recorded.
      const fresh = `${bytes}\n${comment} fresh ${input}\n`;
      const moved = `${bytes}\n${comment} moved ${input}\n`;
      try {
        start(fresh);
        // What the builds of a load may take instead of asking Go again.
        const between = new Map<string, NativeSourcePackages.Package>();
        const still = new Map<string, NativeSourcePackages.Package>();
        const readings = {
          overlays: [overlay],
          selections: between,
          sources: digests(),
        };
        if (early) start(moved);
        else
          go.reply = ({ args }) => {
            if (args[0] === "list") {
              go.reply = () => undefined;
              start(moved);
            }
            return undefined;
          };
        assert.equal(select(readings).listed, true);
        start(fresh);
        const plain = { overlays: [overlay], selections: still };
        assert.equal(select(plain).listed, true, "it moved in between");
        assert.deepEqual(
          [between.size, still.size],
          [0, select === generic ? 0 : 1],
          "only a proven selection of the module itself is shared",
        );
        assert.equal(select(plain).listed, false, "it stood still");
      } finally {
        go.reply = () => undefined;
        start(bytes);
      }
    });

  // The generic host brings no checksums, and those of the plugin stay out.
  const bare = path.join(root, "bare");
  const sums = path.join(module, "go.sum");
  fs.mkdirSync(bare);
  fs.writeFileSync(path.join(bare, "go.mod"), "module example.com/bare\n");
  fs.writeFileSync(sums, "");
  const checksums = (proposal: boolean): boolean[] => {
    const copied: boolean[] = [];
    go.reply = ({ args, cwd }) => {
      if (args[0] === "list")
        copied.push(fs.existsSync(path.join(cwd, "go.sum")));
      return undefined;
    };
    try {
      listed((identities) =>
        NativeSourcePackages.inspect({
          source: tool,
          pluginName: "tool",
          env: base,
          identities,
          packages: [{ entry: "./cmd/tool" }],
          proposal,
          proposalHost: bare,
          readings: { overlays: [] },
        }),
      );
    } finally {
      go.reply = () => undefined;
    }
    return copied;
  };
  assert.deepEqual(checksums(true), [false]);
  assert.deepEqual(checksums(false), [true]);
  fs.mkdirSync(path.join(bare, "go.sum"));
  assert.throws(() => checksums(true), /go\.sum/, "a manifest is a file");
  fs.rmSync(sums);

  // A record of another shape is asked again, not believed. The last one is
  // whole, so it shows that a changed record is read.
  own();
  const answers = path.join(
    listed((store) => store.root).value,
    SourceBuildCacheLayout.ANSWER_CACHE_DIRNAME,
  );
  const kept = { Dir: "cmd/tool", GoFiles: ["kept.go"], Name: "main" };
  for (const value of [
    [],
    [{ Name: "main" }, { Name: "main" }],
    [{ Name: 7 }],
    ["main"],
    { length: 1 },
    [{ GoFiles: ["kept.go"], Name: "main" }],
    [{ ...kept, Error: { Err: "refused" } }],
    [kept],
  ])
    ledger.row(`the record ${JSON.stringify(value)}`, () => {
      // A record an earlier row left damaged is asked again here.
      own();
      assert.equal(own().listed, false);
      let damaged = 0;
      for (const name of fs.readdirSync(answers)) {
        const file = path.join(answers, name);
        const { checksum: _former, ...entry } = JSON.parse(
          fs.readFileSync(file, "utf8"),
        );
        if (entry.kind !== "go-package-selection") continue;
        const body = JSON.stringify({ ...entry, value }).slice(1);
        const checksum = crypto.createHash("sha256").update(body).digest("hex");
        fs.writeFileSync(file, `{"checksum":"${checksum}",${body}`);
        ++damaged;
      }
      assert.ok(damaged > 0);
      const asked = own();
      const whole = Array.isArray(value) && value[0] === kept;
      assert.equal(asked.listed, !whole);
      assert.deepEqual(
        asked.value.GoFiles,
        whole ? ["kept.go"] : ["main.go", "tagged.go"],
      );
    });
  ledger.throwIfFailed("A selection was believed or asked again wrongly");
}
