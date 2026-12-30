import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { createProjectInputPathIdentityContext } from "../../../../../packages/ttsc/src/internal/pathIdentity/createProjectInputPathIdentityContext";
import { RuntimeSpecifierRescue } from "../../../../../packages/ttsc/src/launcher/internal/runtime/RuntimeSpecifierRescue";
import { CompilerOutputLayout } from "../../../../../packages/ttsc/src/launcher/internal/watch/CompilerOutputLayout";
import { ProjectInputGlob } from "../../../../../packages/ttsc/src/launcher/internal/watch/ProjectInputGlob";
import { ttscPackageVersion } from "../../../../../packages/ttsc/src/plugin/internal/source/ttscPackageVersion";
import type { ITtscParsedProjectConfig } from "../../../../../packages/ttsc/src/structures/internal/ITtscParsedProjectConfig";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the pure modules extracted in the monolith decomposition:
 * `ttscPackageVersion`, `RuntimeSpecifierRescue`, `CompilerOutputLayout`, and
 * `ProjectInputGlob`.
 *
 * 1. `ttscPackageVersion`: returns real package version on default memoized call,
 *    and returns `"0.0.0"` on missing, malformed, empty, or non-string version
 *    fields.
 * 2. `RuntimeSpecifierRescue`: exercises JS->TS extension mapping, extensionless
 *    and index probing, `file:` URLs with `?query`/`#hash`, invalid file URLs,
 *    absolute parentless paths, bare specifiers, concrete extensions, and
 *    case-insensitive `isTypeScriptSource`.
 * 3. `CompilerOutputLayout`: verifies `effectiveCompilerEmit` precedence and null
 *    resets, `resolveCompilerOutputs`, `defaultTsBuildInfoFile`,
 *    `visitCompilerOutputs` across `.ts`/`.tsx`/`.mts`/`.cts`/`.jsx`/`.json`/
 *    `.d.ts`/outside-rootDir, and shared destination reference counting in
 *    `updateCompilerOutput`.
 * 4. `ProjectInputGlob`: verifies compilation, matching, and directory pruning
 *    across literal, wildcard, `**` globstar, case-sensitive, case-insensitive,
 *    and unknown case-sensitivity policies.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises production ttscPackageVersion, RuntimeSpecifierRescue, CompilerOutputLayout and ProjectInputGlob directly over authored inputs.
 * @evidence contracts/testing.md#independent-expectations Authored manifests, virtual file sets, tsconfig emit matrices and glob patterns determine every expected outcome.
 * @evidence contracts/testing.md#distinguishing-cases Contrasts valid vs invalid manifests, ESM URLs vs CJS paths, case-sensitive vs insensitive vs unknown globs, and single vs colliding output destinations.
 * @evidence contracts/testing.md#execution-ownership Pure in-process unit over one private temp directory; starts no processes.
 */
