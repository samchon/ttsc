import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/lib/plugin/internal/source/PluginBuildEnvironmentWitness.js";
import { SourcePluginWorkspace } from "../../../../../packages/ttsc/lib/plugin/internal/source/SourcePluginWorkspace.js";
import { buildSourcePlugin } from "../../../../../packages/ttsc/lib/plugin/internal/source/buildSourcePlugin.js";
import { ensureExecutableGoToolchain } from "../../../../../packages/ttsc/lib/plugin/internal/source/ensureExecutableGoToolchain.js";
import { pluginBuildEnvironment } from "../../../../../packages/ttsc/lib/plugin/internal/source/pluginBuildEnvironment.js";
import { resolveGoCompiler } from "../../../../../packages/ttsc/lib/plugin/internal/source/resolveGoCompiler.js";
import { resolveSourceBuildCachePaths } from "../../../../../packages/ttsc/lib/plugin/internal/source/resolveSourceBuildCachePaths.js";
import { spawnGoTool } from "../../../../../packages/ttsc/lib/plugin/internal/source/spawnGoTool.js";
import { E2eProcessTrace } from "../../../../utils/src/E2eProcessTrace";
import { isOrdinarilyClosedReadonlyLauncher } from "../../../../utils/src/isOrdinarilyClosedReadonlyLauncher";
import { shellQuote } from "./internal/source-build";
import { verifyGeneratedWorkspaceBinary } from "./verifyGeneratedWorkspaceBinary";

/**
 * Owns the actual Go publication and input-motion fixture for
 * source.publication.
 */
