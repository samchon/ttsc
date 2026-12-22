import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { createConfigLoaderTempDirectory } from "../../../../../packages/lint/src/createTtscPlugin";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies cross-volume lint config scratch stays below a cache directory that
 * existed before a descriptor could observe missing project files, so creating
 * and removing an evaluator leaves the metadata a descriptor witnessed intact.
 *
 * 1. Put a config, a blocked node_modules cache and a preexisting identities child
 *    in a project on the current Windows volume, and allocate in child
 *    processes whose environment names no ambient user temp.
 * 2. Prefer the identities child over another volume's temp, a temp above the
 *    project or an external config directory, leaving metadata unchanged.
 * 3. Contrast available, blocked, linked and absent nearest caches: an unusable
 *    cache yields to external temp or fails before any write beside the
 *    config.
 * 4. Compare temp and config volumes through junctions in either direction, and
 *    refuse an independent evaluator's ancestor temp inside this checkout.
 *
 * @evidence contracts/testing.md#behavioral-verification Child Node processes load the real scratch allocator through the unit loader and serve each allocation over IPC; the test checks native physical parents and ancestor metadata around creation and removal, and asserts each accepted owner has no temporary child afterward.
 * @evidence contracts/testing.md#independent-expectations Independently created cache entries define expected parents or safe refusal without project scratch. Native bigint project timestamps must stay fixed while entries change only below the preexisting identities child.
 * @evidence contracts/testing.md#distinguishing-cases Preexisting identities, absent record authority, descriptor-load versus independent strict-ancestor temp, an independent ancestor temp refused inside a marked checkout, identity and cache junctions, inside-project system temp, and each physical-temp/lexical-config volume relationship distinguish accepted same-volume storage from a cross-volume fallback.
 * @evidence contracts/testing.md#execution-ownership This Windows-specific source unit starts one allocator process per descriptor-load setting, each with the ambient temp variables withdrawn from its environment so this process's environment is untouched, over TestProject-owned temporary directories; it starts no compiler, evaluator, native plugin, or product host. A missing second writable volume omits only the physical cross-volume link cases.
 */
export async function test_lint_config_loader_uses_preexisting_cache_directory(): Promise<
  void | false
