import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { fallbackToolDirectory } from "../../../../packages/unplugin/src/core/bridge/fallbackToolDirectory";
import { hostToolDirectory } from "../../../../packages/unplugin/src/core/bridge/hostToolDirectory";
import { membershipRecordDigest } from "../../../../packages/unplugin/src/core/bridge/membershipRecordDigest";
import { openHostWatchBridge } from "../../../../packages/unplugin/src/core/bridge/openHostWatchBridge";
import { projectRecordDigest } from "../../../../packages/unplugin/src/core/bridge/projectRecordDigest";
import { projectRecordFile } from "../../../../packages/unplugin/src/core/bridge/projectRecordFile";
import { readProjectRecordFile } from "../../../../packages/unplugin/src/core/bridge/readProjectRecordFile";
import { refreshProjectRecordFiles } from "../../../../packages/unplugin/src/core/bridge/refreshProjectRecordFiles";
import { writeProjectRecordFile } from "../../../../packages/unplugin/src/core/bridge/writeProjectRecordFile";
import { farmRecordFallback } from "../../../../packages/unplugin/src/core/farm/farmRecordFallback";
import { resolveOptions } from "../../../../packages/unplugin/src/core/options/resolveOptions";
import { rollupDeliveryOptions } from "../../../../packages/unplugin/src/core/rollup/rollupDeliveryOptions";
import { createAliasPaths } from "../../../../packages/unplugin/src/core/transform/alias/createAliasPaths";
import { createHostPathIdentityContext } from "../../../../packages/unplugin/src/core/transform/filesystem/createHostPathIdentityContext";
import { pathIdentityKey } from "../../../../packages/unplugin/src/core/transform/filesystem/pathIdentityKey";
import { hostInputStateHash } from "../../../../packages/unplugin/src/core/transform/inputs/hostInputStateHash";
import { walkProjectInputs } from "../../../../packages/unplugin/src/core/transform/project/walkProjectInputs";
import { captureCompilerArguments } from "../../../../packages/unplugin/src/core/transform/tsconfig/captureCompilerArguments";
import { resolveCompilerEnvironment } from "../../../../packages/unplugin/src/core/transform/tsconfig/resolveCompilerEnvironment";
import { readProjectMembershipPolicy } from "../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";
import { TestFailureLedger } from "../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../utils/src/TestProject";
import { createPluginIn } from "../internal/createPluginIn";

/**
 * Verifies a build start proves the project records of its tool directory only
 * for a host whose own cache the adapter cannot answer module by module, and
 * that Rollup proves the record of each project whose module it is about to
 * serve from its cache, once per build (samchon/ttsc#1481).
 *
 * Every build start proved every record of the tool directory, one per tsconfig
 * ever built from that root, and grew with each. The proof exists for a host
 * that restores a module without running the adapter. webpack, Rspack, and Farm
 * do so from caches that say nothing of which projects they hold, and webpack's
 * and Rspack's key a module by neither the tsconfig nor the options it was
 * compiled under, measured, so they prove every record still. Rollup asks
 * before it serves each module from the cache it was handed, which names the
 * module's record (samchon/ttsc#1491), and a dev server keeps no module across
 * a restart.
 *
 * 1. In a root of its own, write the records of two projects whose recorded
 *    declarations were edited since, and assert the build starts of Rollup and
 *    of a Vite dev server without a watcher leave both records where they are.
 * 2. Seed Farm's private fallback with a stale record and an unchanged record
 *    whose generated Go workspace needs replay. Start its configured build, and
 *    assert it proves those and the stale records below its root, where Farm
 *    keeps its records like every host (samchon/ttsc#1942).
 * 3. Write both records again, start Rollup, and ask whether a module of the first
 *    project it would serve from its cache must run; assert it must, its record
 *    moved and the other's did not, and asking for another module of the same
 *    project proves the record no more.
 * 4. Start webpack and Rspack over a stale record that cannot be written, and over
 *    aliased, missing and empty record directories, and assert the first two
 *    refuse the restoration and the others start.
 *
 * @evidence contracts/testing.md#behavioral-verification The plugin's own buildStart leaves two stale records untouched for Rollup/Vite serve, refreshes every record below the root and in the fallback for Farm, and Rollup cache lookup proves only its named project once.
 * @evidence contracts/testing.md#independent-expectations Literal signal zero/one expectations and independently edited declaration bytes specify which host must prove which record; no cached compiler output generates the oracle.
 * @evidence contracts/testing.md#distinguishing-cases Rollup, Vite serve with watch null and Farm differ by cache ownership; two projects distinguish global proof from per-module proof and repeated same-project lookup. An unchanged record with a generated Go workspace replay requirement also moves on Farm startup. Opaque cache startup accepts ordinary missing and empty directories, refuses populated, empty, and dangling aliases, and reports a failed update to an existing stale record during detached and watching admission where native permissions enforce read-only files.
 * @evidence contracts/testing.md#execution-ownership Calls raw buildStart/configResolved/shouldTransformCachedModule against host doubles and temporary records. The directory the host runs in is an argument, and finally removes the unique Farm fixture storage. No bundler or compiler producer runs.
 */
