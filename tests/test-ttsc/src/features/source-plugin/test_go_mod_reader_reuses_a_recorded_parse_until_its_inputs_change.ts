import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { SourcePluginWorkspace } from "../../../../../packages/ttsc/src/plugin/internal/source/SourcePluginWorkspace";
import { pluginModuleReplaceDirectories } from "../../../../../packages/ttsc/src/plugin/internal/source/pluginModuleReplaceDirectories";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredGoTool } from "../../internal/AuthoredGoTool";

/**
 * Verifies a `go.mod` parse is answered from the record store only while the
 * manifest bytes, the Go command and its environment are unchanged.
 *
 * WARNING (#1729): every plugin load whose module declares a `replace` ran `go
 * mod edit -json` on its unchanged manifest. The recorded parse is keyed by the
 * bytes, both Go executables, the `GOENV` file and the Go variables; any change
 * must ask Go again, and a failed parse must never be recorded. The reader a
 * load's watch-input projection registers first serves every later request of
 * the load, so it has to carry the store as well (#1739).
 *
 * 1. Reopen the store after changing scratch and unrelated names. Neither change
 *    should cause a second parse.
 * 2. Edit the manifest, change GOFLAGS, change the GOENV file's bytes, replace the
 *    tool, and read without a store: each parses again.
 * 3. A manifest Go rejects throws and records nothing.
 * 4. Project replacement directories through a fresh reader map: the projection
 *    and the load's later read both answer from the record.
 * 5. Name a GOENV file below a regular file, as `HOME=/dev/null` does. No such
 *    file exists, so its parse is recorded like any other.
 * 6. Read a module at the place of a regular file. It has no manifest.
 *
 * @evidence contracts/testing.md#behavioral-verification The production reader and projection run over a real record store on disk; the returned module path and directives and the Go commands they asked for are asserted.
 * @evidence contracts/testing.md#independent-expectations The authored module path and replace directives are the oracles for a parse, and the absence of a `mod` command is the oracle for a recorded one.
 * @evidence contracts/testing.md#distinguishing-cases Unchanged inputs reuse; an edited manifest, a GOFLAGS change, a GOENV file change, a rewritten tool and a store-less reader each parse; a rejected manifest records nothing; a projection's reader without the store would parse on the later read. A settings file and a module below a regular file are absent, which POSIX reports with another code than an absent name.
 * @evidence contracts/testing.md#execution-ownership A unit that starts no process: `AuthoredGoTool` answers every Go command through the product's own launch owner. `test_go_commands_are_sent_exactly_and_their_failures_named` holds the malformed answers.
 */