> {
  if (process.platform !== "win32") return false;

  // The case compares its ancestor's metadata, so no other case may share it.
  const parent = TestProject.tmpdir(
    "lint-config-scratch-",
    path.join(TestProject.WORKSPACE_ROOT, "node_modules", ".cache"),
  );
  const project = path.join(parent, "project");
  fs.mkdirSync(project);
  const config = path.join(project, "lint.config.ts");
  const identities = path.join(project, "identities");
  const nodeModules = path.join(project, "node_modules");
  const cache = path.join(nodeModules, ".cache");
  fs.writeFileSync(config, "export default {};\n", "utf8");
  fs.mkdirSync(identities);
  fs.mkdirSync(nodeModules);
  fs.writeFileSync(cache, "blocked");

  const projectVolume = path.parse(project).root;
  const otherVolumeTemp = projectVolume.toLowerCase().startsWith("c:")
    ? "D:\\unused-ttsc-temp"
    : "C:\\unused-ttsc-temp";
  const allocators: Allocator[] = [];
  try {
    const independent = await Allocator.start("0");
    allocators.push(independent);
    const descriptor = await Allocator.start("1");
    allocators.push(descriptor);
    const expectParent = async (
      systemTemp: string,
      recordRoot: string,
      expected: string,
      allocator: Allocator = independent,
    ): Promise<void> => {
      const beforeEntries = fs.existsSync(expected)
        ? fs.readdirSync(expected)
        : [];
      const directory = await allocator.allocate(
        config,
        systemTemp,
        recordRoot,
      );
      try {
        assert.equal(path.dirname(directory), fs.realpathSync.native(expected));
      } finally {
        fs.rmdirSync(directory);
      }
      assert.deepEqual(fs.readdirSync(expected), beforeEntries);
    };
    const expectExternalOrRefusal = async (
      systemTemp: string,
      recordRoot: string,
      owner: string = project,
    ): Promise<void> => {
      const before = fs.readdirSync(owner);
      let directory: string | undefined;
      try {
        directory = await independent.allocate(config, systemTemp, recordRoot);
      } catch (error) {
        assert.match(String(error), /no writable temporary directory on/);
      }
      if (directory !== undefined) {
        try {
          const relative = path.relative(
            fs.realpathSync.native(owner),
            directory,
          );
          assert.ok(
            path.isAbsolute(relative) ||
              relative === ".." ||
              relative.startsWith(`..${path.sep}`),
          );
        } finally {
          fs.rmdirSync(directory);
        }
      }
      assert.deepEqual(fs.readdirSync(owner), before);
    };

    const before = fs.statSync(project, { bigint: true });
    await expectParent(otherVolumeTemp, project, identities);
    const after = fs.statSync(project, { bigint: true });
    assert.equal(after.mtimeNs, before.mtimeNs);
    assert.equal(after.ctimeNs, before.ctimeNs);

    const beforeAncestor = fs.statSync(parent, { bigint: true });
    const ancestorScratch = await independent.allocate(
      config,
      parent,
      project,
      project,
    );
    try {
      assert.equal(
        path.dirname(ancestorScratch),
        fs.realpathSync.native(identities),
      );
    } finally {
      fs.rmdirSync(ancestorScratch);
    }
    const afterAncestor = fs.statSync(parent, { bigint: true });
    assert.equal(afterAncestor.mtimeNs, beforeAncestor.mtimeNs);
    assert.equal(afterAncestor.ctimeNs, beforeAncestor.ctimeNs);
    assert.deepEqual(fs.readdirSync(identities), []);
    // The ancestor lies inside this repository's marked project tree, which the
    // shared selector refuses whatever git ignores, so even an independent
    // evaluator must not leave scratch there.
    await expectExternalOrRefusal(parent, "", parent);

    const externalConfigDir = TestProject.tmpdir(
      "lint-external-config-",
      parent,
    );
    const externalConfig = path.join(externalConfigDir, "lint.config.ts");
    try {
      fs.writeFileSync(externalConfig, "export default {};\n", "utf8");
      const beforeExternal = fs.statSync(externalConfigDir, { bigint: true });
      const externalScratch = await independent.allocate(
        externalConfig,
        externalConfigDir,
        project,
        project,
      );
      try {
        assert.equal(
          path.dirname(externalScratch),
          fs.realpathSync.native(identities),
        );
      } finally {
        fs.rmdirSync(externalScratch);
      }
      const afterExternal = fs.statSync(externalConfigDir, { bigint: true });
      assert.equal(afterExternal.mtimeNs, beforeExternal.mtimeNs);
      assert.equal(afterExternal.ctimeNs, beforeExternal.ctimeNs);
      assert.deepEqual(fs.readdirSync(identities), []);
    } finally {
      if (fs.existsSync(externalConfig)) fs.unlinkSync(externalConfig);
      fs.rmdirSync(externalConfigDir);
    }

    await expectExternalOrRefusal(otherVolumeTemp, "");

    fs.rmdirSync(identities);
    fs.symlinkSync(project, identities, "junction");
    try {
      await expectExternalOrRefusal(otherVolumeTemp, project);
    } finally {
      fs.unlinkSync(identities);
    }

    fs.unlinkSync(cache);
    fs.mkdirSync(cache);
    await expectParent(otherVolumeTemp, "", cache);
    await expectParent(parent, "", cache, descriptor);
    await expectParent(
      parent,
      path.join(project, "unavailable-record-root"),
      cache,
    );
    fs.rmdirSync(cache);
    await expectParent(otherVolumeTemp, "", cache);
    fs.rmdirSync(cache);

    const sameVolumeTemp = path.join(project, "system-temp");
    fs.mkdirSync(sameVolumeTemp);
    await expectParent(sameVolumeTemp, "", cache);
    const sameVolumeAlias = path.join(project, "linked-same-volume-temp");
    fs.symlinkSync(sameVolumeTemp, sameVolumeAlias, "junction");
    try {
      await expectParent(sameVolumeAlias, "", cache);
    } finally {
      fs.unlinkSync(sameVolumeAlias);
    }

    const physicalOtherVolume =
      path.parse(fs.realpathSync.native(os.tmpdir())).root.toLowerCase() ===
      projectVolume.toLowerCase()
        ? undefined
        : TestProject.tmpdir("lint-config-other-volume-");
    if (physicalOtherVolume !== undefined) {
      const crossLexicalSamePhysical = path.join(
        physicalOtherVolume,
        "linked-same-physical-temp",
      );
      fs.symlinkSync(sameVolumeTemp, crossLexicalSamePhysical, "junction");
      try {
        await expectParent(crossLexicalSamePhysical, "", cache);
      } finally {
        fs.unlinkSync(crossLexicalSamePhysical);
      }
      fs.rmdirSync(cache);
      fs.symlinkSync(physicalOtherVolume, cache, "junction");
      try {
        await expectExternalOrRefusal(otherVolumeTemp, "");
      } finally {
        fs.unlinkSync(cache);
      }
      fs.mkdirSync(identities);
      const linkedSystemTemp = path.join(project, "linked-system-temp");
      fs.symlinkSync(physicalOtherVolume, linkedSystemTemp, "junction");
      try {
        const beforeLinked = fs.statSync(project, { bigint: true });
        await expectParent(linkedSystemTemp, project, identities);
        const afterLinked = fs.statSync(project, { bigint: true });
        assert.equal(afterLinked.mtimeNs, beforeLinked.mtimeNs);
        assert.equal(afterLinked.ctimeNs, beforeLinked.ctimeNs);
        await expectParent(linkedSystemTemp, "", cache);
      } finally {
        fs.unlinkSync(linkedSystemTemp);
      }
    }
  } finally {
    await Promise.all(allocators.map((allocator) => allocator.close()));
  }
}

