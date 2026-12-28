import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { TtscCompiler } from "../../../../../packages/ttsc/src/TtscCompiler";
import { buildSingleRootProject } from "../../../../../packages/ttsc/src/launcher/internal/buildSingleRootProject";
import { withCapturedTtscCacheCommand } from "../../internal/withCapturedTtscCacheCommand";

/**
 * Verifies the single-root configs ttsx keeps below a package's own config are
 * collected and cleaned.
 *
 * A checked build of an entry outside the project's include keeps its config in
 * the default cache root below the owning config, so the compiler searches the
 * same `@types`. In a pnpm workspace each package has its own `node_modules`,
 * so that root is the package's, not the workspace root that the run collects
 * and `ttsc clean` removes: every new script name added a file there that
 * nothing ever removed.
 *
 * 1. Leave a config unused past the entry age in the package's
 *    `node_modules/.cache/ttsc/ttsx-configs`.
 * 2. A checked build of a script outside `include` keeps its own config there and
 *    collects the stale one.
 * 3. Build it again, after an edit of its config, and beside a second script. An
 *    unchanged config stays the same file. A folder at its name, and a file in
 *    the place of the part, leave the build with a config of its own.
 * 4. `ttsc clean` in the package removes the part, and so does
 *    `TtscCompiler.clean`, even with `TTSC_CACHE_DIR` naming another root. The
 *    command, with and without `--cache-dir`, also removes the recorded answers
 *    in the package's private temporary directory and nothing beside them.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the actual buildSingleRootProject, runTtsc clean and TtscCompiler.clean on a real workspace layout and observes only the files left in the package's cache.
 * @evidence contracts/testing.md#independent-expectations The expected directory is spelled from the package path and the documented layout names, and a forty-day-old modification time is past the thirty-day entry age by construction.
 * @evidence contracts/testing.md#distinguishing-cases A stale config and the build's own fresh one separate collection from wiping; an unchanged, an edited and a second root's config are separate; an occupied name and an unusable part stop at the missing compiler, as every other build here; the CLI and the API, with the default and another cache root, are each clean's own lane.
 * @evidence contracts/testing.md#execution-ownership The test owns its temporary workspace; the build is given a compiler path that does not exist, so it stops after keeping its config without starting a compiler, and the root is removed in finally.
 */
