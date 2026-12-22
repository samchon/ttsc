import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { NativeSourcePackages } from "../../../../../packages/ttsc/src/plugin/internal/source/NativeSourcePackages";
import { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentWitness";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { SourcePluginAdmission } from "../../../../../packages/ttsc/src/plugin/internal/source/SourcePluginAdmission";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredGoTool } from "../../internal/AuthoredGoTool";

/**
 * Verifies a Go package selection is answered from its record until an input of
 * the selection moves.
 *
 * A warm load used to copy the plugin module and run `go list` twice on every
 * launch (samchon/ttsc#1721). Its generated workspace was then asked again when
 * a bundler switched `NODE_ENV`, which Go never reads (samchon/ttsc#1951), and a
 * declared compiler source was missing from one of the two compared digests
 * (samchon/ttsc#1877).
 *
 * 1. Select once, then again: the second answer needs no Go.
 * 2. Move each input of the selection, one at a time.
 * 3. Move variables only a bundler or a terminal reads, then the lookup path of
 *    the toolchain.
 *    Then share one batch of observations between two selections.
 * 4. Select a directory Go refuses, and select in proposal mode.
 *
 * @evidence contracts/testing.md#behavioral-verification NativeSourcePackages.ownPackages, inspect and propose run with a fresh record store per call, as separate launches have; the case counts the Go commands each call starts.
 * @evidence contracts/testing.md#independent-expectations Whether `go list` runs is a literal per row, from what a selection reads: the module, its contributors and overlays, the declared compiler source, Go's variables and its settings file.
 * @evidence contracts/testing.md#distinguishing-cases Unchanged inputs against one edit per input, an unrelated variable against the toolchain lookup path, actual against proposal mode, and a valid against an erroneous selection.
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

  // 2. Each input is one row: unchanged it needs no Go, moved it does.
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
  ] as const) {
    select();
    assert.equal(select().listed, false, `${input} has not moved`);
    change();
    assert.equal(select().listed, true, input);
    assert.equal(select().listed, false, `${input} is recorded again`);
  }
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
  assert.deepEqual(own().value.GoFiles, ["main.go", "tagged.go"]);

  // 3. The workspace asks what can select another toolchain, and no more.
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
  assert.ok(shared.has(settings));
  shared.set(settings, "moved");
  assert.equal(batch().listed, true);

  // 4. Neither an error nor the other mode answers for a selection.
  const empty = path.join(module, "cmd", "empty");
  for (let attempt = 0; attempt < 2; ++attempt) {
    const refused = own(base, empty);
    assert.equal(refused.listed, true, "an erroneous selection is not kept");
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
}
