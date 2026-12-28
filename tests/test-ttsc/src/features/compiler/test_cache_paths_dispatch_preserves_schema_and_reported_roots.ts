import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { runTtsc } from "../../../../../packages/ttsc/src/launcher/internal/runTtsc";

/**
 * Verifies cache command parsing and reporting through its source dispatcher.
 *
 * The dispatcher interprets a real authored project manifest in process and
 * reports its paths without invoking a compiler. Exact status and stream text
 * distinguish schema refusals from a command that silently accepts everything.
 *
 * 1. Query canonical, mixed-case, project-alias and `TTSC_CACHE_DIR` env arguments
 *    with explicit and relocated roots.
 * 2. Require independently authored path fields for each successful query. Read
 *    the same roots as text, from a directory without a project.
 * 3. Reject attached/spaced JSON values and unsupported/unknown options with their
 *    literal errors, and a project that is not there.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls actual runTtsc and its private parseCachePathsArgs, project resolver and cache report operation. Four accepted argv/environment queries require status zero and literal cwd/project/cache/plugin/Go roots plus required, cacheable and accelerator arrays. Six invalid lists require status two, empty stdout and exact stderr.
 * @evidence contracts/testing.md#independent-expectations Expected path components, source provenance and complete error messages are authored literals from the cache command contract; one command's report is never used as another's oracle.
 * @evidence contracts/testing.md#distinguishing-cases Canonical and uppercase JSON/cwd/cache names contrast with JSON attached true, spaced false, unsupported binary and unknown options. Project alias -P selects the authored tsconfig while explicit flag, default and TTSC_CACHE_DIR-relocated cache roots are all checked.
 * @evidence contracts/testing.md#execution-ownership This direct source unit uses a temporary resolver input and streams of its own, spawns no command and builds no artifact. The whole command belongs here: its refusals, its report, its status and both streams.
 */
export function test_cache_paths_dispatch_preserves_schema_and_reported_roots(): void {
  const allocated = fs.mkdtempSync(
    path.join(os.tmpdir(), "ttsc-cache-source-"),
  );
  let stdout = "";
  let stderr = "";
  const failures: Error[] = [];
  const check = (argv: readonly string[], action: () => void): void => {
    try {
      action();
    } catch (cause) {
      failures.push(new Error(argv.join(" "), { cause }));
    }
  };
  const environment: NodeJS.ProcessEnv = {};
  const host = {
    environment,
    stderr: { write: (text: string) => (stderr += text) },
    stdout: { write: (text: string) => (stdout += text) },
  };
  try {
    const root = fs.realpathSync(allocated);
    fs.writeFileSync(path.join(root, "tsconfig.json"), '{"include":["src"]}');
    fs.writeFileSync(path.join(root, "pnpm-workspace.yaml"), "packages: []\n");
    fs.mkdirSync(path.join(root, "src"));
    fs.writeFileSync(
      path.join(root, "src", "main.ts"),
      "export const value = 1;\n",
    );
    const goRoot = path.join(root, "go-cache");
    environment.TTSC_GO_CACHE_DIR = goRoot;
    for (const [argv, cacheRoot] of [
      [
        ["--json", "--cwd", root, "--cache-dir", ".cache"],
        path.join(root, ".cache"),
      ],
      [
        ["--JSON", "--Cwd", root, "--CACHE-DIR", ".cache"],
        path.join(root, ".cache"),
      ],
      [
        ["--JSON", "--CWD", root, "-P", "tsconfig.json"],
        path.join(
          fs.realpathSync.native(root),
          "node_modules",
          ".cache",
          "ttsc",
        ),
      ],
    ] as const) {
      stdout = stderr = "";
      check(argv, () => {
        assert.equal(runTtsc(["cache", "paths", ...argv], host), 0);
        assert.equal(stderr, "");
        assert.deepEqual(JSON.parse(stdout), {
          cacheRoot,
          acceleratorRoots: [goRoot],
          cacheableRoots: [cacheRoot, goRoot],
          cwd: root,
          goBuildCacheRoot: goRoot,
          goBuildCacheSource: "TTSC_GO_CACHE_DIR",
          pluginCacheRoot: path.join(cacheRoot, "plugins"),
          projectRoot: root,
          requiredRoots: [path.join(cacheRoot, "plugins")],
        });
      });
    }
    const externalCache = path.join(root, "external-ttsc-cache");
    environment.TTSC_CACHE_DIR = externalCache;
    stdout = stderr = "";
    check(["--json", "--cwd", root, "(TTSC_CACHE_DIR)"], () => {
      assert.equal(
        runTtsc(["cache", "paths", "--json", "--cwd", root], host),
        0,
      );
      assert.equal(stderr, "");
      assert.deepEqual(JSON.parse(stdout), {
        cacheRoot: externalCache,
        acceleratorRoots: [goRoot],
        cacheableRoots: [externalCache, goRoot],
        cwd: root,
        goBuildCacheRoot: goRoot,
        goBuildCacheSource: "TTSC_GO_CACHE_DIR",
        pluginCacheRoot: path.join(externalCache, "plugins"),
        projectRoot: root,
        requiredRoots: [path.join(externalCache, "plugins")],
      });
    });
    // No config lies above the temporary directory itself.
    const bare = path.dirname(root);
    stdout = stderr = "";
    check([`--cwd=${bare}`], () => {
      assert.equal(
        runTtsc(["cache", "paths", `--cwd=${bare}`, "--cache-dir=own"], host),
        0,
      );
      assert.equal(stderr, "");
      assert.deepEqual(stdout.split("\n"), [
        "ttsc source-plugin cache paths:",
        `  cache root       ${path.join(bare, "own")}`,
        `  plugin binaries  ${path.join(bare, "own", "plugins")}`,
        `  go build cache   ${goRoot} (TTSC_GO_CACHE_DIR)`,
        "",
        "Persist this required cache to skip cold plugin rebuilds:",
        `  ${path.join(bare, "own", "plugins")}`,
        "Optionally persist this Go object accelerator for future cache misses:",
        `  ${goRoot}`,
        "",
      ]);
    });
    stdout = stderr = "";
    check(["-P", "absent.json"], () => {
      assert.equal(
        runTtsc(["cache", "paths", "--cwd", root, "-P", "absent.json"], host),
        2,
      );
      assert.equal(stdout, "");
      assert.match(stderr, /absent\.json/);
    });
    for (const [argv, expected] of [
      [["--cwd"], "ttsc: --cwd requires a value\n"],
      [
        ["--cache-dir", "--json"],
        'ttsc: --cache-dir requires a value (next token "--json" starts with "-")\n',
      ],
      [["--json=true"], "ttsc: --json does not take a value\n"],
      [["--json", "false"], 'ttsc: cache paths does not support "false"\n'],
      [["--binary", "tsgo"], 'ttsc: cache paths does not support "--binary"\n'],
      [
        ["--not-a-real-cache-option"],
        'ttsc: cache paths does not support "--not-a-real-cache-option"\n',
      ],
    ] as const) {
      stdout = stderr = "";
      check(argv, () => {
        assert.equal(runTtsc(["cache", "paths", ...argv], host), 2);
        assert.equal(stdout, "");
        assert.equal(stderr, expected);
      });
    }
  } finally {
    fs.rmSync(allocated, {
      recursive: true,
      force: true,
      maxRetries: 3,
      retryDelay: 100,
    });
  }
  if (failures.length)
    throw new AggregateError(failures, "cache dispatcher source cases failed");
}