export async function test_build_start_proves_records_only_for_a_cache_it_cannot_answer(): Promise<void> {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-unplugin-build-start-proof-"),
  );
  const tool = hostToolDirectory(root);
  const farmTool = farmRecordFallback(root);
  assert.ok(
    farmTool,
    "the fixture needs an external same-volume Farm record root",
  );
  const identities = createHostPathIdentityContext();
  const evidenced = (file: string) => ({
    identity: pathIdentityKey(file, identities),
    missing: false,
    state: { codec: "host" as const, hash: hostInputStateHash(file)! },
  });
  // A project whose record holds its declaration as it was before an edit.
  const project = (name: string) => {
    const directory = path.join(root, name);
    TestProject.writeFiles(directory, {
      "src/main.ts": 'import "./types";\nexport {};\n',
      "src/types.d.ts": `declare const ${name}: 1;\n`,
      "tsconfig.json": JSON.stringify({ include: ["src"] }),
    });
    const tsconfig = path.join(directory, "tsconfig.json");
    const declaration = path.join(directory, "src", "types.d.ts");
    const record = projectRecordFile(tool, tsconfig);
    const write = (target = tool, workspaceReplayRequired?: true) => {
      const file = projectRecordFile(target, tsconfig);
      fs.writeFileSync(declaration, `declare const ${name}: 1;\n`);
      const policy = readProjectMembershipPolicy(tsconfig);
      const walked = walkProjectInputs(directory, undefined, policy);
      writeProjectRecordFile(file, {
        compilerArguments: captureCompilerArguments(
          resolveCompilerEnvironment(),
        ),
        inputs: {
          [declaration]: evidenced(declaration),
          [tsconfig]: evidenced(tsconfig),
        },
        membership: {
          digest: membershipRecordDigest(policy, walked.directories),
          directories: walked.directories.map((entry) => entry.path),
          policy,
        },
        root: directory,
        signal: 0,
        tsconfig,
        ...(workspaceReplayRequired === true
          ? { workspaceReplayRequired }
          : {}),
      });
      if (workspaceReplayRequired !== true)
        fs.writeFileSync(declaration, `declare const ${name}: 2;\n`);
      return file;
    };
    write();
    return { directory, record, write };
  };
  const first = project("first");
  const second = project("second");
  const signal = (record: string) => readProjectRecordFile(record)?.signal;
  const rollup = { meta: { rollupVersion: "4", watchMode: false } };

  const ledger = new TestFailureLedger();
  const plugin = (meta: Parameters<typeof createPluginIn>[2]) =>
    createPluginIn(root, undefined, meta);
  try {
    // 1. Hosts whose caches the adapter answers, or that keep none.
    const provesNone = async (start: () => unknown): Promise<void> => {
      first.write();
      second.write();
      await start();
      assert.equal(signal(first.record), 0);
      assert.equal(signal(second.record), 0);
    };
    await ledger.rowAsync("Rollup proves none at its start", () =>
      provesNone(() =>
        plugin({ framework: "rollup" }).buildStart!.call(rollup as never),
      ),
    );
    await ledger.rowAsync("a dev server proves none", () =>
      provesNone(() => {
        const vite = plugin({ framework: "vite" });
        (vite.vite!.configResolved as (config: unknown) => void)({
          command: "serve",
          resolve: { alias: [] },
          root,
          server: { watch: null },
        });
        return vite.buildStart!.call(rollup as never);
      }),
    );

    // 2. A host with a cache of its own.
    first.write();
    second.write();
    const firstFarm = first.write(farmTool);
    const secondFarm = second.write(farmTool, true);
    await ledger.rowAsync("Farm", async () => {
      const farm = plugin({ framework: "farm" });
      (farm.farm!.configResolved as (config: unknown) => void)({ root });
      await farm.buildStart!.call({
        getNativeBuildContext: () => ({ context: {}, framework: "farm" }),
      } as never);
      assert.equal(signal(firstFarm), 1, "Farm proves every fallback record");
      assert.equal(signal(secondFarm), 1, "Farm must replay the Go workspace");
      // Farm keeps its records below its root like every host, and a record is
      // the project's, not one host's: whichever host starts proves it.
      assert.equal(signal(first.record), 1, "and every record below its root");
      assert.equal(
        signal(second.record),
        0,
        "a record that still holds stays, its declaration being restored",
      );
    });

    // 3. Rollup proves a record as it is about to serve its project's module.
    await ledger.rowAsync("Rollup serves a cached module", async () => {
      first.write();
      second.write();
      const serving = plugin({ framework: "rollup" });
      await serving.buildStart!.call(rollup as never);
      const current = rollupDeliveryOptions(
        resolveOptions(),
        createAliasPaths(undefined),
      );
      const environment = resolveCompilerEnvironment();
      const legacy = createHash("sha256")
        .update(
          JSON.stringify({
            aliasPaths: "{}",
            compilerEnvironment: JSON.stringify([
              environment.TTSC_TSGO_ARGS ?? null,
              environment.TTSC_TSGO_ARGS_CWD ?? null,
            ]),
            compilerOptions: "{}",
            project: null,
            projectRoot: null,
          }),
        )
        .digest("hex");
      const ask = (file: string, options = current) =>
        (
          serving.rollup!.shouldTransformCachedModule as (module: {
            id: string;
            meta: Record<string, unknown>;
          }) => boolean | null
        )({
          id: path.join(first.directory, "src", file),
          meta: {
            [serving.name]: {
              options,
              record: {
                digest: projectRecordDigest(fs.readFileSync(first.record)),
                file: first.record,
              },
            },
          },
        });
      assert.equal(ask("legacy.ts", legacy), true, "old metadata runs again");
      assert.equal(signal(first.record), 0, "old metadata reaches no replay");
      assert.equal(ask("main.ts"), true, "a module of a moved project runs");
      assert.equal(signal(first.record), 1, "its record was proven");
      assert.equal(signal(second.record), 0, "the other project's was not");
      assert.equal(
        ask("other.ts"),
        null,
        "a delivery that holds the record's bytes now is served",
      );
      assert.equal(signal(first.record), 1, "and is proven once per build");
    });

    // 4. Opaque caches cannot restore while an existing managed inventory
    // cannot be qualified, but an absent record already invalidates snapshots.
    assert.equal(fallbackToolDirectory(root), farmTool);
    const directory = path.dirname(firstFarm);
    const moved = path.join(farmTool, "moved-records");
    const opaque = (framework: "webpack" | "rspack") => {
      const compiler = {} as never;
      const restoring = plugin(
        framework === "webpack"
          ? { framework, webpack: { compiler } }
          : { framework, rspack: { compiler } },
      );
      return restoring.buildStart!.call({
        getNativeBuildContext: () => ({ framework, compiler }),
      } as never);
    };
    const before = fs.readFileSync(firstFarm);
    fs.chmodSync(firstFarm, 0o444);
    try {
      let readonly = false;
      try {
        fs.accessSync(firstFarm, fs.constants.W_OK);
      } catch {
        readonly = true;
      }
      if (readonly) {
        await assert.rejects(
          async () => opaque("webpack"),
          /cannot invalidate project record before cache restoration/,
        );
        const bridge = openHostWatchBridge(root, {}, true);
        try {
          assert.throws(
            () =>
              refreshProjectRecordFiles(
                farmTool,
                bridge,
                undefined,
                captureCompilerArguments(resolveCompilerEnvironment()).identity,
                true,
              ),
            /cannot invalidate project record before cache restoration/,
          );
        } finally {
          await bridge.close();
        }
        assert.deepEqual(fs.readFileSync(firstFarm), before);
      }
    } catch (cause) {
      ledger.add(new Error("a stale record it cannot move", { cause }));
    } finally {
      fs.chmodSync(firstFarm, 0o600);
    }
    fs.renameSync(directory, moved);
    const empty = path.join(farmTool, "empty-target");
    fs.mkdirSync(empty, { mode: 0o700 });
    try {
      for (const target of [
        moved,
        empty,
        path.join(farmTool, "absent-target"),
      ]) {
        fs.symlinkSync(target, directory, "junction");
        try {
          const alias = `an alias of ${path.basename(target)}`;
          ledger.row(alias, () =>
            assert.equal(fallbackToolDirectory(root), undefined),
          );
          for (const framework of ["webpack", "rspack"] as const)
            await ledger.rowAsync(`${framework}: ${alias}`, () =>
              assert.rejects(
                async () => opaque(framework),
                /unsafe private project records prevent cache restoration/,
              ),
            );
        } finally {
          fs.unlinkSync(directory);
        }
      }
      assert.deepEqual(
        fs.readFileSync(path.join(moved, path.basename(firstFarm))),
        before,
      );
      for (const framework of ["webpack", "rspack"] as const)
        await ledger.rowAsync(`${framework}: no record directory`, async () =>
          opaque(framework),
        );
      fs.mkdirSync(directory, { mode: 0o700 });
      try {
        for (const framework of ["webpack", "rspack"] as const)
          await ledger.rowAsync(`${framework}: no record in it`, async () =>
            opaque(framework),
          );
      } finally {
        fs.rmdirSync(directory);
      }
    } finally {
      fs.renameSync(moved, directory);
    }
  } catch (cause) {
    ledger.add(new Error("the records of an opaque cache", { cause }));
  } finally {
    fs.rmSync(farmTool, { recursive: true, force: true });
  }
  ledger.throwIfFailed("a build start proved the wrong records");
}
