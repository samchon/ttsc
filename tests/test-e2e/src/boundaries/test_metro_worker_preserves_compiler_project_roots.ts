import {
  TestFailureLedger,
  TestProject,
  TestUnpluginRuntime,
} from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { ITtscCompilerTransformation } from "ttsc";

import { createLoaderPoolWorker } from "../batch/LoaderPoolWorker";
import { MetroWorkspace } from "../internal/metro/internal/MetroWorkspace";
import { TestMetroRuntime } from "../internal/metro/internal/metro-runtime";

/**
 * Verifies Metro preserves the native project root and output keys when the
 * source lives beside the compiler's config directory.
 *
 * 1. Stage a project with its backend tsconfig and sibling source.
 * 2. Transform the source twice in each worker, first with the default root and
 *    then with an explicit ancestor root.
 * 3. Verify native cwd, transformed bytes and matching source-map keys.
 *
 * @evidence contracts/testing.md#behavioral-verification Real Metro workers invoke the built adapter. A native plugin records its received cwd, and the test reads the successful session publications produced by those calls.
 * @evidence contracts/testing.md#independent-expectations The authored directories establish the default backend cwd and explicit ancestor cwd. Only the latter can name the sibling source by its relative key. Both publications must carry the literal native transform and a matching map entry.
 * @evidence contracts/testing.md#distinguishing-cases Two requests per worker repeat the same delivery. Different root selections own disjoint publication identities even though both transform the same physical source.
 * @evidence contracts/testing.md#execution-ownership The Windows candidate cell awaits this boundary callback and records its verdict separately from the Metro worker sharing and repair case.
 * @evidence contracts/e2e.md#necessary-boundary Supplying prepared output cannot certify how Metro resolves the native cwd or how a real compiler emits and publishes output keys and maps.
 * @evidence contracts/e2e.md#shared-execution Two sequential workers share one authored project, native plugin build cache and compile session. Each repeats the same request without reinstalling packages.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity The workspace owns session publications and native receipts. Each worker joins before the next begins. An unconfirmed close preserves the workspace and shared cache.
 * @evidence contracts/e2e.md#preserved-coverage Retains the legacy sibling fixture, initial and repeated delivery, Metro host and project options, native cwd, distinct publication identities, coupled source and map keys, and joined diagnostics.
 */