export namespace SourcePublication {
  /**
   * Verify native source materialization, cache adoption and toolchain retries.
   *
   * The caller owns a new project root and its cleanup. A supplied Go object
   * cache shares unrelated compilation actions. The per-root dependency keeps
   * the first import and assembly observation genuinely cold.
   */
  export function verify(
    root: string,
    options: {
      goCache?: string;
      sdkDelegation?: { expectedAlternate?: string };
    } = {},
  ): { binary: string; root: string } {
    const container = path.join(root, "tools/source-publication");
    assert.equal(fs.existsSync(container), false);
    fs.mkdirSync(container, { recursive: true });
    const source = path.join(container, "project");
    // The authored root assembly input executes the SDK assembler; the
    // unique dependency import also gives this main package a cold action.
    const fixture = path.join(
      TestProject.WORKSPACE_ROOT,
      "packages",
      "ttsc",
      "test",
      "fixtures",
      "e2e",
      "plugin_source_state_holds_takes_a_digest_the_caller_vouches_for",
      "inputs-1",
    );
    SourcePluginWorkspace.materialize(fixture, source);
    // The source publication owns its default cache as an independent local
    // workspace even when this experiment lives below another workspace.
    // Unmarked installation fallback remains with the direct cache units.
    fs.copyFileSync(
      path.join(
        TestProject.WORKSPACE_ROOT,
        "tests/test-e2e/fixtures/ttsc/source-plugin/source-publication-workspace.yaml",
      ),
      path.join(source, "pnpm-workspace.yaml"),
    );
    const materializationInputs = path.join(
      TestProject.WORKSPACE_ROOT,
      "packages/ttsc/test/fixtures/e2e",
    );
    for (const filename of ["main.go", "go.mod", "asset.txt", "witness.s"])
      fs.copyFileSync(
        path.join(
          materializationInputs,
          "source-materialization-module",
          filename,
        ),
        path.join(source, filename),
      );
    const dependency = path.join(
      container,
      ...Array.from(
        { length: 4 },
        (_, index) => "module-depth-" + index + "-" + "x".repeat(40),
      ),
      "dependency",
    );
    assert.ok(
      dependency.length > 180,
      "the real imported workspace module must exceed the original deep-path boundary",
    );
    fs.mkdirSync(dependency, { recursive: true });
    for (const filename of ["dep.go", "go.mod"])
      fs.copyFileSync(
        path.join(
          materializationInputs,
          "source-materialization-dependency",
          filename,
        ),
        path.join(dependency, filename),
      );
    // A unique dependency identity gives the first -x observation a genuinely
    // cold helper while preserving the maintained package's authored bytes.
    const dependencyName =
      "example.com/batch-materialization-dependency-" +
      crypto.createHash("sha256").update(root).digest("hex").slice(0, 16);
    for (const target of [
      path.join(source, "main.go"),
      path.join(source, "go.mod"),
      path.join(dependency, "go.mod"),
    ]) {
      const original = fs.readFileSync(target, "utf8");
      assert.ok(
        original.includes("example.com/batch-materialization-dependency"),
      );
      fs.writeFileSync(
        target,
        original.replaceAll(
          "example.com/batch-materialization-dependency",
          dependencyName,
        ),
      );
    }
    const sourceMod = path.join(source, "go.mod");
    const moduleBytes = fs.readFileSync(sourceMod, "utf8");
    assert.ok(moduleBytes.includes("../dependency"));
    const dependencyRelative = path
      .relative(source, dependency)
      .replace(/\\/g, "/");
    fs.writeFileSync(
      sourceMod,
      moduleBytes.replace("../dependency", dependencyRelative),
    );
    for (const relative of [
      "vendor/local/value.go",
      "lib/helper.go",
      "dist/generated.go",
      "build/generated.go",
    ]) {
      const target = path.join(source, relative);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(
        path.join(source, "internal", "rules", "rule.go"),
        target,
      );
    }
    fs.writeFileSync(
      path.join(source, ".git"),
      "gitdir: ../.git/worktrees/plugin\n",
    );
    fs.mkdirSync(path.join(source, "notes~"));
    fs.writeFileSync(path.join(source, "notes~", "notes.txt"), "kept notes\n");
    fs.mkdirSync(path.join(container, "node_modules", "dependency"), {
      recursive: true,
    });
    fs.mkdirSync(path.join(source, "node_modules"), { recursive: true });
    assert.deepEqual(fs.readdirSync(path.join(source, "node_modules")), []);
    const tools = path.join(container, "tools");
    fs.mkdirSync(tools);
    const script = path.join(tools, "actual-go.cjs");
    fs.copyFileSync(
      path.join(
        TestProject.WORKSPACE_ROOT,
        "tests",
        "test-e2e",
        "fixtures",
        "ttsc",
        "source-plugin",
        "actual-go.cjs",
      ),
      script,
    );
    E2eProcessTrace.fixturePaths(tools, ["actual-go.cjs"]);
    const actualGo = resolveGoCompiler({
      ...process.env,
      TTSC_GO_BINARY: "",
    });
    ensureExecutableGoToolchain(actualGo.binary, actualGo.bundled);
    // A new executable supplies a real first-image-load boundary. Reusing the
    // already executed compiler would never distinguish #1596.
    const freshGo = path.join(tools, path.basename(actualGo.binary));
    fs.copyFileSync(actualGo.binary, freshGo);
    // This owned copy is mutated below; Windows copies the SDK's read-only
    // attribute too. Keep the selected SDK unchanged and make only the copy writable.
    fs.chmodSync(freshGo, 0o755);
    const freshGoEnv = {
      ...process.env,
      TTSC_GO_BINARY: freshGo,
      GOROOT: execFileSync(actualGo.binary, ["env", "GOROOT"], {
        encoding: "utf8",
        windowsHide: true,
      }).trim(),
    };
    const freshGoBytes = fs.readFileSync(freshGo);
    const beforeFirstImage = fs.statSync(freshGo, { bigint: true });
    let firstWitness = new Map<string, string>();
    let firstEnvironment = pluginBuildEnvironment(
      source,
      freshGoEnv,
      firstWitness,
    );
    assert.deepEqual(fs.readFileSync(freshGo), freshGoBytes);
    if (!PluginBuildEnvironmentWitness.holds(firstWitness)) {
      assert.equal(process.platform, "win32");
      // Windows may update the copied launcher's change stamp on its first
      // image load. Refuse that epoch and acquire a fresh observation.
      const otherInputs = new Map(firstWitness);
      assert.ok(otherInputs.delete(freshGo));
      assert.ok(PluginBuildEnvironmentWitness.holds(otherInputs));
      const afterFirstImage = fs.statSync(freshGo, { bigint: true });
      for (const field of ["dev", "ino", "mode", "size", "mtimeNs"] as const)
        assert.equal(afterFirstImage[field], beforeFirstImage[field], field);
      assert.notEqual(afterFirstImage.ctimeNs, beforeFirstImage.ctimeNs);
      firstWitness = new Map();
      firstEnvironment = pluginBuildEnvironment(
        source,
        freshGoEnv,
        firstWitness,
      );
    }
    assert.ok(
      PluginBuildEnvironmentWitness.holds(firstWitness),
      "the unchanged Go toolchain must establish a usable witness",
    );
    assert.deepEqual(fs.readFileSync(freshGo), freshGoBytes);
    const warmWitness = new Map<string, string>();
    assert.equal(
      pluginBuildEnvironment(source, freshGoEnv, warmWitness),
      firstEnvironment,
    );
    assert.ok(PluginBuildEnvironmentWitness.holds(warmWitness));
    const originalTime = fs.statSync(freshGo);
    fs.writeFileSync(
      freshGo,
      Buffer.concat([freshGoBytes, Buffer.from("changed")]),
    );
    assert.equal(
      PluginBuildEnvironmentWitness.holds(firstWitness),
      false,
      "changed compiler bytes must refute the build witness",
    );
    fs.writeFileSync(freshGo, freshGoBytes);
    fs.utimesSync(freshGo, originalTime.atime, originalTime.mtime);
    assert.equal(
      PluginBuildEnvironmentWitness.holds(firstWitness),
      false,
      "restoring bytes and mtime must not erase a changed compiler witness",
    );
    const go = path.join(tools, process.platform === "win32" ? "go.cmd" : "go");
    fs.writeFileSync(
      go,
      process.platform === "win32"
        ? `@echo off\r\nset "ERRORLEVEL="\r\n"${process.execPath}" "%~dp0actual-go.cjs" %*\r\nexit /b %errorlevel%\r\n`
        : `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(script)} "$@"\n`,
    );
    if (process.platform !== "win32") fs.chmodSync(go, 0o755);
    const invocations = path.join(container, "go-invocations.jsonl");
    const buildTrace = path.join(container, "go-build-actions.jsonl");
    const projectTemp = path.join(source, ".tmp");
    fs.mkdirSync(projectTemp);
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      TEMP: projectTemp,
      TMP: projectTemp,
      TMPDIR: projectTemp,
      GOTMPDIR: projectTemp,
      GOCACHE: options.goCache ?? "",
      TTSC_CACHE_DIR: "",
      TTSC_GO_CACHE_DIR: "",
      TTSC_GO_BINARY: go,
      TTSC_TEST_ACTUAL_GO: actualGo.binary,
      TTSC_TEST_GO_INVOCATIONS: invocations,
      TTSC_TEST_GO_BUILD_TRACE: buildTrace,
      TTSC_TEST_GO_TOOL_ROOT: freshGoEnv.GOROOT,
      GOFLAGS: "-trimpath=false",
    };
    // The self-rewriting witness probe must not make the Windows wrapper
    // hide a failed real Go command behind its appended comment commands.
    const assertGoCommandExits = (): void => {
      for (const errorlevel of [undefined, "0", "999"]) {
        const commandEnv = { ...env, ERRORLEVEL: errorlevel };
        const rejected = spawnGoTool(go, ["help", "ttsc-e2e-no-such-topic"], {
          cwd: tools,
          encoding: "utf8",
          env: commandEnv,
          windowsHide: true,
        });
        assert.equal(rejected.error, undefined);
        assert.equal(rejected.signal, null);
        assert.equal(rejected.status, 2);
        assert.match(rejected.stderr, /unknown help topic/);
        const accepted = spawnGoTool(go, ["version"], {
          cwd: tools,
          encoding: "utf8",
          env: commandEnv,
          windowsHide: true,
        });
        assert.equal(accepted.error, undefined);
        assert.equal(accepted.signal, null);
        assert.equal(accepted.status, 0);
        assert.match(accepted.stdout, /^go version /);
      }
    };
    assertGoCommandExits();
    // No changing attempt may publish a reusable toolchain reading or replace
    // an earlier witness. The launcher changes its own bytes during the
    // environment query that reports GOVERSION, then resumes normal operation.
    for (let reading = 0; reading < 2; reading += 1) {
      const moving = new Map<string, string>();
      pluginBuildEnvironment(
        source,
        {
          ...env,
          TTSC_TEST_GO_REWRITE_LAUNCHER: go,
        },
        moving,
      );
      assert.equal(
        PluginBuildEnvironmentWitness.holds(moving),
        false,
        "a compiler that changes during every environment query must remain refused",
      );
    }
    const recovered = new Map<string, string>();
    pluginBuildEnvironment(source, env, recovered);
    assert.ok(
      PluginBuildEnvironmentWitness.holds(recovered),
      "a fresh stable reading must recover without discarding earlier refusal",
    );
    assertGoCommandExits();
    const expected = path.join(source, "node_modules", ".cache", "ttsc");
    assert.equal(
      resolveSourceBuildCachePaths(source, undefined, env).root,
      expected,
    );
    const request = (
      root: string,
      cacheDir?: string,
      extraEnv: NodeJS.ProcessEnv = {},
      overlayDirs: string[] = [],
    ): string =>
      buildSourcePlugin({
        baseDir: root,
        env: {
          ...env,
          ...(cacheDir === undefined ? {} : { TTSC_CACHE_DIR: cacheDir }),
          ...extraEnv,
        },
        overlayDirs,
        pluginName: "canonical-source",
        quiet: true,
        source: root,
        ttscVersion: "1.0.0",
        tsgoVersion: "7.0.0-dev",
      });
    const goArguments = (): string[][] =>
      fs
        .readFileSync(invocations, "utf8")
        .trim()
        .split(/\r?\n/)
        .map((line) => JSON.parse(line) as string[]);
    const countBuilds = (): number =>
      goArguments().filter((args) => args[0] === "build").length;
    const buildActions = (): {
      cwd: string;
      stderr: string;
      status: number | null;
      signal: string | null;
      toolchainBefore: Record<string, string>;
      toolchainAfter: Record<string, string>;
      rewroteLauncher: boolean;
      poisonedRelease: boolean;
    }[] =>
      fs
        .readFileSync(buildTrace, "utf8")
        .trim()
        .split(/\r?\n/)
        .map((line) => JSON.parse(line));
    const compiledDependency = (record: { stderr: string }): boolean =>
      record.stderr
        .split(/\r?\n/)
        .some(
          (line) =>
            /[\\/]compile(?:\.exe)?\b/.test(line) &&
            line.includes(`-p ${dependencyName} `),
        );
    const executePublication = (binary: string, args: string[] = []) =>
      E2eProcessTrace.spawnSync(binary, args, {
        encoding: "utf8",
        windowsHide: true,
        env: {
          ...process.env,
          TTSC_E2E_SOURCE_MATERIALIZATION_PROBE: "2",
          ORPHAN_RACE_SOURCE: undefined,
          ORPHAN_RACE_DONE: undefined,
          ORPHAN_RACE_COMPILER: undefined,
        },
      });
    const assertPublishedOutput = (
      binary: string,
      value: "first" | "second",
    ): void => {
      const result = executePublication(binary);
      if (!isOrdinarilyClosedReadonlyLauncher(result))
        throw new Error(
          `Native publication did not close: ${binary} (${result.pid}, ${result.status}, ${result.signal})`,
          { cause: result.error },
        );
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stderr, `${value}\n`);
      assert.equal(
        result.stdout,
        `${value}|"embedded bytes\\n"|example.com/plugin/main.go\n`,
      );
    };
    const first = request(source);
    const coldActions = buildActions();
    const coldBuildCount = countBuilds();
    assert.equal(coldActions.length, coldBuildCount);
    assert.ok(coldBuildCount > 0 && coldBuildCount <= 3);
    const toolchainDiffers = (
      record: (typeof coldActions)[number],
      project: (metadata: string | undefined) => string | undefined,
    ): boolean => {
      const keys = new Set([
        ...Object.keys(record.toolchainBefore),
        ...Object.keys(record.toolchainAfter),
      ]);
      return [...keys].some(
        (key) =>
          project(record.toolchainBefore[key]) !==
          project(record.toolchainAfter[key]),
      );
    };
    const changedToolchain = (record: (typeof coldActions)[number]): boolean =>
      toolchainDiffers(record, (metadata) => metadata);
    // A new link to a tool, or its first start on Windows, moves only the
    // change time. The builder then reads the tool again and publishes when its
    // bytes are equal. The change time is the last field, so leave it out.
    const replacedToolchain = (record: (typeof coldActions)[number]): boolean =>
      toolchainDiffers(record, (metadata) =>
        metadata?.split(":").slice(0, 4).join(":"),
      );
    for (const [index, record] of coldActions.entries()) {
      assert.equal(record.status, 0, record.stderr);
      assert.equal(record.signal, null);
      const work = /^WORK=(.+)$/m.exec(record.stderr)?.[1]?.trim();
      assert.ok(
        work && path.isAbsolute(work),
        "Go must report its native work directory",
      );
      assert.equal(path.basename(path.dirname(work)), "go-build-output");
      assert.equal(
        fs.existsSync(work),
        false,
        "Go work must be gone after the command",
      );
      if (index === coldActions.length - 1)
        assert.equal(
          replacedToolchain(record),
          false,
          "publication needs a final epoch that kept its tools",
        );
      else
        assert.equal(
          changedToolchain(record),
          true,
          "each discarded native epoch needs a changed tool witness",
        );
      assert.equal(
        compiledDependency(record),
        index === 0,
        "only the first epoch compiles the unique dependency; retries retain valid Go object reuse",
      );
    }
    assert.deepEqual(fs.readdirSync(projectTemp), []);
    assert.ok(
      coldActions[0]!.stderr
        .split(/\r?\n/)
        .some(
          (line) =>
            /[\\/]asm(?:\.exe)?\b/.test(line) &&
            /(?:^|\s)-p main(?:\s|$)/.test(line) &&
            /[\\/]witness\.s(?:"|\s|$)/.test(line),
        ),
      "the cold main package must execute its authored witness.s with the actual assembler",
    );
    const physicalPlugins = fs.realpathSync.native(
      path.join(expected, "plugins"),
    );
    const physicalFirst = fs.realpathSync.native(first);
    const pluginRelative = path.relative(physicalPlugins, physicalFirst);
    assert.ok(
      pluginRelative.length > 0 &&
        !path.isAbsolute(pluginRelative) &&
        pluginRelative !== ".." &&
        !pluginRelative.startsWith(".." + path.sep),
      JSON.stringify({
        expected,
        first,
        physicalPlugins,
        physicalFirst,
        pluginRelative,
      }),
    );
    assert.ok(fs.existsSync(first));
    assert.equal(
      countBuilds(),
      coldBuildCount,
      "the cold request's actual epochs are independently witnessed",
    );
    assertPublishedOutput(first, "first");
    assert.equal(
      resolveSourceBuildCachePaths(source, undefined, env).root,
      expected,
    );
    const secondSource = path.join(container, "relocated");
    SourcePluginWorkspace.materialize(source, secondSource);
    const firstBytes = fs.readFileSync(first);
    const second = request(secondSource, expected);
    assert.equal(
      fs.realpathSync.native(second),
      physicalFirst,
      "equivalent source roots must share the published content identity",
    );
    assert.equal(
      countBuilds(),
      coldBuildCount,
      "the relocated request must not compile again",
    );
    assert.deepEqual(
      fs.readFileSync(second),
      firstBytes,
      "warm reuse must preserve pre-request artifact bytes",
    );
    const panic = executePublication(first, ["panic"]);
    assert.equal(panic.error, undefined);
    assert.equal(panic.signal, null);
    assert.equal(panic.status, 2);
    assert.match(panic.stderr, /panic: source-build-panic/);
    assert.ok(panic.stderr.includes("example.com/plugin/main.go:"));
    assert.equal(panic.stderr.includes(buildActions()[0]!.cwd), false);
    fs.unlinkSync(first);
    const rebuilt = request(secondSource, expected);
    assert.equal(
      fs.realpathSync.native(rebuilt),
      physicalFirst,
      "binary-only deletion must rebuild the unchanged content identity",
    );
    assert.equal(countBuilds(), coldBuildCount + 1);
    assertPublishedOutput(rebuilt, "first");
    const rebuiltBytes = fs.readFileSync(rebuilt);
    const initialActions = buildActions();
    assert.equal(initialActions.length, coldBuildCount + 1);
    assert.notEqual(
      initialActions[0]!.cwd,
      initialActions[coldBuildCount]!.cwd,
    );
    assert.equal(
      compiledDependency(initialActions[0]!),
      true,
      "the unique dependency must compile cold",
    );
    assert.equal(
      compiledDependency(initialActions[coldBuildCount]!),
      false,
      "unchanged dependency objects must survive a genuinely cold binary rebuild",
    );
    const dependencySource = path.join(dependency, "dep.go");
    const dependencyMod = path.join(dependency, "go.mod");
    const originalDependency = fs.readFileSync(dependencySource);
    const originalDependencyMod = fs.readFileSync(dependencyMod);
    const originalSourceMod = fs.readFileSync(sourceMod);
    try {
      const sourceModText = originalSourceMod.toString("utf8");
      assert.ok(sourceModText.includes(dependencyRelative));
      fs.writeFileSync(
        sourceMod,
        sourceModText.replace(
          dependencyRelative,
          JSON.stringify(dependency.replace(/\\/g, "/")),
        ),
      );
      const absolutePublication = request(source, expected);
      assert.equal(
        countBuilds(),
        coldBuildCount + 2,
        "the changed authored replace spelling is a distinct source identity",
      );
      assertPublishedOutput(absolutePublication, "first");
      const dependencyText = originalDependency.toString("utf8");
      assert.ok(dependencyText.includes('"first"'));
      fs.writeFileSync(
        dependencySource,
        dependencyText.replace('"first"', '"second"'),
      );
      const changed = request(source, expected);
      assert.notEqual(
        fs.realpathSync.native(changed),
        fs.realpathSync.native(absolutePublication),
        "changed external module bytes alone must publish a new content identity",
      );
      assert.equal(
        countBuilds(),
        coldBuildCount + 3,
        "one shared source graph rebuilds once for the external input transition",
      );
      assert.equal(
        compiledDependency(buildActions()[coldBuildCount + 2]!),
        true,
        "changed dependency bytes must produce a new Go object action",
      );
      assertPublishedOutput(changed, "second");
      // Use the maintained dependency bytes to form the malformed state;
      // restoration precedes the separate workspace-role transition.
      assert.ok(dependencyText.includes('return "first" }'));
      fs.writeFileSync(
        dependencySource,
        dependencyText.replace('return "first" }', "return"),
      );
      assert.throws(() => request(source, expected), /syntax error/);
      assert.equal(
        countBuilds(),
        coldBuildCount + 4,
        "the malformed dependency must reach one real rejected build",
      );
      fs.writeFileSync(
        dependencySource,
        dependencyText.replace('"first"', '"second"'),
      );
      // The same module cannot be both an authored external replacement and
      // a workspace-owned overlay. Advance this source graph to the overlay
      // role only after removing its existing replace directive.
      const replaceLines = sourceModText
        .split(/\r?\n/)
        .filter((line) => line.startsWith("replace "));
      assert.equal(replaceLines.length, 1);
      assert.ok(replaceLines[0]!.includes(dependencyRelative));
      fs.writeFileSync(
        sourceMod,
        sourceModText
          .split(/\r?\n/)
          .filter((line) => line !== replaceLines[0])
          .join("\n"),
      );
      // Both workspace modules participate in the import graph. Their common
      // ancestor preserves the deep dependency's necessary relative geometry;
      // a single external root remains free to use its compact snapshot.
      const workspaceHelper = path.join(container, "workspace-helper");
      fs.mkdirSync(workspaceHelper);
      for (const filename of ["dep.go", "go.mod"])
        fs.copyFileSync(
          path.join(
            materializationInputs,
            "source-materialization-dependency",
            filename,
          ),
          path.join(workspaceHelper, filename),
        );
      const workspaceHelperName = dependencyName + "-workspace-helper";
      fs.writeFileSync(
        path.join(workspaceHelper, "go.mod"),
        fs
          .readFileSync(path.join(workspaceHelper, "go.mod"), "utf8")
          .replace(
            "example.com/batch-materialization-dependency",
            workspaceHelperName,
          ),
      );
      fs.writeFileSync(
        path.join(workspaceHelper, "dep.go"),
        dependencyText.replace('"first"', '"second"'),
      );
      fs.writeFileSync(
        dependencySource,
        dependencyText
          .replace(
            "package dependency",
            'package dependency\n\nimport helper "' + workspaceHelperName + '"',
          )
          .replace('return "first"', "return helper.Value()"),
      );
      const workspaceRoots = [dependency, workspaceHelper];
      const workspacePublication = request(
        source,
        expected,
        {},
        workspaceRoots,
      );
      assert.ok(
        fs.existsSync(workspacePublication),
        "the actual patch-qualified modules must build together as workspace use entries",
      );
      assert.equal(
        countBuilds(),
        coldBuildCount + 5,
        "the replacement-to-workspace role transition has one distinct native build",
      );
      // Metadata reads the workspace's proven external copy. The prior
      // replacement-only epochs do not read this dependency's go.mod.
      const workspaceBuild = buildActions().at(-1);
      assert.ok(workspaceBuild);
      assert.equal(workspaceBuild.status, 0);
      assert.equal(workspaceBuild.signal, null);
      const observedGoArguments = goArguments();
      const dependencyLayout = path.relative(
        container,
        path.join(dependency, "go.mod"),
      );
      const externalCopies = path.join(workspaceBuild.cwd, ".ttsc", "external");
      const copiedDependencyMod = observedGoArguments.find((args) => {
        if (args[0] !== "mod" || args[1] !== "edit" || args[2] !== "-json")
          return false;
        const filename = args[3];
        if (typeof filename !== "string" || !path.isAbsolute(filename))
          return false;
        const relative = path.relative(externalCopies, filename);
        return (
          filename.length > 180 &&
          relative !== ".." &&
          !relative.startsWith(".." + path.sep) &&
          !path.isAbsolute(relative) &&
          relative.endsWith(path.sep + dependencyLayout)
        );
      })?.[3];
      assert.ok(
        copiedDependencyMod,
        "the actual workspace metadata process must accept its deeply nested absolute copied module filename: " +
          JSON.stringify({
            buildCwd: workspaceBuild.cwd,
            dependencyLayout,
            observedGoArguments,
          }),
      );
      assert.notEqual(
        path.resolve(copiedDependencyMod),
        path.resolve(dependencyMod),
        "metadata must consume the private copied module, never its live authored path",
      );
      assertPublishedOutput(workspacePublication, "second");
      const dependencyModText = originalDependencyMod.toString("utf8");
      assert.ok(dependencyModText.includes("go 1.26.0"));
      fs.writeFileSync(
        dependencyMod,
        dependencyModText.replace("go 1.26.0", "go 1.99.0"),
      );
      assert.throws(
        () =>
          request(source, expected, { GOTOOLCHAIN: "local" }, workspaceRoots),
        /go >= 1\.99\.0/,
        "the real Go workspace must reject an incompatible imported overlay instead of guessing a lower version",
      );
      assert.equal(
        countBuilds(),
        coldBuildCount + 5,
        "the incompatible workspace must fail before native build publication",
      );
    } finally {
      fs.writeFileSync(dependencySource, originalDependency);
      fs.writeFileSync(dependencyMod, originalDependencyMod);
      fs.writeFileSync(sourceMod, originalSourceMod);
    }
    assert.equal(
      fs.realpathSync.native(request(source, expected)),
      physicalFirst,
      "restored dependency bytes must reuse the original publication",
    );
    assert.equal(countBuilds(), coldBuildCount + 5);
    if (options.sdkDelegation)
      verifyGeneratedWorkspaceBinary(
        container,
        actualGo.binary,
        options.sdkDelegation.expectedAlternate,
      );
    assert.deepEqual(
      fs.readFileSync(first),
      rebuiltBytes,
      "restored warm reuse must preserve the independently captured rebuilt publication; the deleted first publication is a different artifact lifetime",
    );
    // Transition cases own fresh plugin namespaces and share the proven Go
    // object storage; the moving-reader contrast reuses the original binary.
    // A failed epoch must not acquire a publication or silently replace the
    // caller's source/environment authority.
    const epochFailures: Error[] = [];
    const stableLauncher = fs.readFileSync(go);
    const stableSource = fs.readFileSync(path.join(source, "main.go"));
    const objectCache = resolveSourceBuildCachePaths(
      source,
      undefined,
      env,
    ).goBuildRoot;
    const epochCase = (name: string, run: (cache: string) => void): void => {
      const cache = path.join(container, "epoch-" + name);
      assert.equal(fs.existsSync(cache), false);
      const launcherTime = new Date("2020-01-01T00:00:00.000Z");
      fs.utimesSync(go, launcherTime, launcherTime);
      try {
        run(cache);
      } catch (cause) {
        epochFailures.push(new Error(name, { cause }));
      } finally {
        fs.writeFileSync(go, stableLauncher);
        fs.writeFileSync(path.join(source, "main.go"), stableSource);
      }
    };
    const epochRequest = (
      cache: string,
      extraEnv: NodeJS.ProcessEnv,
      sourceDigests = new Map<string, string>(),
      environmentDigests = new Map<string, string>(),
    ): string =>
      buildSourcePlugin({
        baseDir: source,
        source,
        overlayDirs: [],
        env: {
          ...env,
          TTSC_CACHE_DIR: cache,
          TTSC_GO_CACHE_DIR: objectCache,
          ...extraEnv,
        },
        pluginName: "canonical-source-epoch",
        quiet: true,
        sourceDigests,
        environmentDigests,
        ttscVersion: "1.0.0",
        tsgoVersion: "7.0.0-dev",
      });
    const published = (cache: string): string[] => {
      const plugins = path.join(cache, "plugins");
      if (!fs.existsSync(plugins)) return [];
      return fs
        .readdirSync(plugins)
        .filter((key) => /^[a-f0-9]{32}$/.test(key))
        .flatMap((key) => {
          const filename = path.join(
            plugins,
            key,
            process.platform === "win32" ? "plugin.exe" : "plugin",
          );
          return fs.existsSync(filename) ? [filename] : [];
        });
    };
    const noPendingEpoch = (
      cache: string,
      actions: ReturnType<typeof buildActions>,
    ): void => {
      for (const action of actions)
        assert.equal(
          fs.existsSync(action.cwd),
          false,
          "discarded or completed scratch input must be removed",
        );
      const visit = (directory: string): void => {
        if (!fs.existsSync(directory)) return;
        for (const entry of fs.readdirSync(directory, {
          withFileTypes: true,
        })) {
          assert.equal(/^plugin(?:\.exe)?\..*\.tmp$/.test(entry.name), false);
          assert.notEqual(
            entry.name,
            "current",
            "the owned build lease must be released",
          );
          if (entry.isDirectory()) visit(path.join(directory, entry.name));
        }
      };
      visit(path.join(cache, "plugins"));
    };
    const mutation = (
      cache: string,
      mode: "once" | "always",
    ): NodeJS.ProcessEnv => ({
      TTSC_TEST_GO_REWRITE_BUILD_LAUNCHER: go,
      TTSC_TEST_GO_REWRITE_BUILD_MODE: mode,
      TTSC_TEST_GO_REWRITE_BUILD_MARKER: path.join(cache, "rewrite-once"),
    });
    epochCase("one-shot", (cache) => {
      const baseline = countBuilds();
      const oldWitness = new Map<string, string>();
      pluginBuildEnvironment(
        source,
        { ...env, TTSC_GO_CACHE_DIR: objectCache },
        oldWitness,
      );
      assert.ok(PluginBuildEnvironmentWitness.holds(oldWitness));
      const binary = epochRequest(cache, mutation(cache, "once"));
      assert.equal(countBuilds() - baseline, 2);
      const actions = buildActions().slice(baseline);
      assert.equal(actions[0]!.rewroteLauncher, true);
      assert.equal(changedToolchain(actions[0]!), true);
      assert.equal(
        actions[0]!.toolchainBefore[go]!.split(":")[3],
        actions[0]!.toolchainAfter[go]!.split(":")[3],
        "the actual byte transition restores the independent exact modification time",
      );
      assert.equal(replacedToolchain(actions[1]!), false);
      assert.equal(PluginBuildEnvironmentWitness.holds(oldWitness), false);
      assert.deepEqual(
        published(cache),
        [binary],
        "only the fresh content key may own a binary",
      );
      const entries = fs
        .readdirSync(path.join(cache, "plugins"))
        .filter((key) => /^[a-f0-9]{32}$/.test(key));
      assert.equal(
        entries.length,
        2,
        "the rewritten launcher must produce a distinct fresh key",
      );
      assertPublishedOutput(binary, "first");
      noPendingEpoch(cache, actions);
    });
    epochCase("continuous-and-recovery", (cache) => {
      const baseline = countBuilds();
      const sources = new Map<string, string>();
      const environments = new Map<string, string>();
      assert.throws(
        () =>
          epochRequest(cache, mutation(cache, "always"), sources, environments),
        /Go toolchain.*changed/s,
      );
      assert.equal(
        countBuilds() - baseline,
        3,
        "persistent motion must stop after three actual epochs",
      );
      assert.deepEqual([...sources], []);
      assert.deepEqual([...environments], []);
      const actions = buildActions().slice(baseline);
      assert.ok(
        actions.every(
          (record) => record.rewroteLauncher && changedToolchain(record),
        ),
      );
      assert.deepEqual(published(cache), []);
      noPendingEpoch(cache, actions);
      const recovered = epochRequest(cache, {});
      assert.equal(countBuilds() - baseline, 4);
      assertPublishedOutput(recovered, "first");
      assert.equal(epochRequest(cache, {}), recovered);
      assert.equal(
        countBuilds() - baseline,
        4,
        "stable cache admission must add no native build",
      );
      assert.deepEqual(published(cache), [recovered]);
      noPendingEpoch(cache, buildActions().slice(baseline));
    });
    epochCase("source-motion", (cache) => {
      const baseline = countBuilds();
      const sources = new Map<string, string>();
      const environments = new Map<string, string>();
      assert.throws(
        () =>
          epochRequest(
            cache,
            {
              ...mutation(cache, "once"),
              TTSC_TEST_GO_REWRITE_SOURCE: path.join(source, "main.go"),
            },
            sources,
            environments,
          ),
        /source.*changed|changed.*source|inputs.*changed/s,
      );
      assert.equal(
        countBuilds() - baseline,
        1,
        "retry must preserve the initial source authority",
      );
      assert.deepEqual([...sources], []);
      assert.deepEqual([...environments], []);
      assert.deepEqual(published(cache), []);
      noPendingEpoch(cache, buildActions().slice(baseline));
    });
    epochCase("native-failure", (cache) => {
      const baseline = countBuilds();
      fs.appendFileSync(
        path.join(source, "main.go"),
        "\ninvalid native syntax\n",
      );
      assert.throws(
        () => epochRequest(cache, mutation(cache, "once")),
        /syntax error/,
      );
      assert.equal(
        countBuilds() - baseline,
        1,
        "native failure must remain terminal despite tool motion",
      );
      const actions = buildActions().slice(baseline);
      assert.notEqual(actions[0]!.status, 0);
      assert.equal(actions[0]!.rewroteLauncher, true);
      assert.deepEqual(published(cache), []);
      noPendingEpoch(cache, actions);
    });
    epochCase("release-failure", (cache) => {
      const baseline = countBuilds();
      const sources = new Map<string, string>();
      const environments = new Map<string, string>();
      let failure: unknown;
      try {
        epochRequest(
          cache,
          {
            ...mutation(cache, "once"),
            TTSC_TEST_GO_FAIL_RELEASE_ROOT: path.join(cache, "plugins"),
          },
          sources,
          environments,
        );
      } catch (error) {
        failure = error;
      }
      assert.ok(failure instanceof Error);
      assert.match(String(failure), /Go toolchain.*changed/s);
      assert.equal(
        countBuilds() - baseline,
        1,
        "failed lease cleanup must prohibit another epoch",
      );
      const actions = buildActions().slice(baseline);
      assert.equal(actions[0]!.poisonedRelease, true);
      assert.deepEqual(published(cache), []);
      assert.deepEqual([...sources], []);
      assert.deepEqual([...environments], []);
      for (const action of actions)
        assert.equal(fs.existsSync(action.cwd), false);
      // The deliberately failed lease is retained for the owning project to
      // reclaim; it cannot certify the ordinary successful-cleanup path.
    });
    epochCase("moving-reader", (cache) => {
      const baseline = countBuilds();
      // Reuse an actual already-published content key. Environment queries
      // restore both launcher bytes and the independently fixed mtime, so
      // rejecting this read cannot rely on a different content key.
      const binary = epochRequest(expected, { TTSC_GO_CACHE_DIR: "" });
      assert.equal(countBuilds(), baseline);
      // Every request here targets the default cache, so a stray publication
      // would appear there rather than under this case's own directory.
      const publishedBefore = published(expected);
      const binaryBytes = fs.readFileSync(binary);
      const launcherBytes = fs.readFileSync(go);
      const launcherMtime = fs.statSync(go, { bigint: true }).mtimeNs;
      const oldWitness = new Map<string, string>();
      pluginBuildEnvironment(source, env, oldWitness);
      assert.ok(PluginBuildEnvironmentWitness.holds(oldWitness));
      const before = goArguments().length;
      const sources = new Map<string, string>();
      const environments = new Map<string, string>();
      assert.throws(
        () =>
          epochRequest(
            expected,
            {
              TTSC_GO_CACHE_DIR: "",
              TTSC_TEST_GO_REWRITE_LAUNCHER: go,
              TTSC_TEST_GO_RESTORE_LAUNCHER_BYTES: "1",
            },
            sources,
            environments,
          ),
        /Go toolchain.*changed/s,
      );
      const observed = goArguments().slice(before);
      // Three build attempts each query the selected toolchain. The first
      // may also requery to witness the environment file named by Go.
      const toolchainQueries = observed.filter(
        (args) => args[0] === "env" && args.includes("GOVERSION"),
      ).length;
      assert.ok(
        toolchainQueries === 3 || toolchainQueries === 4,
        `expected three toolchain queries, plus one possible GOENV query, got ${toolchainQueries}: ${JSON.stringify(observed)}`,
      );
      assert.ok(
        !observed.some((args) => args[0] === "mod"),
        `a rejected toolchain epoch must stop before reading Go module metadata: ${JSON.stringify(observed)}`,
      );
      assert.equal(countBuilds(), baseline);
      assert.deepEqual([...sources], []);
      assert.deepEqual([...environments], []);
      assert.deepEqual(published(expected), publishedBefore);
      assert.equal(fs.existsSync(cache), false);
      assert.deepEqual(fs.readFileSync(binary), binaryBytes);
      assert.deepEqual(fs.readFileSync(go), launcherBytes);
      assert.equal(fs.statSync(go, { bigint: true }).mtimeNs, launcherMtime);
      assert.equal(
        PluginBuildEnvironmentWitness.holds(oldWitness),
        false,
        "restoring compiler bytes and mtime must not rehabilitate the earlier observation",
      );
    });
    if (epochFailures.length)
      throw new AggregateError(
        epochFailures,
        "actual Go toolchain epoch regressions",
      );
    return { binary: physicalFirst, root };
  }
}
