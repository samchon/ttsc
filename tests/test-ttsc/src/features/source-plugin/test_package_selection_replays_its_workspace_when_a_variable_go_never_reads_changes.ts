import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { SidecarEnvironment } from "../../../../../packages/ttsc/src/compiler/internal/sharedHost/SidecarEnvironment";
import { NativeSourcePackages } from "../../../../../packages/ttsc/src/plugin/internal/source/NativeSourcePackages";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { SourceBuildCacheLayout } from "../../../../../packages/ttsc/src/plugin/internal/source/SourceBuildCacheLayout";
import { SourcePluginAdmission } from "../../../../../packages/ttsc/src/plugin/internal/source/SourcePluginAdmission";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies package selection replays its generated workspace's Go environment
 * when only a variable Go never reads changes, and observes the workspace again
 * when the toolchain lookup path changes (samchon/ttsc#1951).
 *
 * The workspace's recorded environment was keyed on the whole process
 * environment, so a bundler switching `NODE_ENV` between its build and its dev
 * server copied the plugin module and ran Go in the copy again, minutes on
 * Windows. The selection identity already carries the module's Go reading,
 * which keys the whole environment, so the workspace now adds only the
 * variables that can make it select another toolchain.
 *
 * 1. Select a plugin module and record its workspace environment and selection.
 * 2. Corrupt the recorded package name, then select with `NODE_ENV` and
 *    `FORCE_COLOR` changed: the corrupted name comes back and no workspace
 *    environment is recorded again.
 * 3. Select with another directory first on `PATH`: the workspace environment is
 *    observed and recorded again.
 *
 * @evidence contracts/testing.md#behavioral-verification Runs NativeSourcePackages.ownPackages with the real bundled Go against a real plugin module and a real answer store, and counts the recorded workspace-environment answers.
 * @evidence contracts/testing.md#independent-expectations A corrupted recorded name can only come back from the record, and a new workspace record can only come from observing the workspace again; both follow from which variables Go reads.
 * @evidence contracts/testing.md#distinguishing-cases Unrelated variables that a bundler and a terminal set, against the toolchain lookup path; the first selection is the recorded baseline.
 * @evidence contracts/testing.md#execution-ownership A source unit that owns its module and cache below one temporary root; every Go process is joined by the synchronous selection.
 */
export function test_package_selection_replays_its_workspace_when_a_variable_go_never_reads_changes(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-selection-unread-variable-"),
  );
  const plugin = path.join(root, "plugin");
  fs.mkdirSync(plugin, { recursive: true });
  fs.writeFileSync(
    path.join(plugin, "go.mod"),
    "module example.com/plugin\n\ngo 1.24\n",
  );
  fs.writeFileSync(
    path.join(plugin, "main.go"),
    "package main\n\nfunc main() {}\n",
  );
  const past = new Date(Date.now() - 3_600_000);
  for (const name of fs.readdirSync(plugin))
    fs.utimesSync(path.join(plugin, name), past, past);

  const cache = path.join(root, "cache");
  const answers = path.join(cache, SourceBuildCacheLayout.ANSWER_CACHE_DIRNAME);
  const env = SidecarEnvironment.merge(process.env);
  // Ambient GOFLAGS can conflict with workspace mode, and a local toolchain
  // setting would skip the generated workspace this case observes.
  SidecarEnvironment.write(env, "GOFLAGS", "");
  SidecarEnvironment.write(env, "GOTOOLCHAIN", undefined);
  SidecarEnvironment.write(
    env,
    SourcePluginAdmission.COMPILER_SOURCE_ENV,
    undefined,
  );
  const recorded = (kind: string): string[] =>
    fs.existsSync(answers)
      ? fs
          .readdirSync(answers)
          .filter((name) => name.endsWith(".json"))
          .map((name) => path.join(answers, name))
          .filter(
            (file) =>
              (JSON.parse(fs.readFileSync(file, "utf8")) as { kind?: unknown })
                .kind === kind,
          )
      : [];
  const workspaces = (): number =>
    recorded("go-workspace-environment-v4").length;
  const select = (current: NodeJS.ProcessEnv): NativeSourcePackages.Package => {
    const store = PluginContentIdentities.open({
      projectRoot: root,
      cacheDir: cache,
      env: current,
    });
    assert.ok(store);
    return NativeSourcePackages.ownPackages(
      [{ source: plugin, label: "plugin" }],
      current,
      undefined,
      store,
    )[0]!;
  };

  // 1. The first selection runs Go and records the workspace and the answer.
  assert.equal(select(env).Name, "main");
  assert.equal(workspaces(), 1, "the workspace environment is recorded");
  const [selection] = recorded("go-package-selection");
  assert.ok(selection !== undefined, "the selection is recorded");
  const entry = JSON.parse(fs.readFileSync(selection, "utf8")) as {
    value: Array<{ Name: string }>;
  };
  entry.value[0]!.Name = "recorded";
  fs.writeFileSync(selection, JSON.stringify(entry));

  // 2. Variables no Go reads replay the workspace and the answer.
  const unrelated = SidecarEnvironment.merge(env, {
    FORCE_COLOR: "1",
    NODE_ENV: "development",
  });
  assert.equal(
    select(unrelated).Name,
    "recorded",
    "a variable Go never reads replays the recorded selection",
  );
  assert.equal(workspaces(), 1, "and observes no workspace again");

  // 3. The toolchain lookup path can select another toolchain.
  const elsewhere = path.join(root, "bin");
  fs.mkdirSync(elsewhere);
  const lookup = SidecarEnvironment.merge(env);
  SidecarEnvironment.write(
    lookup,
    "PATH",
    [elsewhere, SidecarEnvironment.read(env, "PATH") ?? ""].join(
      path.delimiter,
    ),
  );
  select(lookup);
  assert.equal(workspaces(), 2, "another PATH observes the workspace again");
}
