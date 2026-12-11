import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { E2eProcessTrace } from "../../../utils/src/E2eProcessTrace";
import { isOrdinarilyClosedReadonlyLauncher } from "../../../utils/src/isOrdinarilyClosedReadonlyLauncher";

/**
 * Verifies workspace dependency transforms when the entry also emits the
 * source.
 *
 * 1. Link a package with a strip transform into an untransformed consumer.
 * 2. Import members by name and relative path, and import an excluded package.
 * 3. Check cold and warm output, disabled plugins and explicit entry selection.
 *
 * @evidence contracts/testing.md#behavioral-verification An installed ttsx launcher and Node execute both dependency modules. The source's observable debug statements distinguish the owning transform from the consumer's plain output.
 * @evidence contracts/testing.md#independent-expectations Authored markers and result values give separate expectations for transformed dependency code, ordinary entry code and disabled plugins.
 * @evidence contracts/testing.md#distinguishing-cases CommonJS and ESM use linked and relative imports, cold and warm cache runs, and disabled transforms. An excluded package keeps the entry emit. An explicit project also opens the linked source as the entry with the selected config.
 * @evidence contracts/testing.md#execution-ownership The installed runtime project-ownership boundary supplies the candidate launcher. Each configuration uses its own fixture and cache.
 * @evidence contracts/e2e.md#necessary-boundary Real compiler emission, plugin execution, module resolution and warm reuse span independent processes.
 * @evidence contracts/e2e.md#shared-execution Both module formats share the candidate installation and private cache. Project identity keeps their output separate while native host builds can reuse their Go inputs.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity The case owns a fresh directory, native junctions and private cache. Cleanup unlinks the junctions before removing the directory. An unresolved launcher retains its fixture.
 * @evidence contracts/e2e.md#preserved-coverage Both member imports run their owning transform. The excluded package and entry use the entry emit. Explicit plugin disablement retains the source statements.
 */
export function case_installed_runtime_workspace_transforms(input: {
  project: string;
  launcher: string;
  retain: (reason: string) => void;
}): void {
  const root = fs.mkdtempSync(path.join(input.project, "workspace-transform-"));
  const links: string[] = [];
  const failures: unknown[] = [];
  let joined = true;
  try {
    for (const type of ["commonjs", "module"] as const) {
      const workspace = path.join(root, type);
      const options = { target: "ES2022", module: "NodeNext", types: [] };
      TestProject.writeFiles(workspace, {
        "pnpm-workspace.yaml": "packages: ['*/', '!tooling/']\n",
        "app/package.json": JSON.stringify({ name: "app", type }),
        "app/tsconfig.json": JSON.stringify({
          compilerOptions: options,
          files: ["main.ts", "../engine/linked.ts"],
        }),
        "app/main.ts": [
          'import { linked } from "workspace-engine";',
          'import { relative } from "../engine/relative.js";',
          'import "../tooling/config.js";',
          'console.debug("entry");',
          "console.log(linked + relative);",
        ].join("\n"),
        "engine/package.json": JSON.stringify({
          name: "workspace-engine",
          type,
          exports: "./linked.ts",
        }),
        "engine/tsconfig.json": JSON.stringify({
          compilerOptions: {
            ...options,
            plugins: [{ transform: "@ttsc/strip" }],
          },
          files: ["linked.ts", "relative.ts"],
        }),
        "engine/strip.config.json": '{"calls":["console.debug"]}',
        "engine/linked.ts":
          'console.debug("linked"); export const linked = 20;',
        "engine/relative.ts":
          'console.debug("relative"); export const relative = 22;',
        "engine/relative.js": 'throw Error("stale JavaScript");',
        "tooling/package.json": JSON.stringify({ name: "tooling", type }),
        "tooling/tsconfig.json": JSON.stringify({
          compilerOptions: {
            ...options,
            plugins: [{ transform: "@ttsc/strip" }],
          },
          files: ["config.ts"],
        }),
        "tooling/strip.config.json": '{"calls":["console.debug"]}',
        "tooling/config.ts": 'console.debug("tooling"); export {};',
      });
      const link = (target: string, name: string): void => {
        const destination = path.join(workspace, "node_modules", name);
        fs.mkdirSync(path.dirname(destination), { recursive: true });
        fs.symlinkSync(target, destination, "junction");
        links.push(destination);
      };
      link(path.join(workspace, "engine"), "workspace-engine");
      link(
        path.join(TestProject.WORKSPACE_ROOT, "packages", "strip"),
        "@ttsc/strip",
      );
      for (const run of ["cold", "warm", "disabled", "explicit"] as const) {
        try {
          const child = E2eProcessTrace.spawnSync(
            process.execPath,
            [
              input.launcher,
              ...(run === "explicit"
                ? ["-P", "tsconfig.json", "../engine/linked.ts"]
                : run === "disabled"
                  ? ["--no-plugins", "main.ts"]
                  : ["main.ts"]),
            ],
            {
              cwd: path.join(workspace, "app"),
              env: {
                ...process.env,
                NODE_OPTIONS: undefined,
                TTSC_BINARY: undefined,
                TTSC_TSGO_BINARY: undefined,
                TTSC_CACHE_DIR: path.join(root, "cache"),
              },
              encoding: "utf8",
              windowsHide: true,
            },
          );
          joined = isOrdinarilyClosedReadonlyLauncher(child);
          if (!joined) {
            input.retain(
              `Workspace transform launcher did not join in ${workspace}`,
            );
            throw (
              child.error ?? new Error(`Launcher ended with ${child.signal}`)
            );
          }
          assert.equal(child.status, 0, child.stdout + child.stderr);
          assert.deepEqual(
            child.stdout.trim().split(/\r?\n/),
            run === "explicit"
              ? ["linked"]
              : run === "disabled"
                ? ["linked", "relative", "tooling", "entry", "42"]
                : ["tooling", "entry", "42"],
          );
        } catch (error) {
          failures.push(new Error(`${type} ${run}`, { cause: error }));
          if (!joined)
            throw new AggregateError(failures, "Workspace transforms");
        }
      }
    }
    if (failures.length)
      throw new AggregateError(failures, "Workspace transforms");
  } finally {
    if (joined) {
      for (const link of links) fs.unlinkSync(link);
      fs.rmSync(root, { recursive: true });
    }
  }
}
