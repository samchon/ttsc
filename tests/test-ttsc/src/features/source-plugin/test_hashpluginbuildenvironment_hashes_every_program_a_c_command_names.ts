import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentWitness";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { computeCacheKey } from "../../../../../packages/ttsc/src/plugin/internal/source/computeCacheKey";
import { hashPluginBuildEnvironment } from "../../../../../packages/ttsc/src/plugin/internal/source/hashPluginBuildEnvironment";
import { readPluginBuildEnvironment } from "../../../../../packages/ttsc/src/plugin/internal/source/readPluginBuildEnvironment";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the plugin build environment hashes every program a C toolchain
 * command names, not only the first.
 *
 * Go runs `CC` and its siblings as a command and arguments split by its own
 * quoting rule, so `wrapper compiler` runs a launcher that delegates to a
 * compiler named later. The key hashed only the first program, so replacing the
 * delegated compiler kept serving a binary built by the old one
 * (samchon/ttsc#1555). A flag, which names no file, stays part of the command's
 * text.
 *
 * 1. Hash an environment whose `CC` is a quoted launcher, a flag, and a compiler.
 * 2. Change only the compiler's bytes, then only the flag. Assert each change
 *    moves the digest, and an unchanged environment keeps it.
 * 3. Call computeCacheKey with one CC name selected from two PATH roots and
 *    require different compiler bytes to change the complete plugin key.
 * 4. Compare the exact text each quoting form and each variable of the C toolchain
 *    adds to the key.
 *
 * @evidence contracts/testing.md#behavioral-verification A missing reference or open change tick requires executable bytes in the environment witness. Settled executable records avoid this read. The unchanged quoted launcher/flag/compiler command keeps its digest; delegated compiler bytes and flag text independently invalidate it. The actual computeCacheKey consumer must also invalidate when the same CC command resolves through PATH to different authored compiler bytes, and preserve an unchanged selection.
 * @evidence contracts/testing.md#independent-expectations Go CC command words can delegate compilation to a later executable; changing that executable or optimization flag changes build input independently of the launcher bytes. Handwritten alpha/bravo files under separate PATH roots independently establish different selected compiler content despite identical CC text.
 * @evidence contracts/testing.md#distinguishing-cases An identical CC command reproduces its digest; changing only the delegated compiler's bytes and then only the -O2 to -O3 flag each move it while the launcher bytes stay fixed. The same command under a different PATH is told apart through computeCacheKey here; the request for the effective go env is held by test_go_commands_are_sent_exactly_and_their_failures_named.
 * @evidence contracts/testing.md#execution-ownership A unit test calling hashPluginBuildEnvironment and computeCacheKey with goBinary undefined and explicit environments over call-owned fixture files. The plugin manifest has no replace directives, so no Go process, native build or consumer host is involved. TestProject owns the temporary tree's exit cleanup; no ambient PATH or CC is changed.
 */
export function test_hashpluginbuildenvironment_hashes_every_program_a_c_command_names() {
  const root = TestProject.tmpdir("ttsc-cc-command-");
  const launcher = path.join(root, "tool dir", "launcher.cmd");
  const compiler = path.join(root, "compiler.cmd");
  fs.mkdirSync(path.dirname(launcher), { recursive: true });
  fs.writeFileSync(launcher, "launcher\n");
  fs.writeFileSync(compiler, "compiler-a\n");
  const digest = (
    cc: string,
    identities?: PluginContentIdentities.Store,
  ): string => {
    const hash = crypto.createHash("sha256");
    hashPluginBuildEnvironment(
      hash,
      undefined,
      root,
      { CC: cc, CGO_ENABLED: "1" },
      { readFile: (file) => fs.readFileSync(file) },
      undefined,
      identities,
    );
    return hash.digest("hex");
  };
  const command = (flag: string) => `"${launcher}" ${flag} "${compiler}"`;
  verifyKeyText(root, launcher);

  const past = new Date("2020-01-01T00:00:00Z");
  fs.utimesSync(launcher, past, past);
  const open = () =>
    PluginContentIdentities.open({
      projectRoot: root,
      cacheDir: path.join(root, "cache"),
      env: {},
    });
  const store = open();
  assert.ok(store);
  const physical = fs.realpathSync.native(launcher);
  const { dev, ctimeNs } = fs.statSync(physical, { bigint: true });
  const record = PluginContentIdentities.recordLocation(
    store,
    "executable",
    physical,
  );
  const first = digest(command("-O2"));
  const sameTick = { ...store, references: new Map([[dev, ctimeNs]]) };
  const launcherDigest = crypto
    .createHash("sha256")
    .update("launcher\n")
    .digest("hex");
  const verifyReading = (
    identities: PluginContentIdentities.Store,
    settled: boolean,
    expected = first,
  ) => {
    const witness = new Map<string, string>();
    const value = readPluginBuildEnvironment(
      undefined,
      root,
      { CC: command("-O2"), CGO_ENABLED: "1" },
      witness,
      identities,
    );
    assert.equal(value, expected);
    assert.ok(PluginBuildEnvironmentWitness.holds(witness));
    assert.ok(PluginBuildEnvironmentWitness.hasToolchainProof(witness));
    const joined = new Map<string, string>();
    PluginBuildEnvironmentWitness.join(joined, witness);
    assert.ok(PluginBuildEnvironmentWitness.reusable(joined));
    const content = [...joined].find(([, value]) => value === launcherDigest);
    assert.equal(content === undefined, settled);
    if (content) {
      assert.equal(
        PluginBuildEnvironmentWitness.pathOf(content[0])?.file,
        physical,
      );
      const altered = new Map(joined);
      altered.set(content[0], "0".repeat(64));
      assert.equal(PluginBuildEnvironmentWitness.reusable(altered), false);
    }
    return joined;
  };
  const noClock = verifyReading({ ...store, references: new Map() }, false);
  const unavailable = new Map(noClock);
  const processProof = new Map(noClock);
  const countReads = (proof: Map<string, string>) => {
    const observed = new Map<string, string>();
    assert.ok(PluginBuildEnvironmentWitness.reusable(proof, observed));
    return [...observed.values()].filter((value) => value === launcherDigest)
      .length;
  };
  assert.equal(countReads(processProof), 1);
  PluginBuildEnvironmentWitness.promoteExecutables(
    unavailable,
    () => new Map(),
  );
  assert.equal(countReads(unavailable), 1);
  {
    const joined = new Map(noClock);
    PluginBuildEnvironmentWitness.requireToolchainProbe(joined);
    assert.equal(
      PluginBuildEnvironmentWitness.hasToolchainProof(joined),
      false,
    );
    assert.equal(PluginBuildEnvironmentWitness.reusable(joined), false);
  }

  verifyReading(sameTick, false);
  assert.equal(digest(command("-O2"), sameTick), first);
  assert.equal(
    fs.existsSync(record),
    false,
    "CC recorded an unsettled launcher",
  );
  assert.ok(PluginContentIdentities.settle(physical, root));
  const settled = open();
  assert.ok(settled);
  PluginBuildEnvironmentWitness.promoteExecutables(
    processProof,
    () => settled.references,
  );
  for (let request = 0; request < 3; ++request)
    assert.equal(countReads(processProof), 0);
  const stale = new Map(noClock);
  for (const [key, value] of stale)
    if (value === launcherDigest) stale.set(key, "0".repeat(64));
  PluginBuildEnvironmentWitness.promoteExecutables(
    stale,
    () => settled.references,
  );
  assert.equal(PluginBuildEnvironmentWitness.reusable(stale), false);
  verifyReading(settled, true);
  verifyReading(settled, true);
  assert.equal(digest(command("-O2"), settled), first);
  assert.equal(
    fs.existsSync(record),
    true,
    "settled CC launcher can be reused",
  );
  assert.equal(digest(command("-O2")), first, "an unchanged command");
  fs.writeFileSync(compiler, "compiler-b\n");
  assert.equal(PluginBuildEnvironmentWitness.reusable(processProof), false);
  const replaced = digest(command("-O2"));
  assert.notEqual(replaced, first, "the delegated compiler is hashed");
  assert.notEqual(digest(command("-O3")), replaced, "a flag is command text");
  const afterEdit = verifyReading(settled, true, replaced);
  fs.writeFileSync(launcher, "changed launcher");
  assert.equal(PluginBuildEnvironmentWitness.reusable(afterEdit), false);
  const plugin = path.join(root, "plugin");
  TestProject.copyDirectory(
    path.join(
      TestProject.WORKSPACE_ROOT,
      "packages",
      "ttsc",
      "test",
      "fixtures",
      "unit",
      "hashpluginbuildenvironment_hashes_every_program_a_c_command_names",
      "inputs-1",
    ),
    root,
  );
  fs.renameSync(path.join(plugin, "main.go.txt"), path.join(plugin, "main.go"));
  assert.equal(
    fs.readFileSync(path.join(plugin, "go.mod"), "utf8"),
    "module example.com/plugin\n\ngo 1.26\n",
  );
  assert.equal(
    fs.readFileSync(path.join(plugin, "main.go"), "utf8"),
    "package main\n",
  );
  const toolName = process.platform === "win32" ? "mycc.exe" : "mycc";
  const firstToolDir = path.join(root, "first");
  const secondToolDir = path.join(root, "second");
  for (const [directory, bytes] of [
    [firstToolDir, "alpha"],
    [secondToolDir, "bravo"],
  ] as const) {
    fs.mkdirSync(directory);
    fs.writeFileSync(path.join(directory, toolName), bytes, { mode: 0o755 });
  }
  const key = (toolDirectory: string): string =>
    computeCacheKey({
      dir: plugin,
      entry: ".",
      env: { CC: toolName, PATH: toolDirectory },
      ttscVersion: "1.0.0",
      tsgoVersion: "7.0.0-dev",
    });
  const selected = key(firstToolDir);
  assert.equal(
    key(firstToolDir),
    selected,
    "an unchanged PATH selection stays stable",
  );
  assert.notEqual(
    key(secondToolDir),
    selected,
    "PATH-selected compiler bytes reach the complete key",
  );
}

/** Compare the text that enters the key: command words and cgo's variables. */
function verifyKeyText(root: string, launcher: string): void {
  const text = (env: NodeJS.ProcessEnv): string[] => {
    const entries: string[] = [];
    hashPluginBuildEnvironment(
      { update: (data) => entries.push(data) },
      undefined,
      root,
      env,
      { readFile: (file) => fs.readFileSync(file) },
    );
    return entries;
  };
  const fixed = text({});
  assert.equal(fixed.length, 1, "the build flags alone");

  // cmd/internal/quoted wraps a whole word in either quote.
  const digest = crypto
    .createHash("sha256")
    .update(fs.readFileSync(launcher))
    .digest("hex");
  const absent = path.join(root, "absent tool");
  for (const [CC, identity] of [
    [`"${launcher}"`, `command:sha256:${digest}`],
    [`'${launcher}'\t-O2`, `command:sha256:${digest}`],
    [
      `  "${launcher}"\n'${launcher}'`,
      `command:sha256:${digest};1:sha256:${digest}`,
    ],
    [`'${absent}'`, `command:missing:${absent}`],
    [`"${launcher}`, `command:unterminated:"${launcher}`],
    [`"${launcher}" 'x`, `command:unterminated:"${launcher}" 'x`],
    ["  ", "command:empty"],
  ])
    assert.deepEqual(
      text({ CC }).slice(1),
      [JSON.stringify(["CC", `${CC}\0${identity}`])],
      CC,
    );

  // What the C compiler, the linker and pkg-config read from the environment.
  for (const name of [
    "CPATH",
    "CPLUS_INCLUDE_PATH",
    "C_INCLUDE_PATH",
    "DYLD_LIBRARY_PATH",
    "INCLUDE",
    "LD_LIBRARY_PATH",
    "LIB",
    "LIBPATH",
    "LIBRARY_PATH",
    "MACOSX_DEPLOYMENT_TARGET",
    "OBJC_INCLUDE_PATH",
    "PKG_CONFIG_ALLOW_SYSTEM_CFLAGS",
    "PKG_CONFIG_ALLOW_SYSTEM_LIBS",
    "PKG_CONFIG_LIBDIR",
    "PKG_CONFIG_PATH",
    "PKG_CONFIG_SYSROOT_DIR",
    "PKG_CONFIG_TOP_BUILD_DIR",
    "SDKROOT",
  ]) {
    assert.deepEqual(text({ [name]: "value" }), [
      ...fixed,
      JSON.stringify([name, "value"]),
    ]);
    assert.deepEqual(text({ [name]: "" }), fixed);
  }
}