export async function test_metro_worker_preserves_compiler_project_roots(): Promise<void> {
  const workspace = MetroWorkspace.open();
  const root = workspace.base;
  let joined = true;
  await new TestFailureLedger().run(
    async () => {
      const projectRoot = MetroWorkspace.enterFixture(
        workspace,
        "project-root-siblings",
      );
      const project = path.join(projectRoot, "backend/tsconfig.json");
      const source = fs.realpathSync.native(
        path.join(projectRoot, "src/main.ts"),
      );
      const hostRoot = path.join(root, "host");
      const temporaryDirectory = path.join(root, "tmp");
      const session = path.join(root, "session");
      const receipt = path.join(root, "native-cwd.jsonl");
      const traceRoot = process.env.TTSC_E2E_TRACE ?? path.join(root, "trace");
      for (const directory of [
        hostRoot,
        temporaryDirectory,
        session,
        traceRoot,
      ])
        fs.mkdirSync(directory, { recursive: true });
      for (const file of [
        "loader-pool.mjs",
        "upstream.cjs",
        "plugin-lock-session.cjs",
        "compile-probe.cjs",
      ])
        fs.copyFileSync(
          new URL(`../../fixtures/shared/${file}`, import.meta.url),
          path.join(root, file),
        );
      fs.writeFileSync(
        path.join(root, "tsconfig.json"),
        '{"compilerOptions":{"paths":{}}}\n',
      );
      const config = JSON.parse(fs.readFileSync(project, "utf8"));
      config.compilerOptions.plugins = [
        {
          transform: path.join(root, "compile-probe.cjs"),
          name: "metro-sibling-project",
          fixtureSource: path.join(
            TestProject.WORKSPACE_ROOT,
            "packages/unplugin/test/fixtures/compile-probe-module/compile-probe",
          ),
          operation: "source-pipeline",
          prefix: "a:",
          suffix: ":z",
          runLog: path.join(root, "native-runs.bin"),
          reportedFiles: [source],
          configPathReceipt: receipt,
        },
      ];
      fs.writeFileSync(project, JSON.stringify(config));

      const identities = new Set<string>();
      for (const requestedRoot of [
        undefined,
        path.relative(root, projectRoot),
      ]) {
        const existing = new Set(fs.readdirSync(session));
        const previousReceipts = readNativeCwds(receipt).length;
        const cwd = fs.realpathSync.native(
          requestedRoot === undefined ? path.dirname(project) : projectRoot,
        );
        const worker = createLoaderPoolWorker({
          mode: "metro",
          root,
          cache: TestProject.sharedPluginCache(),
          session,
          temporaryDirectory,
          traceRoot,
          metro: pathToFileURL(TestMetroRuntime.libPath("transformer", "js"))
            .href,
          turbopack: TestUnpluginRuntime.libUrl("turbopack"),
          metroProjectView: {
            hostRoot,
            implicitProject: false,
            project,
            resourceFile: source,
            projectRoot: requestedRoot,
          },
        });
        joined = false;
        await new TestFailureLedger().run(
          async () => {
            for (const phase of ["first", "repeat"]) {
              const reply = await worker.request(
                "",
                undefined,
                undefined,
                undefined,
                phase,
              );
              assert.equal(reply.error, undefined, reply.error);
              assert.match(reply.value.ast.source, /["']A:PLUGIN:z["']/);
              assert.doesNotMatch(
                reply.value.ast.source,
                /__TTSC_NATIVE_PIPELINE__/,
              );
              assert.equal(
                reply.value.ast.filename,
                path.relative(hostRoot, source).split(path.sep).join("/"),
              );
              assert.equal(reply.value.metroConfiguration.hostRoot, hostRoot);
              assert.equal(reply.value.requestedOptions.project, project);
              assert.equal(
                reply.value.requestedOptions.projectRoot,
                requestedRoot,
              );
            }

            assert.ok(
              readNativeCwds(receipt).slice(previousReceipts).includes(cwd),
              `Native compiler did not run from ${cwd}`,
            );
            const observed = new Set<string>();
            for (const file of fs.readdirSync(session)) {
              if (!file.endsWith(".json") || existing.has(file)) continue;
              const { result } = JSON.parse(
                fs.readFileSync(path.join(session, file), "utf8"),
              ) as { result: ITtscCompilerTransformation };
              if (result.type !== "success") continue;
              for (const [key, text] of Object.entries(result.typescript)) {
                const selected = path.resolve(cwd, key);
                if (
                  !fs.existsSync(selected) ||
                  fs.realpathSync.native(selected) !== source
                )
                  continue;
                if (requestedRoot === undefined)
                  assert.ok(path.isAbsolute(key));
                else assert.equal(key, "src/main.ts");
                assert.match(text, /["']A:PLUGIN:z["']/);
                assert.ok(Object.hasOwn(result.sourceMaps ?? {}, key));
                const identity = file.slice(0, file.indexOf("-"));
                assert.equal(
                  identities.has(identity),
                  false,
                  "Compiler roots must own distinct publications",
                );
                observed.add(identity);
              }
            }
            assert.ok(
              observed.size > 0,
              `No coupled source and map publication for ${source} from ${cwd}`,
            );
            for (const identity of observed) identities.add(identity);
          },
          [
            async () => {
              await worker.close();
              joined = worker.joined;
              assert.equal(
                fs.readFileSync(worker.diagnosticsFile, "utf8"),
                worker.diagnostics(),
              );
            },
          ],
          `Metro compiler root and worker close failed for ${cwd}`,
        );
      }
    },
    [
      () => {
        if (joined) MetroWorkspace.close(workspace);
        else {
          const reason = "Metro sibling worker close is unqualified";
          TestProject.retainTemporaryDirectory(root, reason);
          TestProject.retainSharedPluginCache(reason);
        }
      },
    ],
    "Metro compiler roots and workspace cleanup failed",
  );
}

function readNativeCwds(file: string): string[] {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, "utf8")
    .trimEnd()
    .split("\n")
    .map((line) => {
      const row = JSON.parse(line) as { cwd: string };
      return fs.realpathSync.native(row.cwd);
    });
}