export function test_single_root_kept_configs_are_collected_and_cleaned(): void {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsx-kept-configs-")),
  );
  try {
    fs.writeFileSync(path.join(root, "package.json"), '{"private":true}');
    fs.writeFileSync(
      path.join(root, "pnpm-workspace.yaml"),
      "packages:\n  - packages/*\n",
    );
    const pkg = path.join(root, "packages", "app");
    fs.mkdirSync(path.join(pkg, "node_modules"), { recursive: true });
    fs.mkdirSync(path.join(pkg, "scripts"));
    fs.writeFileSync(path.join(pkg, "package.json"), '{"name":"app"}');
    fs.writeFileSync(
      path.join(pkg, "tsconfig.json"),
      '{"compilerOptions":{"module":"commonjs"},"include":["src"]}\n',
    );
    const script = path.join(pkg, "scripts", "run.ts");
    fs.writeFileSync(script, "export {};\n");

    // 1. The package's own default cache root holds them, and 2. keeping a
    //    config there collects the part.
    const kept = path.join(
      pkg,
      "node_modules",
      ".cache",
      "ttsc",
      "ttsx-configs",
    );
    fs.mkdirSync(kept, { recursive: true });
    const stale = path.join(kept, ".ttsx-entry.stale.tsconfig.json");
    fs.writeFileSync(stale, "{}\n");
    const longAgo = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
    fs.utimesSync(stale, longAgo, longAgo);
    /** Build a source as far as the compiler that is missing. */
    const build = (source: string): void =>
      assert.throws(
        () =>
          buildSingleRootProject({
            source,
            tsconfig: path.join(pkg, "tsconfig.json"),
            projectRoot: pkg,
            key: "kept",
            emitDir: path.join(root, "run", "emit"),
            checked: true,
            role: "entry",
            options: { binary: path.join(root, "missing-native-compiler") },
            runtime: {
              directory: path.join(root, "store"),
              runDir: path.join(root, "run"),
              defer: () => undefined,
            },
          }),
        /missing-native-compiler/,
      );
    /** Keep the config of a source, and list the kept ones. */
    const keep = (source: string): string[] => {
      build(source);
      return fs
        .readdirSync(kept)
        .filter((name) => name.includes(".tsconfig.json"));
    };
    const [own, ...others] = keep(script);
    assert.deepEqual(others, []);
    assert.notEqual(
      own,
      path.basename(stale),
      "the build keeps its own config there and collects the stale one",
    );

    // 3. A stored build is proven by the config's stamps, so the same config
    //    stays the same file. An edited one is replaced, and each root has one.
    const file = path.join(kept, own!);
    const written = fs.statSync(file, { bigint: true });
    const text = fs.readFileSync(file, "utf8");
    assert.deepEqual(keep(script), [own]);
    const again = fs.statSync(file, { bigint: true });
    assert.deepEqual(
      [again.ino, again.mtimeNs, again.ctimeNs],
      [written.ino, written.mtimeNs, written.ctimeNs],
    );
    fs.writeFileSync(file, "{}\n");
    assert.deepEqual(keep(script), [own]);
    assert.equal(fs.readFileSync(file, "utf8"), text);
    const second = path.join(pkg, "scripts", "second.ts");
    fs.writeFileSync(second, "export {};\n");
    assert.equal(keep(second).length, 2);
    assert.equal(fs.readFileSync(file, "utf8"), text);
    // Neither state of the part may cost the build, nor may it be replaced.
    fs.rmSync(file);
    fs.mkdirSync(file);
    build(script);
    assert.deepEqual(fs.readdirSync(file), []);
    fs.rmdirSync(file);
    const aside = path.join(root, "aside");
    fs.renameSync(kept, aside);
    fs.writeFileSync(kept, "occupied\n");
    build(script);
    assert.equal(fs.readFileSync(kept, "utf8"), "occupied\n");
    fs.rmSync(kept);
    fs.renameSync(aside, kept);
    assert.equal(keep(script).length, 2);
    // Dependencies above that place would join the config's type search.
    const foreign = path.join(path.dirname(kept), "node_modules");
    fs.mkdirSync(foreign);
    fs.rmSync(file);
    assert.equal(keep(script).includes(own!), false);
    fs.rmdirSync(foreign);

    // 4. Both clean lanes remove the part, and the command removes the recorded
    //    answers of the package's installation whatever cache it is given.
    const temporary = path.join(path.dirname(kept), "temp");
    const owned = path.join(temporary, "ttsc-owned-p1-00000000-aaaaaa");
    fs.mkdirSync(owned, { recursive: true });
    for (const selected of [
      [],
      ["--cache-dir", path.join(root, "elsewhere")],
    ]) {
      fs.mkdirSync(kept, { recursive: true });
      for (const name of [
        "ttsc-evidence-answers",
        "ttsc-formats",
        "ttsc-graphs",
        "ttsc-lint-config-cache",
      ])
        fs.mkdirSync(path.join(temporary, name));
      const cli = withCapturedTtscCacheCommand(root, [
        "clean",
        "--cwd",
        pkg,
        ...selected,
      ]);
      assert.equal(cli.status, 0, cli.stderr);
      assert.equal(fs.existsSync(kept), false, "ttsc clean removes it");
      assert.deepEqual(fs.readdirSync(temporary), [path.basename(owned)]);
    }
    fs.mkdirSync(kept, { recursive: true });
    fs.writeFileSync(path.join(kept, ".ttsx-entry.x.tsconfig.json"), "{}\n");
    new TtscCompiler({
      cwd: pkg,
      env: {
        TTSC_CACHE_DIR: path.join(root, "elsewhere"),
        TTSC_GO_CACHE_DIR: "",
        GOCACHE: "",
      },
    }).clean();
    assert.equal(fs.existsSync(kept), false, "TtscCompiler.clean removes it");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
