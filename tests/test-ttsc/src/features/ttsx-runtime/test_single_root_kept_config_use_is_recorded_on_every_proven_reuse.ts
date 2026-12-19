import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import { SingleRootConfigPlacement } from "../../../../../packages/ttsc/src/launcher/internal/SingleRootConfigPlacement";
import { buildSingleRootProject } from "../../../../../packages/ttsc/src/launcher/internal/buildSingleRootProject";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a kept single-root config's use is recorded whenever a run reuses a
 * proven build, the register host's parking route included.
 *
 * The cache collection removes a kept config unused past the entry age, and a
 * removed config makes every later run of its root miss. A register host parks
 * its fresh builds instead of storing them, and the kept config's use was
 * skipped for its every run, so a host that restored or adopted a build left
 * the config to age out however often it ran.
 *
 * 1. A launcher run stores the root's build.
 * 2. A register run over an empty store leaves its fresh build for parking and
 *    leaves the config as it was: the build's proof still runs against stamps
 *    taken before its compile.
 * 3. Once the build is parked, a register run adopts it and records the use.
 * 4. A register run restores the stored build and records the use.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the actual buildSingleRootProject with the project's installed TypeScript-Go, parks through RuntimeBuildCache.parkRequested as the run owner does, and observes the kept config's modification time and the run directories' park requests.
 * @evidence contracts/testing.md#independent-expectations The config is set ten days back, inside the thirty-day entry age so collection keeps it, and a recorded use moves it past that by construction. Each aging settles before the next build mints its clock reference, as a use ten days old has, so no build is judged by a change in its reference's tick on any filesystem clock.
 * @evidence contracts/testing.md#distinguishing-cases A fresh build left for parking must keep the old time and its adoption must still be proven, while an adoption and a restore must each move it; a fresh park request carries no adopted directory, an adoption's receipt carries one and a restore saves none, which tells the three routes apart. The restore reads the build the first run stored right after writing the kept config, which that write's settling lets it store.
 * @evidence contracts/testing.md#execution-ownership The test owns its temporary project, stores, run and probe directories below the checkout's ignored `.cache`, on the workspace compiler's volume, and links that compiler into the project, as an installation does.
 */
