import { TestProject, TestUnpluginProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { isOrdinarilyClosedReadonlyLauncher } from "../../../../../../utils/src/isOrdinarilyClosedReadonlyLauncher";

/** The cell's packed installation, which declares TypeScript 7.1 itself. */
interface IInstalledTarget {
  root: string;
  retain(reason: string): void;
}

/**
 * Verifies content mapper permission, dependencies and cleanup through built
 * adapters.
 *
 * The TypeScript 7.1 lane owns this boundary; TypeScript 7.0 has no mappers.
 * Banner completeness retains mapper declarations independently of graph edges.
 * SQL type diagnostics use the shared program probe without a completeness
 * declaration, with its resident baseline established before the SQL edit.
 *
 * 1. Create one mapper project below the cell's installed SDK, and link the
 *    checkout's banner and unplugin packages into it.
 * 2. Join a Bun child for bundling and a Node owner for shared/resident
 *    deliveries, reusing the native program probe for SQL graph invalidation.
 * 3. Assert permission isolation, changed/missing inputs, literal Unicode root
 *    additions after proven reuse and mapper reaping.
 *
 * @evidence contracts/testing.md#behavioral-verification The real Bun child loads the installed adapter and executes bundled output; its Node coordinator contrasts concurrent permissions, reuses resident/shared results, changes schema/manifest under banner completeness and SQL after establishing an unmarked program-probe generation, changes argument/root inputs and requires mapper PIDs to be reaped.
 * @evidence contracts/testing.md#independent-expectations Authored name/label properties and string/number schemas require literal runtime values or upstream type errors; method counts independently distinguish reuse from recompilation, including the graph baseline. ESRCH, a different native birth identifier or absence of the original Windows mapper's unique pipe proves departure despite PID reuse. The pipe stays open until process death; Linux uses start ticks and macOS a native start stamp. Failed queries/timeouts remain failures; macOS can conservatively reject same-second reuse.
 * @evidence contracts/testing.md#distinguishing-cases Covers enabled, disabled and inherited permission, worker adoption, changed/missing schema, complete banner declarations versus an unmarked program contributor's SQL graph inputs, manifest changes, missing-manifest recovery registration, response file changes, unimported SQL and dotted-I mapper roots after proven unchanged reuse, CLI allowJs roots and error recovery. Fresh Webpack processes contrast actual filesystem-cache restoration with inherited and explicit permission changes over unchanged files. The existing 7.0 driver negative case retains unsupported-flag behavior.
 * @evidence contracts/testing.md#execution-ownership `runCandidateBoundaries` runs this export as `unplugin.bun-content-mappers` on the Linux x64 (7.1) cell with that cell's installed SDK, and an installation of another TypeScript line fails it. A Node child owns worker caches and joins its real Bun bundler child; each compiler invocation owns its mapper processes.
 * @evidence contracts/e2e.md#necessary-boundary Actual installed Bun adapter, worker transport, native compiler target and mapper protocol cannot be certified by option/key units.
 * @evidence contracts/e2e.md#shared-execution Borrows the cell's one SDK installation, the plugin cache of the neighboring unplugin cases and the checkout's program-probe source, so the case itself packs and installs nothing. One Node coordinator joins one Bun build with the linked banner plugin, then proves cache epochs under Node's complete descriptor-import observation. The extra program-contributor epoch is required to test graph invalidation without a completeness declaration. Fresh joined Webpack epochs additionally prove persistent restoration skips transforms only for an unchanged invocation. The two runtimes are necessary for the actual Bun adapter and reusable plugin generations, and share one project and installation.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity One new project directory below the installation owns every mutable input and the transform store. The child drops the runner's inherited TTSC_TSGO_BINARY, so the project's installed compiler selects the target line. Each mutation supplies a required invalidation epoch; both caches reset in finally, Bun completion closes its generation, mapper method counts and per-process witnesses verify cleanup without confusing PID reuse. The cell removes the project with its installation after the joined child, and a launcher without an ordinary exit retains the installation and the shared plugin cache. Linux reads proc metadata and macOS joins ps. Windows mappers own a unique kernel pipe until killed; coordinator probes close their socket/timer on settlement, and a timeout rejects rather than claiming departure.
 * @evidence contracts/e2e.md#preserved-coverage Every permission, reuse, changed/missing input and recovery assertion remains, with Unicode add/remove recovery extending the same root epoch. SQL rejection now uses an explicitly established, reused graph-dependent generation; complete banner schema/manifest checks remain separate. Every original mapper must still have departed, with a later PID occupant distinguished by its native birth or the original process-owned pipe. Existing Bun graph, runtime, registration and repeated-build coverage remains unchanged.
 */
export function test_bun_content_mapper_permissions_and_dependencies(
  target: IInstalledTarget,
): void {
  const { version } = createRequire(path.join(target.root, "package.json"))(
    "typescript/package.json",
  ) as { version: string };
  assert.match(version, /^7\.1\./, "content mappers require TypeScript 7.1");
  const root = path.join(target.root, "content-mapper-project");
  fs.mkdirSync(root);
  const fixtures = path.join(
    TestProject.WORKSPACE_ROOT,
    "tests/test-e2e/fixtures",
  );
  const copy = (from: string, to: string): void => {
    const file = path.join(root, to);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.copyFileSync(path.join(fixtures, from), file);
  };
  TestProject.writeFiles(root, {
    "package.json": JSON.stringify({ private: true, type: "module" }),
    "graph-plugins.json": JSON.stringify([
      {
        name: "mapper-graph-probe",
        transform: path.join(root, "compile-probe.cjs"),
        fixtureSource: path.join(
          TestProject.WORKSPACE_ROOT,
          "packages/unplugin/test/fixtures/compile-probe-module/compile-probe",
        ),
        operation: "identity",
      },
    ]),
    "tsconfig.json": JSON.stringify({
      compilerOptions: {
        strict: true,
        target: "es2020",
        module: "esnext",
        moduleResolution: "bundler",
        plugins: [{ transform: "@ttsc/banner" }],
      },
      include: ["*.ts", "*.sql", "*.js", "*.İ"],
      contentMappers: [{ package: "sql-mapper", extensions: [".sql", ".İ"] }],
    }),
    "flags.rsp": "--strict",
    "banner.config.json": JSON.stringify({ text: "Content mapper consumer" }),
    "index.ts":
      'import type { query } from "./query.sql"; export const value: typeof query = { name: "ok" };\n',
    "query.sql": "name",
    "node_modules/sql-mapper/package.json": JSON.stringify({
      name: "sql-mapper",
      version: "1.0.0",
      typescript: {
        contentMapper: {
          exec: [process.execPath, "./mapper.cjs"],
          dynamicConfig: true,
        },
      },
    }),
    "node_modules/sql-mapper/schema.txt": "string",
  });
  copy("shared/compile-probe.cjs", "compile-probe.cjs");
  for (const name of ["mapper.cjs", "process-witness.cjs"])
    copy(`unplugin/content-mapper/${name}`, `node_modules/sql-mapper/${name}`);
  for (const name of [
    "process-witness.cjs",
    "run.mjs",
    "bundle.mjs",
    "webpack-permission.mjs",
    "strip-loader.cjs",
  ])
    copy(`unplugin/content-mapper/${name}`, name);
  const modules = path.join(root, "node_modules/@ttsc");
  fs.mkdirSync(modules);
  for (const name of ["banner", "unplugin"])
    fs.symlinkSync(
      path.join(TestProject.WORKSPACE_ROOT, "packages", name),
      path.join(modules, name),
      "junction",
    );
  TestUnpluginProject.ensureSharedCacheDir();
  const requireFromCase = createRequire(import.meta.url);
  const result = TestProject.spawn(process.execPath, ["run.mjs"], {
    cwd: root,
    env: {
      // The runner pins its own compiler for in-process unplugin cases; this
      // project's installed compiler must select the compiler target.
      TTSC_TSGO_BINARY: undefined,
      TTSC_TSGO_ARGS: JSON.stringify(["@flags.rsp", "--runExternalCode"]),
      TTSC_TSGO_ARGS_CWD: root,
      TTSC_TEST_WEBPACK_ENTRY: requireFromCase.resolve("webpack"),
      TTSC_TEST_ESBUILD_ENTRY: requireFromCase.resolve("esbuild"),
    },
  });
  if (!isOrdinarilyClosedReadonlyLauncher(result)) {
    const reason = "content mapper coordinator closure is unknown";
    target.retain(reason);
    TestProject.retainSharedPluginCache(reason);
  }
  assert.equal(result.error, undefined);
  assert.equal(result.signal, null);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /^content-mappers:passed$/m);
}