/**
 * A child Node process that runs the real allocator for this test. The
 * allocator reads the descriptor-load flag and the ambient user temp from its
 * own environment, so each setting is a process started with that environment.
 */
interface Allocator {
  allocate(
    ...args: Parameters<typeof createConfigLoaderTempDirectory>
  ): Promise<string>;
  close(): Promise<void>;
}
namespace Allocator {
  /** The ambient user temp variables the allocator tries before the cache. */
  const AMBIENT = new Set(["TMPDIR", "TMP", "TEMP", "LOCALAPPDATA"]);

  /**
   * Start an allocator whose environment withdraws the ambient user temp, so
   * each case decides between the locations it names, whatever volume this
   * checkout and the runner's temp share.
   */
  export async function start(descriptorLoad: "0" | "1"): Promise<Allocator> {
    const source = path.join(
      TestProject.WORKSPACE_ROOT,
      "packages",
      "lint",
      "src",
      "createTtscPlugin.ts",
    );
    const loader = new URL(
      "../../../../../config/register-unit-loader.mjs",
      import.meta.url,
    ).href;
    const script = [
      `const { createConfigLoaderTempDirectory } = require(${JSON.stringify(source)});`,
      "process.on('message', (args) => {",
      "  let reply;",
      "  try { reply = { directory: createConfigLoaderTempDirectory(...args) }; }",
      "  catch (error) { reply = { error: String(error) }; }",
      "  process.send(reply);",
      "});",
      "process.send({ ready: true });",
    ].join("\n");
    const env: NodeJS.ProcessEnv = Object.fromEntries(
      Object.entries(process.env).filter(
        ([name]) => !AMBIENT.has(name.toUpperCase()),
      ),
    );
    // libuv gives a Windows child its parent's TEMP when the environment
    // omits it, so an empty value withdraws each variable.
    for (const name of AMBIENT) env[name] = "";
    env.TTSC_PLUGIN_DESCRIPTOR_LOAD = descriptorLoad;
    const child = childProcess.spawn(
      process.execPath,
      ["--import", loader, "-e", script],
      {
        env,
        stdio: ["ignore", "inherit", "inherit", "ipc"],
        windowsHide: true,
      },
    );
    const reply = <T>(): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        const onMessage = (message: T): void => {
          child.off("exit", onExit);
          resolve(message);
        };
        const onExit = (code: number | null, signal: string | null): void => {
          child.off("message", onMessage);
          reject(new Error(`allocator exited: ${code ?? signal}`));
        };
        child.once("message", onMessage);
        child.once("exit", onExit);
      });
    const exited = new Promise<void>((resolve) =>
      child.once("exit", () => resolve()),
    );
    try {
      await reply<{ ready: true }>();
    } catch (error) {
      child.kill();
      throw error;
    }
    return {
      allocate: async (...args) => {
        const answer = reply<{ directory?: string; error?: string }>();
        child.send(args);
        const { directory, error } = await answer;
        if (error !== undefined) throw new Error(error);
        return directory!;
      },
      close: async () => {
        if (child.connected) child.disconnect();
        await exited;
      },
    };
  }
}
