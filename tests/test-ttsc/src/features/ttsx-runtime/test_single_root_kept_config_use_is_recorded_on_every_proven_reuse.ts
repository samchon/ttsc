import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import { SingleRootConfigPlacement } from "../../../../../packages/ttsc/src/launcher/internal/SingleRootConfigPlacement";
import { buildSingleRootProject } from "../../../../../packages/ttsc/src/launcher/internal/buildSingleRootProject";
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
 * @evidence contracts/testing.md#independent-expectations The config is set ten days back, inside the thirty-day entry age so collection keeps it, and a recorded use moves it past that by construction.
 * @evidence contracts/testing.md#distinguishing-cases A fresh build left for parking must keep the old time and its adoption must still be proven, while an adoption and a restore must each move it; a saved park request or receipt tells the three routes apart.
 * @evidence contracts/testing.md#execution-ownership The test owns its temporary project, stores and run directories, and links the workspace compiler into the project, as an installation does.
 */
export async function test_single_root_kept_config_use_is_recorded_on_every_proven_reuse(): Promise<void> {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsx-kept-use-"));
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
  ): void => {
    const emitDir = path.join(runtime.runDir, "emit");
    buildSingleRootProject({
      source,
      tsconfig: config,
      projectRoot: project,
      key: name,
      emitDir,
      checked: true,
      role: "entry",
      runtime,
    });
    // A restored build is placed as its bundle, the others as files.
    assert.notDeepEqual(fs.readdirSync(emitDir), [], `${name} places a build`);
  };
  const parks = (runDir: string): string[] => {
    try {
      return fs.readdirSync(path.join(runDir, "parks"));
    } catch {
      return [];
    }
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
  const age = (): void => fs.utimesSync(kept(), tenDaysAgo, tenDaysAgo);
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
  assert.equal(parks(fresh).length, 1, "the fresh build is left for parking");
  assert.equal(used(), false, "the unproven build leaves the config as it was");

  // 3. Its adoption is proven and records the use.
  RuntimeBuildCache.parkRequested(fresh, parked);
  const adopting = path.join(root, "adopting-run");
  build("adopt", { directory: parked, runDir: adopting, parkIn: adopting });
  assert.equal(parks(adopting).length, 1, "the parked build is adopted");
  assert.equal(used(), true, "the adoption records the use");

  // 4. A restore records the use.
  age();
  const restoring = path.join(root, "restoring-run");
  build("restore", { directory: stored, runDir: restoring, parkIn: restoring });
  assert.deepEqual(parks(restoring), [], "the stored build is restored");
  assert.equal(used(), true, "the restore records the use");
}
