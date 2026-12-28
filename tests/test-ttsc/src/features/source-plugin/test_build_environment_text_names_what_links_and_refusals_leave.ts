import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentWitness";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { hashPluginBuildEnvironment } from "../../../../../packages/ttsc/src/plugin/internal/source/hashPluginBuildEnvironment";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredGoTool } from "../../internal/AuthoredGoTool";

/**
 * Verifies the text a plugin binary is keyed on names the launcher, the SDK and
 * the C compiler as they were read, and is reused only if all were readable.
 *
 * A key that misses a link or hides a refused folder keeps a binary of another
 * SDK. A key over the content of an installed SDK reads 135 MB instead of two
 * files.
 *
 * 1. Name a launcher that is not found, one that stands still, and one that is
 *    written while it is read, once and on every attempt.
 * 2. Resolve the launcher from an installed platform package: its SDK is named by
 *    the version, unless GOROOT is set or the manifest is another's.
 * 3. Link folders into an SDK: outside its regions, to nothing, and to itself.
 * 4. Refuse the listing of an SDK folder, the reading of its file, and the reading
 *    of the C compiler.
 *
 * @evidence contracts/testing.md#behavioral-verification hashPluginBuildEnvironment reads real tools, SDK folders, links and permissions, and Node resolves the platform package through a registered hook.
 * @evidence contracts/testing.md#independent-expectations Digests come from the authored bytes, and the packaged identity from the authored name, version and VERSION text.
 * @evidence contracts/testing.md#distinguishing-cases A launcher that stands still, an SDK without the link and a readable folder stand beside each other state. A link to nothing holds until its target appears.
 * @evidence contracts/testing.md#execution-ownership One unit with its own folder. `AuthoredGoTool` answers for Go, so no process starts. The hook is removed in the same step.
 */
export function test_build_environment_text_names_what_links_and_refusals_leave(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-env-text-"));
  const at = (...parts: string[]): string => path.join(root, ...parts);
  const read = (
    env: NodeJS.ProcessEnv,
    go?: AuthoredGoTool,
    binary: string | undefined = go?.binary,
    identities?: PluginContentIdentities.Store,
  ) => {
    const entries = new Map<string, unknown>();
    const witness: PluginBuildEnvironmentWitness.Record = new Map();
    const hash = () =>
      hashPluginBuildEnvironment(
        {
          update: (text) => {
            const [name, value] = JSON.parse(text) as [string, unknown];
            entries.set(name, value);
          },
        },
        binary,
        root,
        env,
        { readFile: (file) => fs.readFileSync(file) },
        witness,
        identities,
      );
    if (go === undefined) hash();
    else go.run(hash);
    return {
      entries,
      holds: () => PluginBuildEnvironmentWitness.holds(witness),
    };
  };
  const digest = (file: string): string =>
    `sha256:${crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex")}`;

  // 1. The launcher.
  const nowhere = new AuthoredGoTool(at("nowhere"));
  nowhere.reply = () => ({ error: new Error("ENOENT") });
  assert.equal(
    read({ PATH: at("empty") }, nowhere, "authored-go").entries.get("go"),
    "missing",
  );
  const store = PluginContentIdentities.open({
    cacheDir: at("cache"),
    env: {},
    projectRoot: root,
  });
  assert.ok(store);
  for (const writes of [0, 1, 3]) {
    const go = new AuthoredGoTool(at(`written-${writes}`));
    let left = writes;
    // The clock is asked between the first look at the file and its reading.
    class Clock extends Map<bigint, bigint> {
      public override get(): undefined {
        if (left > 0) {
          --left;
          fs.appendFileSync(go.binary, " written");
        }
      }
    }
    const { entries, holds } = read({ GOENV: "off" }, go, go.binary, {
      ...store,
      references: new Clock(),
    });
    assert.equal(left, 0);
    assert.equal(entries.get("go"), digest(go.binary), `${writes} writes`);
    assert.equal(holds(), writes === 0, `${writes} writes`);
  }

  // 2. The SDK of an installed platform package.
  const name = `@ttsc/${process.platform}-${process.arch}`;
  const manifest = at("installed", "package.json");
  const packaged = new AuthoredGoTool(at("installed", "bin", "go"));
  const describe = (value: string): void =>
    fs.writeFileSync(
      manifest,
      JSON.stringify({ name: value, version: "1.2.3" }),
    );
  describe(name);
  fs.writeFileSync(path.join(packaged.sdk, "VERSION"), "go1.27.0\n");
  const goRoot = (env: NodeJS.ProcessEnv = {}): string =>
    String(read({ GOENV: "off", ...env }, packaged).entries.get("GOROOT"));
  assert.match(goRoot(), /^sha256:/, "a compiler no package brought");
  const hooks = registerHooks({
    resolve: (request, context, next) =>
      request === `${name}/bin/go/bin/${path.basename(packaged.binary)}`
        ? { shortCircuit: true, url: pathToFileURL(packaged.binary).href }
        : next(request, context),
  });
  try {
    assert.equal(
      goRoot(),
      `packaged:${JSON.stringify([name, "1.2.3", "go1.27.0\n"])}`,
    );
    assert.match(goRoot({ GOROOT: packaged.sdk }), /^sha256:/);
    describe("@ttsc/another");
    assert.match(goRoot(), /^sha256:/, "another package");
  } finally {
    hooks.deregister();
  }

  // 3. The links of an SDK.
  const sdk = at("linked");
  fs.mkdirSync(path.join(sdk, "src"), { recursive: true });
  fs.writeFileSync(path.join(sdk, "src", "unit.go"), "package unit\n");
  const type = process.platform === "win32" ? "junction" : "dir";
  const identify = () => {
    const { entries, holds } = read({ GOROOT: sdk });
    return { holds, value: entries.get("GOROOT") };
  };
  const plain = identify();
  assert.equal(plain.holds(), true);
  const outside = path.join(sdk, "doc");
  fs.symlinkSync(path.join(sdk, "src"), outside, type);
  assert.equal(identify().value, plain.value, "Go builds nothing from doc");
  fs.unlinkSync(outside);
  const link = path.join(sdk, "src", "link");
  const target = at("target");
  fs.symlinkSync(target, link, type);
  const dangling = identify();
  assert.notEqual(dangling.value, plain.value);
  assert.equal(dangling.holds(), true, "an absence can be observed");
  fs.mkdirSync(target);
  assert.equal(dangling.holds(), false);
  assert.notEqual(identify().value, dangling.value);
  fs.unlinkSync(link);
  fs.symlinkSync(link, link, type);
  assert.equal(identify().holds(), false, "a link to itself says nothing");
  fs.unlinkSync(link);

  // 4. Windows and root refuse no reading by these modes.
  if (process.platform === "win32" || process.getuid?.() === 0) return;
  const closed = path.join(sdk, "src", "closed");
  fs.mkdirSync(closed);
  fs.writeFileSync(path.join(closed, "closed.go"), "package closed\n");
  assert.equal(identify().holds(), true);
  try {
    fs.chmodSync(closed, 0o000);
    assert.equal(identify().holds(), false, "a folder that cannot be listed");
    // Its names can be read, but no file behind them.
    fs.chmodSync(closed, 0o444);
    assert.throws(identify, { code: "EACCES" });
  } finally {
    fs.chmodSync(closed, 0o755);
  }
  const compiler = at("compiler");
  fs.writeFileSync(compiler, "compiler", { mode: 0o111 });
  assert.equal(
    read({ CC: compiler }).entries.get("CC"),
    `${compiler}\0command:unreadable:${compiler}`,
  );
}