export async function test_single_root_kept_config_use_is_recorded_on_every_proven_reuse(): Promise<void> {
  // On the workspace compiler's volume, as an installation is: a parked build
  // reading inputs on a volume with no clock reference of its own is refused
  // once by design, and this test is about the kept config's use.
  const root = TestProject.physicalPath(
    TestProject.tmpdir(
      "ttsx-kept-use-",
      path.join(TestProject.WORKSPACE_ROOT, ".cache"),
    ),
  );
  const project = path.join(root, "project");
  fs.mkdirSync(path.join(project, "node_modules"), { recursive: true });
  fs.mkdirSync(path.join(project, "src"));
  fs.mkdirSync(path.join(project, "scripts"));
  fs.writeFileSync(path.join(project, "package.json"), '{"name":"kept-use"}');
  const config = path.join(project, "tsconfig.json");
  fs.writeFileSync(
    config,
    JSON.stringify({
      compilerOptions: { module: "commonjs", strict: true, types: [] },
      include: ["src"],
    }),
  );
  fs.writeFileSync(path.join(project, "src", "index.ts"), "export {};\n");
  const source = path.join(project, "scripts", "run.ts");
  fs.writeFileSync(source, "export const answer: number = 42;\n");
  fs.symlinkSync(
    fs.realpathSync.native(
      path.join(TestProject.WORKSPACE_ROOT, "node_modules", "typescript"),
    ),
    path.join(project, "node_modules", "typescript"),
    process.platform === "win32" ? "junction" : "dir",
  );
  const build = (
    name: string,
    runtime: NonNullable<
      Parameters<typeof buildSingleRootProject>[0]["runtime"]
    >,
    checked = true,
  ): void => {
    const emitDir = path.join(runtime.runDir, "emit");
    buildSingleRootProject({
      source,
      tsconfig: config,
      projectRoot: project,
      key: name,
      emitDir,
      checked,
      role: checked ? "entry" : "root",
      runtime,
    });
    // A restored build is placed as its bundle, the others as files.
    assert.notDeepEqual(fs.readdirSync(emitDir), [], `${name} places a build`);
  };
  const parks = (runDir: string): RuntimeBuildCache.ParkRequest[] => {
    const directory = path.join(runDir, "parks");
    let names: string[];
    try {
      names = fs.readdirSync(directory);
    } catch {
      return [];
    }
    return names.map(
      (name) =>
        JSON.parse(
          fs.readFileSync(path.join(directory, name), "utf8"),
        ) as RuntimeBuildCache.ParkRequest,
    );
  };
  const tenDaysAgo = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
  const kept = (): string => {
    const directory = SingleRootConfigPlacement.keptDirectory(project);
    const files = fs
      .readdirSync(directory)
      .filter((name) => name.endsWith(".tsconfig.json"));
    assert.equal(files.length, 1, "one config is kept for the root");
    return path.join(directory, files[0]!);
  };
  // Aged as a config last used ten days ago, whose change has settled as such
  // a change has: a clock reference minted now is newer than both its stamps,
  // so the next build's reference is too.
  const age = (): void => {
    const file = kept();
    fs.utimesSync(file, tenDaysAgo, tenDaysAgo);
    const probes = path.join(root, "probes");
    for (const deadline = Date.now() + 10_000; ; ) {
      const stats = fs.lstatSync(file, { bigint: true });
      if (
        PluginContentIdentities.separable(
          PluginContentIdentities.mintReference(probes),
          stats,
          true,
        )
      )
        return;
      assert.ok(Date.now() < deadline, "the aged config settles");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1);
    }
  };
  const used = (): boolean =>
    fs.statSync(kept()).mtimeMs > tenDaysAgo.getTime() + 24 * 60 * 60 * 1000;

  // 1. A launcher run stores the build.
  const stored = path.join(root, "stored");
  let publication: RuntimeBuildCache.Publication | undefined;
  build("store", {
    directory: stored,
    runDir: path.join(root, "store-run"),
    defer: (deferred) => (publication = deferred),
  });
  assert.notEqual(publication, undefined, "the fresh build is deferred");
  for (;;) {
    const progress = publication!.step();
    if (progress === true) break;
    if (progress !== false) await progress;
  }

  // 2. A fresh build left for parking leaves the config as it was.
  age();
  const parked = path.join(root, "parked");
  const fresh = path.join(root, "fresh-run");
  build("fresh", { directory: parked, runDir: fresh, parkIn: fresh });
  const left = parks(fresh);
  assert.equal(left.length, 1, "the fresh build is left for parking");
  assert.equal(left[0]!.carried, undefined, "the build is fresh");
  assert.equal(used(), false, "the unproven build leaves the config as it was");

  // 3. Its adoption is proven and records the use.
  RuntimeBuildCache.parkRequested(fresh, parked);
  const adopting = path.join(root, "adopting-run");
  build("adopt", { directory: parked, runDir: adopting, parkIn: adopting });
  const adopted = parks(adopting);
  assert.equal(adopted.length, 1, "the adoption saves its receipt");
  assert.equal(
    typeof adopted[0]!.carried,
    "string",
    "the parked build is adopted, not built again",
  );
  assert.equal(used(), true, "the adoption records the use");

  // 4. A restore records the use.
  age();
  const restoring = path.join(root, "restoring-run");
  build("restore", { directory: stored, runDir: restoring, parkIn: restoring });
  assert.deepEqual(parks(restoring), [], "the stored build is restored");
  assert.equal(used(), true, "the restore records the use");

  // An emit-only root cannot borrow a checked receipt for the same input.
  const unchecked = path.join(root, "unchecked-run");
  build(
    "unchecked",
    { directory: stored, runDir: unchecked, parkIn: unchecked },
    false,
  );
  assert.equal(parks(unchecked).length, 1, "emit-only starts its own producer");
  RuntimeBuildCache.parkRequested(unchecked, stored);
  const next = path.join(root, "unchecked-next");
  build(
    "unchecked-next",
    { directory: stored, runDir: next, parkIn: next },
    false,
  );
  assert.equal(
    typeof parks(next)[0]?.carried,
    "string",
    "emit-only adopts its own build",
  );
}
