import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import * as mod from "../../../../../packages/vscode/src/serverResolution";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the VS Code extension finds the launcher and the project that own an
 * open file.
 *
 * A monorepo can install `ttsc` in one package only, and that package exports
 * nothing but its manifest. The project is the nearest configured directory
 * inside the workspace folder, so a file under `src/` does not start a server
 * there and a config above the folder is never used.
 *
 * 1. Lay out one workspace: an app with its own `ttsc`, a package with every
 *    config name, one with a variant only, one for scripts, and one with none,
 *    below a directory that holds a config.
 * 2. Resolve the launcher from the app's source directory, the app and the root,
 *    then through one link before and after an upgrade moved it, and from ttsc
 *    itself with and without its launcher.
 * 3. Resolve candidates for the configured packages and keep one owner per file.
 *
 * @evidence contracts/testing.md#behavioral-verification resolveTtscServerLauncher returns the app's launcher from two anchors, nothing from the root, skips a directory named package.json, rejects a directory launcher, normalizes an omitted version to empty string, and returns the version that a moved link names now; createResolutionCandidates returns the literal cwd, resolveFrom and tsconfig of each package and reuses a supplied identity context so repeated workspace boundary probes stay O(1); findProjectRoot stops at the workspace; filterNonOverlappingCandidates keeps the nested root alone.
 * @evidence contracts/testing.md#independent-expectations Expected paths are literals of the authored layout. Node itself refuses the deep launcher import with ERR_PACKAGE_PATH_NOT_EXPORTED, and the CLI's default config name is tsconfig.json.
 * @evidence contracts/testing.md#distinguishing-cases A nested install against a bare root, an exported manifest against a blocked subpath, a directory named package.json or bin.ttscserver against regular files, an omitted version against an explicit version, a link that Node has already resolved against its new target, the canonical config beside its variants against a variant beside a directory of the canonical name, a script config beside its variant, a removed directory and the top of the disk, an unconfigured package, the workspace itself and a start outside it below a config outside the workspace, and N against 2N workspace roots sharing one identity context.
 * @evidence contracts/testing.md#execution-ownership This unit runs the authored resolution functions in process over one temporary tree; no language client, launcher or compiler starts.
 */