export function test_extracted_runtime_and_watch_modules(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-extracted-modules-"),
  );
  const ledger = new TestFailureLedger();

  ledger.row(
    "ttscPackageVersion validates manifests and memoizes default",
    () => {
      const own = ttscPackageVersion();
      assert.match(own, /^\d+\.\d+\.\d+/);
      assert.equal(ttscPackageVersion(), own);

      const validFile = path.join(root, "valid-pkg.json");
      fs.writeFileSync(validFile, JSON.stringify({ version: "9.8.7-test" }));
      assert.equal(ttscPackageVersion(validFile), "9.8.7-test");

      const numericFile = path.join(root, "num-pkg.json");
      fs.writeFileSync(numericFile, JSON.stringify({ version: 42 }));
      assert.equal(ttscPackageVersion(numericFile), "0.0.0");

      const emptyFile = path.join(root, "empty-pkg.json");
      fs.writeFileSync(emptyFile, JSON.stringify({ version: "" }));
      assert.equal(ttscPackageVersion(emptyFile), "0.0.0");

      const brokenFile = path.join(root, "broken-pkg.json");
      fs.writeFileSync(brokenFile, "{invalid");
      assert.equal(ttscPackageVersion(brokenFile), "0.0.0");

      assert.equal(ttscPackageVersion(path.join(root, "absent.json")), "0.0.0");
    },
  );

  ledger.row(
    "RuntimeSpecifierRescue rescues JS, extensionless, URL and case variants",
    () => {
      assert.deepEqual(
        RuntimeSpecifierRescue.typescriptSourcesForJavaScriptSpecifier(
          "/a/b.js",
        ),
        ["/a/b.ts", "/a/b.tsx"],
      );
      assert.deepEqual(
        RuntimeSpecifierRescue.typescriptSourcesForJavaScriptSpecifier(
          "/a/b.JSX",
        ),
        ["/a/b.tsx"],
      );
      assert.deepEqual(
        RuntimeSpecifierRescue.typescriptSourcesForJavaScriptSpecifier(
          "/a/b.mjs",
        ),
        ["/a/b.mts"],
      );
      assert.deepEqual(
        RuntimeSpecifierRescue.typescriptSourcesForJavaScriptSpecifier(
          "/a/b.cjs",
        ),
        ["/a/b.cts"],
      );
      assert.deepEqual(
        RuntimeSpecifierRescue.typescriptSourcesForJavaScriptSpecifier(
          "/a/b.ts",
        ),
        [],
      );

      assert.equal(RuntimeSpecifierRescue.isTypeScriptSource("a.ts"), true);
      assert.equal(RuntimeSpecifierRescue.isTypeScriptSource("a.TSX"), true);
      assert.equal(RuntimeSpecifierRescue.isTypeScriptSource("a.MTS"), true);
      assert.equal(RuntimeSpecifierRescue.isTypeScriptSource("a.CTS"), true);
      assert.equal(RuntimeSpecifierRescue.isTypeScriptSource("a.js"), false);
      assert.equal(
        RuntimeSpecifierRescue.hasConcreteExtension("./a.JSON"),
        true,
      );
      assert.equal(RuntimeSpecifierRescue.hasConcreteExtension("./a"), false);
      assert.equal(RuntimeSpecifierRescue.isRelativeSpecifier("."), true);
      assert.equal(RuntimeSpecifierRescue.isRelativeSpecifier(".."), true);
      assert.equal(RuntimeSpecifierRescue.isRelativeSpecifier("./a"), true);
      assert.equal(RuntimeSpecifierRescue.isRelativeSpecifier("../a"), true);
      assert.equal(
        RuntimeSpecifierRescue.isRelativeSpecifier(".hidden"),
        false,
      );

      const parentFile = path.join(root, "src", "entry.ts");
      const parentUrl = pathToFileURL(parentFile).href;
      const files = new Set<string>([
        path.join(root, "src", "alpha.ts"),
        path.join(root, "src", "beta", "index.tsx"),
        path.join(root, "src", "spaced file.mts"),
        path.join(root, "servant.ts"),
      ]);
      const isFile = (candidate: string): boolean => files.has(candidate);

      assert.equal(
        RuntimeSpecifierRescue.probeRescuableSpecifier(
          "./alpha.js?v=1#top",
          parentUrl,
          true,
          isFile,
        ),
        `${pathToFileURL(path.join(root, "src", "alpha.ts")).href}?v=1#top`,
      );
      assert.equal(
        RuntimeSpecifierRescue.probeRescuableSpecifier(
          "./spaced%20file.mjs",
          parentUrl,
          true,
          isFile,
        ),
        pathToFileURL(path.join(root, "src", "spaced file.mts")).href,
      );
      assert.equal(
        RuntimeSpecifierRescue.probeRescuableSpecifier(
          "./beta",
          parentUrl,
          false,
          isFile,
        ),
        pathToFileURL(path.join(root, "src", "beta", "index.tsx")).href,
      );
      assert.equal(
        RuntimeSpecifierRescue.probeRescuableSpecifier(
          path.join(root, "servant.js"),
          undefined,
          false,
          isFile,
        ),
        pathToFileURL(path.join(root, "servant.ts")).href,
      );
      assert.equal(
        RuntimeSpecifierRescue.probeRescuableSpecifier(
          "./missing.js",
          parentUrl,
          true,
          isFile,
        ),
        null,
      );
      assert.equal(
        RuntimeSpecifierRescue.probeRescuableSpecifier(
          "./data.json",
          parentUrl,
          true,
          isFile,
        ),
        null,
      );
      assert.equal(
        RuntimeSpecifierRescue.probeRescuableSpecifier(
          "bare-pkg",
          parentUrl,
          true,
          isFile,
        ),
        null,
      );
      assert.equal(
        RuntimeSpecifierRescue.probeRescuableSpecifier(
          "./alpha",
          undefined,
          true,
          isFile,
        ),
        null,
      );
      assert.equal(
        RuntimeSpecifierRescue.pathOfFileURL("file:///%2fbad"),
        null,
      );
    },
  );

  ledger.row(
    "CompilerOutputLayout resolves emit flags, visits products and counts shared outputs",
    () => {
      const projRoot = path.join(root, "proj");
      const srcDir = path.join(projRoot, "src");
      const outDir = path.join(projRoot, "dist");
      const declDir = path.join(projRoot, "types");
      const project: ITtscParsedProjectConfig = {
        configPaths: [path.join(projRoot, "tsconfig.json")],
        identity: {
          invocationCwd: projRoot,
          logicalConfigPath: path.join(projRoot, "tsconfig.json"),
          logicalProjectRoot: projRoot,
          physicalConfigPath: path.join(projRoot, "tsconfig.json"),
          physicalProjectRoot: projRoot,
        },
        path: path.join(projRoot, "tsconfig.json"),
        pluginBaseDirs: [],
        root: projRoot,
        compilerOptions: {
          declaration: true,
          declarationDir: declDir,
          declarationMap: true,
          incremental: true,
          jsx: "Preserve",
          outDir,
          plugins: [],
          rootDir: srcDir,
          sourceMap: true,
        },
      };
      const emit = CompilerOutputLayout.effectiveCompilerEmit(
        project,
        { cwd: projRoot },
        new Map<string, unknown>([["inlineSourceMap", false]]),
      );
      assert.equal(emit.javascript, true);
      assert.equal(emit.declaration, true);
      assert.equal(emit.sourceMap, true);
      assert.equal(emit.declarationMap, true);
      assert.equal(emit.jsx, "preserve");

      const outputs = CompilerOutputLayout.resolveCompilerOutputs(
        project,
        emit,
      );
      assert.deepEqual(outputs.directories.sort(), [outDir, declDir].sort());
      assert.equal(outputs.files.length, 1);
      assert.ok(outputs.files[0]!.endsWith(".tsbuildinfo"));

      // Null passthrough clears outDir/declarationDir/rootDir/tsBuildInfoFile.
      const cleared = CompilerOutputLayout.effectiveCompilerEmit(
        project,
        { cwd: projRoot },
        new Map<string, unknown>([
          ["outDir", null],
          ["declarationDir", null],
          ["rootDir", null],
          ["tsBuildInfoFile", null],
          ["noEmit", null],
        ]),
      );
      assert.equal(cleared.outDir, undefined);
      assert.equal(cleared.declarationDir, undefined);
      assert.equal(cleared.rootDir, undefined);
      assert.equal(
        CompilerOutputLayout.defaultTsBuildInfoFile(project, cleared),
        path.join(projRoot, "tsconfig.tsbuildinfo"),
      );

      const identities = createProjectInputPathIdentityContext();
      const visited: string[] = [];
      CompilerOutputLayout.visitCompilerOutputs(
        project,
        emit,
        [
          path.join(srcDir, "a.ts"),
          path.join(srcDir, "b.tsx"),
          path.join(srcDir, "c.mts"),
          path.join(srcDir, "d.cts"),
          path.join(srcDir, "e.d.ts"),
          path.join(srcDir, "data.json"),
          path.join(srcDir, "skip.ts"),
          path.join(projRoot, "outside.ts"),
        ],
        identities,
        (file) => visited.push(file),
        new Set([path.join(srcDir, "skip.ts")]),
      );
      assert.ok(visited.includes(path.join(outDir, "a.js")));
      assert.ok(visited.includes(path.join(outDir, "a.js.map")));
      assert.ok(visited.includes(path.join(declDir, "a.d.ts")));
      assert.ok(visited.includes(path.join(declDir, "a.d.ts.map")));
      assert.ok(visited.includes(path.join(outDir, "b.jsx")));
      assert.ok(visited.includes(path.join(outDir, "c.mjs")));
      assert.ok(visited.includes(path.join(declDir, "c.d.mts")));
      assert.ok(visited.includes(path.join(outDir, "d.cjs")));
      assert.ok(visited.includes(path.join(declDir, "d.d.cts")));
      assert.ok(visited.includes(path.join(outDir, "data.json")));
      assert.ok(visited.includes(path.join(projRoot, "outside.js")));
      assert.equal(
        visited.some((f) => f.includes("skip")),
        false,
      );

      // Shared destination reference counting keeps surviving spelling until last producer leaves.
      const products: CompilerOutputLayout.CompilerOutputFiles = {
        files: new Map(),
        shared: new Map(),
      };
      const dest = path.join(outDir, "dup.js");
      CompilerOutputLayout.updateCompilerOutput(products, dest, identities, 1);
      CompilerOutputLayout.updateCompilerOutput(products, dest, identities, 1);
      assert.equal(products.shared.size, 1);
      CompilerOutputLayout.updateCompilerOutput(products, dest, identities, -1);
      assert.equal(products.shared.size, 0);
      assert.equal(products.files.size, 1);
      CompilerOutputLayout.updateCompilerOutput(products, dest, identities, -1);
      assert.equal(products.files.size, 0);
    },
  );

  ledger.row(
    "ProjectInputGlob compiles, matches and prunes across case policies",
    () => {
      const makeIdentities = (sensitive: boolean | undefined) => ({
        caseSensitive: () => sensitive,
        resolve: (input: string) => ({
          key: sensitive === false ? input.toLowerCase() : input,
          path: path.resolve(input),
        }),
      });
      const base = path.join(root, "glob-root");
      const pattern = path.join(base, "src", "**", "*.JSON");

      // Case-sensitive rejects wrong case; case-insensitive & unknown accept both.
      const sensitiveGlob = ProjectInputGlob.compile(
        pattern,
        makeIdentities(true) as never,
      );
      const insensitiveGlob = ProjectInputGlob.compile(
        pattern,
        makeIdentities(false) as never,
      );
      const unknownGlob = ProjectInputGlob.compile(
        pattern,
        makeIdentities(undefined) as never,
      );

      const lowerCandidate = {
        key: path.join(base, "src", "sub", "item.json"),
        path: path.join(base, "src", "sub", "item.json"),
      };
      const upperCandidate = {
        key: path.join(base, "src", "sub", "item.JSON"),
        path: path.join(base, "src", "sub", "item.JSON"),
      };
      assert.equal(
        ProjectInputGlob.matches(sensitiveGlob, upperCandidate),
        true,
      );
      assert.equal(
        ProjectInputGlob.matches(sensitiveGlob, lowerCandidate),
        false,
      );
      assert.equal(
        ProjectInputGlob.matches(insensitiveGlob, {
          key: lowerCandidate.key.toLowerCase(),
          path: lowerCandidate.path,
        }),
        true,
      );
      assert.equal(ProjectInputGlob.matches(unknownGlob, lowerCandidate), true);

      // Directory pruning & relative matching.
      const literalPattern = ProjectInputGlob.compile(
        path.join(base, "cfg", "a?", "*.json"),
        makeIdentities(true) as never,
      );
      assert.equal(
        ProjectInputGlob.mayMatchBelow(literalPattern, ["cfg"], ["cfg"], true, [
          "cfg",
          "a1",
        ]),
        true,
      );
      assert.equal(
        ProjectInputGlob.mayMatchBelow(literalPattern, ["cfg"], ["cfg"], true, [
          "cfg",
          "b1",
        ]),
        false,
      );
      assert.equal(
        ProjectInputGlob.matchesRelative(
          literalPattern,
          ["cfg"],
          ["cfg"],
          true,
          ["cfg", "a1", "x.json"],
        ),
        true,
      );
      assert.equal(
        ProjectInputGlob.matchesRelative(
          literalPattern,
          ["cfg"],
          ["cfg"],
          true,
          ["cfg"],
        ),
        false,
      );
    },
  );

  ledger.throwIfFailed("Extracted module unit tests failed");
}