export function test_go_mod_reader_reuses_a_recorded_parse_until_its_inputs_change(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-go-mod-answers-"),
  );
  const module = path.join(root, "plugin");
  const dependency = path.join(root, "dep");
  fs.mkdirSync(module);
  fs.mkdirSync(dependency);
  const manifest = path.join(module, "go.mod");
  const authored =
    "module example.com/plugin\n\ngo 1.24\n\nreplace example.com/dep => ../dep\n";
  fs.writeFileSync(manifest, authored);
  const goEnvFile = path.join(root, "go.env");
  fs.writeFileSync(goEnvFile, "");
  const go = new AuthoredGoTool(path.join(root, "sdk"));
  const baseEnv: NodeJS.ProcessEnv = {
    GOENV: goEnvFile,
    PATH: process.env.PATH,
  };
  const open = (): PluginContentIdentities.Store => {
    const store = PluginContentIdentities.open({
      projectRoot: root,
      cacheDir: path.join(root, "cache"),
      env: baseEnv,
    });
    assert.ok(store);
    return store;
  };
  /** Read in the state a new process has, and tell whether Go parsed. */
  const read = (env: NodeJS.ProcessEnv = baseEnv, withStore = true) => {
    // The store proves an executable only after its last write has settled.
    AuthoredGoTool.settle();
    const { commands, value } = go.record(() =>
      SourcePluginWorkspace.createGoModReader(
        go.binary,
        "plugin",
        env,
        undefined,
        withStore ? open() : undefined,
      ).read(module),
    );
    return { info: value, parsed: commands.includes("mod") };
  };

  const first = read();
  assert.equal(first.parsed, true);
  assert.equal(first.info.modulePath, "example.com/plugin");
  assert.deepEqual(first.info.directives, [
    { Old: { Path: "example.com/dep" }, New: { Path: "../dep" } },
  ]);
  assert.deepEqual(read(), { info: first.info, parsed: false });
  const discarded: NodeJS.ProcessEnv[] = [{ GOTMPDIR: root }];
  if (process.platform !== "win32") discarded.push({ goflags: "-mod=mod" });
  assert.deepEqual(
    discarded.map((extra) => read({ ...baseEnv, ...extra }).parsed),
    discarded.map(() => false),
    "discarded variables triggered another manifest parse",
  );

  fs.writeFileSync(
    manifest,
    `${authored}replace example.com/other => ../other\n`,
  );
  const edited = read();
  assert.equal(edited.parsed, true, "an edited manifest");
  assert.equal(edited.info.directives.length, 2);
  fs.writeFileSync(manifest, authored);
  assert.equal(read().parsed, false, "the first bytes keep their record");

  assert.equal(
    read({ ...baseEnv, GOFLAGS: "-mod=mod" }).parsed,
    true,
    "a changed Go variable",
  );
  fs.writeFileSync(goEnvFile, "GOFLAGS=-mod=mod\n");
  assert.equal(read().parsed, true, "a changed GOENV file");
  fs.writeFileSync(goEnvFile, "");
  AuthoredGoTool.install(go.sdk, "another authored go");
  assert.equal(read().parsed, true, "another tool at the same path");
  assert.equal(read(baseEnv, false).parsed, true, "a reader without a store");

  fs.writeFileSync(manifest, "module example.com/plugin\n\nreplace !!!\n");
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const start = go.commands.length;
    assert.throws(() => read(), /reading go.mod for plugin "plugin"/);
    assert.ok(
      go.commands.slice(start).some(([name]) => name === "mod"),
      "a rejected manifest leaves no record",
    );
  }

  fs.writeFileSync(manifest, `${authored}replace example.com/late => ../dep\n`);
  const load = () => {
    const readers = new Map<string, SourcePluginWorkspace.GoModReader>();
    const store = open();
    return go.record(() => {
      const projected = pluginModuleReplaceDirectories(
        module,
        baseEnv,
        go.binary,
        undefined,
        readers,
        store,
      );
      SourcePluginWorkspace.createGoModReader(
        go.binary,
        "plugin",
        baseEnv,
        readers,
        store,
      ).read(module);
      return projected.map(({ directory }) => directory);
    });
  };
  const projected = load();
  assert.deepEqual(projected.value, [dependency, dependency]);
  assert.equal(
    projected.commands.filter((name) => name === "mod").length,
    1,
    "one load parses once",
  );
  const later = load();
  assert.deepEqual(later.value, projected.value);
  assert.ok(!later.commands.includes("mod"), "the next load parses nothing");

  const blocked = { ...baseEnv, GOENV: path.join(manifest, "go", "env") };
  assert.equal(read(blocked).parsed, true, "another settings file");
  assert.equal(
    read(blocked).parsed,
    false,
    "a settings file below a regular file is absent",
  );

  const nowhere = go.record(() => ({
    info: SourcePluginWorkspace.createGoModReader(
      go.binary,
      "plugin",
      baseEnv,
    ).read(manifest),
    replaced: pluginModuleReplaceDirectories(manifest, baseEnv, go.binary),
  }));
  assert.deepEqual(nowhere, {
    commands: [],
    value: {
      info: { modulePath: null, directives: [], replacements: [] },
      replaced: [],
    },
  });
}
