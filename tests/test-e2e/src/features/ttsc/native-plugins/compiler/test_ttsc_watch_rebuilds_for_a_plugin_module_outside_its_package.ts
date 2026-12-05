import { TestProject } from "@ttsc/testing";

import { goPath } from "../../../../internal/ttsc/internal/plugin-corpus";
import {
  assert,
  fs,
  path,
  workspaceRoot,
} from "../../../../internal/ttsc/internal/toolchain";
import { WatchSession } from "../../../../internal/ttsc/internal/watch";

/**
 * Verifies `ttsc --watch` rebuilds when a plugin's Go module changes outside
 * the plugin's own package directory, and not when a directory the build passes
 * over does (samchon/ttsc#1492).
 *
 * A plugin's `source` may name a package anywhere below its module, and the
 * build copies and keys the whole module. The session watched the package
 * directory alone, so an edit to a sibling package the plugin imports, or to
 * the module's `go.mod`, changed the binary the next run would build while no
 * run started, and the session kept serving the old binary's output.
 *
 * 1. Copy the real source-plugin fixture with its `main` package moved to
 *    `cmd/plugin`, importing a sibling package `internal/mark` whose suffix it
 *    appends, and wait for the first build.
 * 2. Edit the sibling package, and require a rebuild whose output carries the new
 *    suffix, which only the new binary writes.
 * 3. Edit the module's `go.mod`, and require another rebuild.
 * 4. Write below the module's `node_modules`, and require no rebuild.
 *
 * @evidence contracts/testing.md#behavioral-verification Runs relocated cmd/plugin importing internal/mark. A sibling edit changes PLUGIN to PLUGIN-SIBLING. The candidate additionally requires external GOENV option and linker failures, repair, and lowercase output from a selected Go source edit. A go.mod build marker and node_modules quiet interval retain separate subscription observations.
 * @evidence contracts/testing.md#independent-expectations The Go module files copied into a native plugin determine its identity while skipped dependency trees do not. Authored suffix literals independently expose which rebuilt transform binary executes.
 * @evidence contracts/testing.md#distinguishing-cases Owns package-below-module, sibling Go code, go.mod and ignored node_modules. patch assertions establish deliberate fixture inputs before the real transformed-output assertions.
 * @evidence contracts/testing.md#execution-ownership The scenarios batch runs the native module transition. The Linux arm64 watch-native-go-inputs receipt also enables the selected-source and external Go option recovery transitions.
 * @evidence contracts/e2e.md#necessary-boundary The module-root watch must invalidate/build/select a real Go plugin and deliver changed output, which source-hash or watch-classifier units cannot establish.
 * @evidence contracts/e2e.md#shared-execution One watch session/private artifact cache batches initial and changed binaries plus an ignored edit. Changed module bytes require a different keyed state; output suffixes observe selected behavior, not independently loaded image or exact build/process/Program totals. Suite Go objects and selected built host are reusable preparations, not asserted cache hits.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity Owned root/cache and child-only PATH/TTSC_CACHE_DIR isolate artifacts. Finally retains body and shutdown causes separately; the session names its separate cache in ownedInputRoots so unresolved close retains both tracked inputs. Normal cleanup is not arbitrary descendant retirement or forced-interruption proof. Ignored edit observes only a 3000ms quiet interval.
 * @evidence contracts/e2e.md#preserved-coverage Both original module outputs, go.mod rebuild and ignored-directory quiet remain. The candidate also retains the selected-source donor's option/linker failure and repair oracles, with the sibling suffix also present on its lowercase output.
 */
