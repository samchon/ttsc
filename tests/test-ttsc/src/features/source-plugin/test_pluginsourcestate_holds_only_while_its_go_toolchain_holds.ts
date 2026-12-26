import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { PluginBuildEnvironmentReadings } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentReadings";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { pluginSourceState } from "../../../../../packages/ttsc/src/plugin/internal/source/pluginSourceState";
import { pluginSourceStateHolds } from "../../../../../packages/ttsc/src/plugin/internal/source/pluginSourceStateHolds";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredGoTool } from "../../internal/AuthoredGoTool";

/**
 * Verifies the state of a plugin source ends with the Go tool or the settings
 * file it was read under.
 *
 * A bundler keeps a transform while the state it was reported with holds. The
 * sources and the process variables stay the same when the Go tool is replaced
 * or `go env -w` writes its file, and an edit made while Go is reading that
 * file must not be recorded as read.
 *
 * 1. Prove an unchanged state twice without asking Go again, and assert that the
 *    clock probe went into the installation of the scope.
 * 2. Replace the tool, then create the settings file: each ends the state.
 * 3. Edit the settings file right after Go read it: the state is the later one.
 * 4. Ask for one relative directory from two working directories.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls pluginSourceState, pluginSourceStateHolds and PluginBuildEnvironmentReadings.
 * @evidence contracts/testing.md#independent-expectations The sources never change, so each verdict is a literal that follows from the authored tool bytes and settings; the state read after the edit is the oracle of the raced one.
 * @evidence contracts/testing.md#distinguishing-cases An unchanged input against a rewritten tool, an absent against a present settings file, an edit before against one during the reading, and the same relative name under two working directories or variables.
 * @evidence contracts/testing.md#execution-ownership A unit that starts no process: `AuthoredGoTool` answers for Go, and the variables and working directory are passed in.
 */
export function test_pluginsourcestate_holds_only_while_its_go_toolchain_holds(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-plugin-toolchain-state-"),
  );
  const plugin = path.join(root, "plugin");
  const settings = path.join(root, "settings");
  const go = new AuthoredGoTool(path.join(root, "sdk"));
  let snapshots = 0;
  for (const directory of [plugin, path.join(root, "elsewhere", "plugin")]) {
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, "go.mod"), "module example.com/p\n");
    fs.writeFileSync(path.join(directory, "main.go"), "package main\n");
  }
  const env: NodeJS.ProcessEnv = {
    get OBSERVED() {
      snapshots++;
      return "one";
    },
    GOENV: settings,
    GOTOOLCHAIN: "local",
    TTSC_GO_BINARY: go.binary,
  };
  const scope = (directory: string) => ({ cwd: () => directory, env });
  const readEnvironment = (directory: string, refresh?: boolean) =>
    PluginBuildEnvironmentReadings.read(
      directory,
      refresh,
      undefined,
      scope(root),
      // Without a system temporary directory the installation holds the probe.
      (project) =>
        PluginContentIdentities.temporaryReference(project, new Map(), [])
          .references,
    );
  const state = () =>
    go.run(() =>
      pluginSourceState(plugin, { environment: readEnvironment(plugin) }),
    );
  const holds = (value: string) =>
    go.run(() => pluginSourceStateHolds(plugin, value, { readEnvironment }));

  // 1. An unchanged state is proven without Go. Its clock is read in the
  // installation of the scope, not of this process.
  fs.mkdirSync(path.join(root, "node_modules"));
  const first = state();
  assert.equal(snapshots, 1, "repeated synchronous snapshot");
  snapshots = 0;
  go.run(() => readEnvironment(plugin));
  assert.equal(snapshots, 1, "synchronous hit");
  assert.equal(
    fs.existsSync(path.join(root, "node_modules/.cache/ttsc/temp")),
    true,
  );
  const proven = go.record(() => [holds(first), holds(first)]);
  assert.deepEqual(proven, { commands: [], value: [true, true] });

  // 2. The tool and its settings file each end it.
  AuthoredGoTool.install(go.sdk, "another go");
  assert.equal(holds(first), false, "the Go tool was replaced in place");
  const second = state();
  assert.notEqual(second, first);
  assert.equal(holds(second), true);
  const kept = go.run(() => readEnvironment(plugin));

  fs.writeFileSync(settings, "GOFLAGS=-tags=written\n");
  assert.equal(holds(second), false, "`go env -w` wrote its file");
  const third = state();
  assert.notEqual(third, second);

  // A compile keys on a fresh reading, so a kept one that does not match asks
  // for a fresh one before it refutes the state.
  const fresh = go.run(() => readEnvironment(plugin));
  const refreshing = (_: string, refresh?: boolean) => (refresh ? fresh : kept);
  assert.equal(
    pluginSourceStateHolds(plugin, third, { readEnvironment: refreshing }),
    true,
  );

  // 3. An edit during the reading is part of the state that is kept.
  fs.writeFileSync(settings, "");
  let edited = false;
  go.reply = (query) => {
    if (edited || !query.args.includes("GOENV")) return undefined;
    edited = true;
    const answer = go.answer(query);
    fs.writeFileSync(settings, "GOFLAGS=-tags=during\n");
    return answer;
  };
  const raced = state();
  assert.equal(edited, true);
  assert.equal(
    raced,
    go.run(() => pluginSourceState(plugin, { env })),
  );
  assert.notEqual(raced, second);

  // A file that never rests has no state to keep.
  let edits = 0;
  go.reply = (query) => {
    if (!query.args.includes("GOENV")) return undefined;
    const answer = go.answer(query);
    fs.writeFileSync(settings, `GOFLAGS=-tags=t${"x".repeat(++edits)}\n`);
    return answer;
  };
  assert.throws(
    () => go.run(() => readEnvironment(plugin, true)),
    /build environment changed while reading/,
  );
  go.reply = () => undefined;

  // 4. A relative name is another directory elsewhere.
  const elsewhere = scope(path.join(root, "elsewhere"));
  const reading = go.run(() => readEnvironment("plugin"));
  const { cached, cachedAll } = PluginBuildEnvironmentReadings;
  assert.equal(cached("plugin", scope(root)), reading);
  assert.equal(cachedAll(["plugin"], scope(root)).get("plugin"), reading);
  assert.equal(cached("plugin", elsewhere), undefined);
  assert.equal(cachedAll(["plugin"], elsewhere).get("plugin"), undefined);
  const flagged = {
    ...scope(root),
    env: { ...env, GOFLAGS: "-tags=other" },
  };
  assert.equal(cached("plugin", flagged), undefined);
}
