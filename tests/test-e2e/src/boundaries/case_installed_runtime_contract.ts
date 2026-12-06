import { TestProject } from "@ttsc/testing";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { prepareEvidenceDependencies } from "../../../utils/src/evidence/prepareEvidenceDependencies";
import { runtimeCacheFailureCorpus } from "../batch/runtimeCacheFailureCorpus";
import { runtimeFrontdoorsCorpus } from "../batch/runtimeFrontdoorsCorpus";
import { runtimeMapsCorpus } from "../batch/runtimeMapsCorpus";
import { runtimePersistentCacheCorpus } from "../batch/runtimePersistentCacheCorpus";
import { test_ttsx_missing_import_branches_preserve_native_errors_in_one_host } from "../features/ttsc/ttsx-runtime/node-compatibility/test_ttsx_missing_import_branches_preserve_native_errors_in_one_host";
import { TestUtilityPlugins } from "../internal/ttsc/internal/TestUtilityPlugins";
import { STANDARD_DECORATOR_SOURCE } from "../internal/ttsc/internal/ttsx-decorators";

/**
 * Verifies real runtime connections using one prepared SDK and isolated inputs.
 *
 * 1. Prepare only the selected cache, startup or V8 fixture under the SDK.
 * 2. Invoke the installed launcher and join the intended host lifetimes.
 * 3. Require the owning fixture's output, status and cleanup observations.
 *
 * @evidence contracts/testing.md#behavioral-verification The cache case observes linked project adoption, concurrent repair, native transform/check elision and cleanup after both physical retargets. Startup observes actual Node main/loader, checked and uncaught failures, and POSIX-only signal delivery. The map case observes actual stack coordinates and V8 function and source-map data.
 * @evidence contracts/testing.md#independent-expectations The owning corpora use authored numeric and banner values, literal diagnostics, exact exit/signal states and fixture source paths and coordinates. Actual argv and cache receipts distinguish warm output from repeated compiler work.
 * @evidence contracts/testing.md#distinguishing-cases Cache publication, invalidation, repair and abandoned cleanup are distinct from process/bootstrap states. Map root options change independently of the two dependency profiles. Windows lacks POSIX signal semantics.
 * @evidence contracts/testing.md#execution-ownership runCandidateBoundaries calls the cache, retarget, frontdoor and map groups under runtime.source-cache, runtime.cache-retarget, runtime.frontdoors and runtime.maps. Direct package units verify portable decisions.
 * @evidence contracts/e2e.md#necessary-boundary Installed entry dispatch, actual native checks, Node module resolution and stack and coverage consumption span independent lifetimes and artifacts.
 * @evidence contracts/e2e.md#shared-execution The SDK owner prepared installation once. Each group copies only its relevant fixtures. Cache consumers share one authored graph and reusable Go objects. Each map run covers both dependency profiles. Host exits, option changes and concurrent publishers require separate lifetimes.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity Each group uses a new writable root and private cache. Fixture dependencies resolve through the prepared SDK or explicit links. The owning corpora join before reusing inputs. The SDK owner removes the roots or retains unresolved owners on failure. Request traces outside the fixture survive cleanup.
 * @evidence contracts/e2e.md#preserved-coverage The cache, map and frontdoor assertions run from their owning corpora, including response admission, actual Mocha roots and compiler query receipts. migration/1981-runtime.md maps every original runtime assertion to its direct package unit or named boundary owner across the four CI cells.
 */
export async function case_installed_runtime_contract(input: {
  root: string;
  installedTtsx: string;
  retain: (reason: string) => void;
  contract: "cache" | "retarget" | "frontdoors" | "maps";
}): Promise<void> {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(input.root, `runtime-${input.contract}-`)),
  );
  const fixtures = fileURLToPath(
    new URL("../../fixtures/shared/tools/", import.meta.url),
  );
  const copy = (name: string) => {
    const target = path.join(root, "tools", name);
    TestProject.copyDirectory(path.join(fixtures, name), target);
    return target;
  };
  const cache = path.join(root, "cache");
  let unresolved = false;
  const workspace = {
    root,
    cache,
    installedTtsx: input.installedTtsx,
    retain: (reason: string) => {
      unresolved = true;
      input.retain(reason);
    },
  };
  const verifyRetargets = (): void => {
    const storage = path.join(copy("runtime-cache-failure"), "storage");
    for (const mode of ["root", "index"] as const) {
      const alias = path.join(storage, `${mode}-cache`);
      const original = path.join(
        mode === "index" ? alias : storage,
        `${mode}-original`,
      );
      const victim = path.join(storage, `${mode}-victim`);
      fs.mkdirSync(original, { recursive: true });
      fs.mkdirSync(victim, { recursive: true });
      fs.symlinkSync(
        original,
        mode === "index" ? path.join(alias, "project") : alias,
        "junction",
      );
    }
    runtimeCacheFailureCorpus(workspace);
  };
  switch (input.contract) {
    case "cache": {
      prepareEvidenceDependencies(
        path.join(root, "node_modules"),
        "snapshot",
        "installed",
      );
      TestUtilityPlugins.seedPackages(root, ["banner"]);
      const failures: unknown[] = [];
      try {
        await runtimePersistentCacheCorpus(workspace);
      } catch (error) {
        failures.push(error);
      }
      if (!unresolved) {
        try {
          verifyRetargets();
        } catch (error) {
          failures.push(error);
        }
      }
      if (failures.length)
        throw new AggregateError(failures, "Installed runtime cache");
      break;
    }
    case "retarget":
      verifyRetargets();
      break;
    case "frontdoors": {
      const fixture = copy("runtime-frontdoors");
      const modules = path.join(fixture, "node_modules");
      fs.mkdirSync(modules);
      const source = createRequire(import.meta.url);
      fs.symlinkSync(
        path.dirname(source.resolve("mocha/package.json")),
        path.join(modules, "mocha"),
        "junction",
      );
      const orphan = path.join(modules, "runtime-cache-control");
      TestProject.copyDirectory(path.join(fixture, "orphan-template"), orphan);
      fs.writeFileSync(
        path.join(orphan, "src/index.ts"),
        'import { Value } from "./enum";\n' +
          STANDARD_DECORATOR_SOURCE +
          "\nexport const answer = Value.Entry;\n",
      );
      for (const [template, destination] of [
        ["scoped", "@scope/preload"],
        ["plain", "plain-preload"],
      ] as const)
        TestProject.copyDirectory(
          path.join(fixture, "preload-templates", template),
          path.join(modules, destination),
        );
      const failures: unknown[] = [];
      try {
        await runtimeFrontdoorsCorpus(workspace);
      } catch (error) {
        failures.push(error);
      }
      try {
        test_ttsx_missing_import_branches_preserve_native_errors_in_one_host({
          parent: root,
          launcher: input.installedTtsx,
          retain: workspace.retain,
        });
      } catch (error) {
        failures.push(error);
      }
      if (failures.length)
        throw new AggregateError(failures, "Installed runtime front doors");
      break;
    }
    case "maps":
      copy("runtime-maps");
      runtimeMapsCorpus(workspace);
      break;
  }
}