export const test_ttsc_watch_rebuilds_for_a_plugin_module_outside_its_package =
  async (options: { recoverGoEnvironment?: boolean } = {}): Promise<void> => {
    // Normal cleanup owns these allocations; failed shutdown retains both
    // source inputs and the separately tracked artifact cache.
    const root = TestProject.tmpdir("ttsc-watch-module-");
    const cache = TestProject.tmpdir("ttsc-watch-cache-");
    fs.cpSync(
      path.join(workspaceRoot, "packages", "ttsc", "test", "go-source-plugin"),
      root,
      { recursive: true },
    );
    const module = path.join(root, "go-plugin");
    const main = path.join(module, "cmd", "plugin", "main.go");
    const mark = path.join(module, "internal", "mark", "mark.go");
    const output = path.join(root, "dist", "main.js");
    fs.mkdirSync(path.dirname(main), { recursive: true });
    fs.writeFileSync(
      main,
      patch(fs.readFileSync(path.join(module, "main.go"), "utf8")),
      "utf8",
    );
    fs.rmSync(path.join(module, "main.go"));
    writeMark(mark, "");
    fs.mkdirSync(path.join(module, "node_modules", "pkg"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "plugin.cjs"),
      [
        'const path = require("node:path");',
        "",
        "module.exports = (context) => ({",
        '  name: "go-source-plugin",',
        '  source: path.resolve(context.dirname, "go-plugin", "cmd", "plugin"),',
        "});",
        "",
      ].join("\n"),
      "utf8",
    );
    const localGo = goPath();
    const goInputs = options.recoverGoEnvironment
      ? TestProject.tmpdir("ttsc-watch-goenv-")
      : undefined;
    const goenv =
      goInputs === undefined ? undefined : path.join(goInputs, "env");
    if (goenv !== undefined)
      fs.writeFileSync(goenv, "GOFLAGS=-ttsc-invalid-go-option\n");
    const session = new WatchSession(root, {
      ownedInputRoots: goInputs === undefined ? [cache] : [cache, goInputs],
      env: {
        ...(localGo === undefined ? {} : { PATH: localGo }),
        ...(goenv === undefined
          ? {}
          : { GOENV: goenv, GOFLAGS: undefined, GOTOOLCHAIN: "local" }),
        TTSC_CACHE_DIR: cache,
      },
    });
    const failures: unknown[] = [];
    let count = 0;
    let offset = 0;
    const observe = async () => {
      await session.waitForBuilds(++count);
      await session.waitForIdle();
      const transcript = session.transcript();
      const cycle = transcript.slice(offset);
      offset = transcript.length;
      return cycle;
    };
    try {
      if (goenv !== undefined) {
        const metadata = await observe();
        assert.match(
          metadata,
          /reading go\.mod for plugin "go-source-plugin" failed/,
        );
        assert.match(metadata, /ttsc-invalid-go-option/);
        assert.match(metadata, /\[ttsc\] watch build failed/);
        await session.waitForQuiet();
        fs.writeFileSync(
          goenv,
          "GOFLAGS=-ldflags=-ttsc-invalid-linker-option\n",
        );
        const linker = await observe();
        assert.match(linker, /via "go build" failed/);
        assert.match(linker, /ttsc-invalid-linker-option/);
        assert.match(linker, /\[ttsc\] watch build failed/);
        await session.waitForQuiet();
        fs.writeFileSync(goenv, "");
      }
      // 1. The first build, through the moved package.
      assert.match(await observe(), /\[ttsc\] watch build complete/);
      assert.match(fs.readFileSync(output, "utf8"), /"PLUGIN"/);

      // 2. A sibling package of the module.
      writeMark(mark, "-SIBLING");
      await observe();
      assert.match(fs.readFileSync(output, "utf8"), /"PLUGIN-SIBLING"/);

      // 3. The module's own go.mod.
      fs.appendFileSync(path.join(module, "go.mod"), "\n// watched\n", "utf8");
      await observe();

      // 4. A directory the build passes over.
      fs.writeFileSync(
        path.join(module, "node_modules", "pkg", "index.js"),
        "module.exports = 1;\n",
        "utf8",
      );
      await session.waitForQuiet(3_000);
      if (goenv !== undefined) {
        const original = fs.readFileSync(main, "utf8");
        const lower = original.replace(
          "strings.ToUpper(value)",
          "strings.ToLower(value)",
        );
        assert.notEqual(lower, original);
        fs.writeFileSync(main, lower);
        assert.match(await observe(), /\[ttsc\] watch build complete/);
        const lowered = fs.readFileSync(output, "utf8");
        assert.match(lowered, /"plugin-SIBLING"/);
        assert.doesNotMatch(lowered, /"PLUGIN-SIBLING"|goUpper\(/);
      }
    } catch (error) {
      failures.push(error);
    } finally {
      try {
        await session.close();
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1)
      throw new AggregateError(
        failures,
        "Native source watch and shutdown failed",
      );
  };

/** Make the fixture's `main` package append the sibling package's suffix. */
function patch(source: string): string {
  const imported = source.replace(
    "import (\n",
    'import (\n  "go-source-plugin/internal/mark"\n',
  );
  const appended = imported.replace(
    "value = strings.ToUpper(value)",
    "value = strings.ToUpper(value) + mark.Suffix()",
  );
  assert.notEqual(appended, imported, "the fixture's uppercase step moved");
  assert.notEqual(imported, source, "the fixture's import block moved");
  return appended;
}

function writeMark(file: string, suffix: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    [
      "package mark",
      "",
      "// Suffix is what the plugin appends to every value it uppercases.",
      "func Suffix() string {",
      `  return ${JSON.stringify(suffix)}`,
      "}",
      "",
    ].join("\n"),
    "utf8",
  );
}