export function test_vscode_server_resolution_finds_the_launcher_and_the_project() {
  const container = TestProject.physicalPath(
    TestProject.tmpdir("vscode-resolution-"),
  );
  const workspace = path.join(container, "workspace");
  const app = path.join(workspace, "packages", "app");
  const canonical = path.join(workspace, "packages", "canonical");
  const variant = path.join(workspace, "packages", "variant");
  const script = path.join(workspace, "packages", "script");
  const unconfigured = path.join(workspace, "unconfigured", "src");
  const ttsc = path.join(app, "node_modules", "ttsc");
  const launcher = path.join(ttsc, "lib", "launcher", "ttscserver.js");
  const files: [file: string, text: string][] = [
    // An upward walk that ignored the workspace folder would select this one.
    [path.join(container, "tsconfig.json"), "{}\n"],
    [path.join(workspace, "package.json"), '{"name":"workspace-root"}'],
    [path.join(app, "src", "main.ts"), "export {};\n"],
    [
      path.join(ttsc, "package.json"),
      JSON.stringify({
        name: "ttsc",
        bin: { ttscserver: "lib/launcher/ttscserver.js" },
        exports: { "./package.json": "./package.json" },
      }),
    ],
    [launcher, "module.exports = {};\n"],
    [path.join(canonical, "src", "main.ts"), "export {};\n"],
    [path.join(canonical, "jsconfig.json"), "{}\n"],
    [path.join(canonical, "tsconfig.app.json"), "{}\n"],
    [path.join(canonical, "tsconfig.json"), "{}\n"],
    [path.join(variant, "src", "main.ts"), "export {};\n"],
    [path.join(variant, "tsconfig.app.json"), "{}\n"],
    [path.join(script, "src", "main.ts"), "export {};\n"],
    [path.join(script, "jsconfig.app.json"), "{}\n"],
    [path.join(script, "jsconfig.json"), "{}\n"],
    // A directory with the name of a config is none.
    [path.join(variant, "tsconfig.json", "keep.txt"), ""],
    [path.join(unconfigured, "main.ts"), "export {};\n"],
  ];
  for (const [file, text] of files) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  const normalize = (value: string | undefined): string | undefined =>
    value === undefined ? undefined : path.normalize(value);

  assert.throws(
    () =>
      createRequire(path.join(app, "probe.cjs")).resolve(
        "ttsc/lib/launcher/ttscserver.js",
      ),
    { code: "ERR_PACKAGE_PATH_NOT_EXPORTED" },
  );
  for (const [anchor, expected] of [
    [app, launcher],
    [path.join(app, "src"), launcher],
    [workspace, undefined],
  ] as const)
    assert.equal(
      normalize(mod.resolveTtscServerLauncher(anchor)?.launcher),
      expected,
      `launcher from ${anchor}`,
    );
  assert.equal(
    mod.resolveTtscServerLauncher(app)?.version,
    "",
    "omitted manifest version normalizes to empty string",
  );

  // A directory masquerading as package.json is skipped in favor of a valid
  // ancestor install, and a directory at bin.ttscserver is rejected.
  const nestedShadow = path.join(app, "nested");
  fs.mkdirSync(
    path.join(nestedShadow, "node_modules", "ttsc", "package.json"),
    {
      recursive: true,
    },
  );
  assert.equal(
    normalize(mod.resolveTtscServerLauncher(nestedShadow)?.launcher),
    launcher,
    "a directory named package.json must not shadow an ancestor install",
  );
  const dirBin = path.join(container, "dir-bin");
  TestProject.writeFiles(dirBin, {
    "node_modules/ttsc/package.json": JSON.stringify({
      version: "1.0.0",
      bin: { ttscserver: "server-dir" },
    }),
    "node_modules/ttsc/server-dir/keep.txt": "",
  });
  assert.equal(
    mod.resolveTtscServerLauncher(dirBin),
    undefined,
    "a directory at bin.ttscserver is not a launcher",
  );

  // A package manager upgrades by pointing the same link at another directory.
  const link = path.join(variant, "node_modules", "ttsc");
  fs.mkdirSync(path.dirname(link));
  for (const version of ["1.0.0", "2.0.0"]) {
    const stored = path.join(container, "store", version);
    TestProject.writeFiles(stored, {
      "package.json": JSON.stringify({
        version,
        bin: { ttscserver: "server.js" },
      }),
      "server.js": "",
    });
    if (version !== "1.0.0") fs.unlinkSync(link);
    fs.symlinkSync(stored, link, "junction");
    assert.deepEqual(mod.resolveTtscServerLauncher(variant), {
      launcher: path.join(stored, "server.js"),
      version,
    });
  }

  // No node_modules directory holds ttsc inside ttsc, so only Node finds it. A
  // manifest without the bin entry means the place the launcher always had.
  const own = path.join(container, "own");
  const legacy = path.join(own, "lib", "launcher", "ttscserver.js");
  TestProject.writeFiles(own, {
    "package.json": JSON.stringify({
      name: "ttsc",
      version: "3.0.0",
      exports: { "./package.json": "./package.json" },
    }),
    "lib/launcher/ttscserver.js": "",
  });
  assert.deepEqual(mod.resolveTtscServerLauncher(own), {
    launcher: legacy,
    version: "3.0.0",
  });
  fs.rmSync(legacy);
  assert.equal(mod.resolveTtscServerLauncher(own), undefined);

  const candidateOf = (project: string) =>
    mod.createResolutionCandidates({
      activeFile: path.join(project, "src", "main.ts"),
      activeWorkspaceRoot: workspace,
      workspaceRoots: [workspace],
    })[0]!;
  for (const [project, config] of [
    [canonical, "tsconfig.json"],
    [variant, "tsconfig.app.json"],
    [script, "jsconfig.json"],
  ] as const) {
    const candidate = candidateOf(project);
    assert.equal(normalize(candidate.cwd), project);
    assert.equal(
      normalize(candidate.resolveFrom),
      path.join(project, "src"),
      "modules resolve from the file's own directory",
    );
    assert.equal(normalize(candidate.tsconfig), path.join(project, config));
  }
  // A file can outlive its directory, and a search can start at the top.
  assert.equal(
    normalize(mod.findProjectConfig(path.join(canonical, "gone"), workspace)),
    path.join(canonical, "tsconfig.json"),
  );
  assert.equal(
    mod.findProjectConfig(path.parse(workspace).root),
    undefined,
    "no project owns the whole disk",
  );
  // The config above the workspace folder serves neither a file without one,
  // nor the folder itself, nor a start outside the folder.
  assert.equal(mod.findProjectRoot(unconfigured, workspace), undefined);
  assert.equal(mod.findProjectRoot(container, workspace), undefined);
  assert.deepEqual(
    mod.createResolutionCandidates({
      activeFile: path.join(unconfigured, "main.ts"),
      activeWorkspaceRoot: workspace,
      workspaceRoots: [workspace],
    }),
    [unconfigured, workspace].map((resolveFrom) => ({
      cwd: workspace,
      resolveFrom,
      tsconfig: undefined,
    })),
  );

  // With a config of its own, the workspace becomes a second, outer candidate.
  fs.writeFileSync(path.join(workspace, "tsconfig.json"), "{}\n");
  const candidates = mod.createResolutionCandidates({
    activeFile: path.join(canonical, "src", "main.ts"),
    activeWorkspaceRoot: workspace,
    workspaceRoots: [workspace],
  });
  assert.ok(
    candidates.some((candidate) => normalize(candidate.cwd) === workspace),
  );
  assert.deepEqual(
    mod
      .filterNonOverlappingCandidates(candidates)
      .map((candidate) => normalize(candidate.cwd)),
    [canonical],
  );

  // Work-count guard: sharing one identity context across N and 2N lookups
  // probes the shared workspace root realpath once (O(1)), not once per call.
  const probeWorkspace = (count: number): number => {
    let workspaceRealpathCalls = 0;
    const normalizedWorkspace = path.resolve(workspace);
    const identities = mod.createServerRootPathIdentityContext(
      process.platform,
      {
        realpath: (candidate) => {
          if (path.resolve(candidate) === normalizedWorkspace) {
            workspaceRealpathCalls++;
          }
          return fs.realpathSync(candidate);
        },
      },
    );
    mod.createResolutionCandidates(
      {
        activeFile: path.join(canonical, "src", "main.ts"),
        activeWorkspaceRoot: workspace,
        workspaceRoots: Array.from({ length: count }, () => workspace),
      },
      identities,
    );
    return workspaceRealpathCalls;
  };
  assert.equal(probeWorkspace(4), 1, "workspace root probed once for 4 roots");
  assert.equal(probeWorkspace(8), 1, "workspace root probed once for 8 roots");
}
