import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { nativeLintConfigCorpus } from "../../batch/nativeLintConfigCorpus";
import { residentConfigCorpus } from "../../batch/residentConfigCorpus";
import { test_lint_write_commands_share_one_consumer } from "../../features/lint/native-plugins/fix/case_lint_write_commands_share_one_consumer";
import { test_ttsc_utility_plugins_paths_side_loads_into_driver_host } from "../../features/ttsc/native-plugins/utility-host/test_ttsc_utility_plugins_paths_side_loads_into_driver_host";
import { test_ttsc_utility_plugins_lint_banner_paths_and_strip_run_together_in_ttsc_build } from "../../features/ttsc/native-plugins/utility/test_ttsc_utility_plugins_lint_banner_paths_and_strip_run_together_in_ttsc_build";
import { TestUtilityPlugins } from "../../internal/ttsc/internal/TestUtilityPlugins";
import { case_banner_ttsx_discovers_an_installed_package_root_config } from "./case_banner_ttsx_discovers_an_installed_package_root_config";
import { case_lint_checks_and_fixes_with_contributor_options } from "./case_lint_checks_and_fixes_with_contributor_options";
import { case_paths_and_lint_keep_the_types_of_a_transform } from "./case_paths_and_lint_keep_the_types_of_a_transform";
import { case_wasm_build_stamps_release_metadata } from "./case_wasm_build_stamps_release_metadata";
import { prepareUtilityConfigWorkspace } from "./prepareUtilityConfigWorkspace";

/**
 * Registers the utility checks against one prepared compiler installation.
 *
 * @evidence contracts/testing.md#behavioral-verification The callbacks exercise the packed lint commands, native loader and resident replies, linked driver, combined emitter, runtime loader and built WASM API.
 * @evidence contracts/testing.md#independent-expectations Required receipts accompany authored output bytes, selected config dependency scopes, exact installed dependency identity and release metadata.
 * @evidence contracts/testing.md#distinguishing-cases The command, runtime and version API connections settle separately. A missing callback or failed launcher cannot be replaced by a receipt from another scenario.
 * @evidence contracts/testing.md#execution-ownership The candidate runner passes the shared installed root and launchers and awaits each callback by ID. Fresh children resolve the selected compiler through the common package ancestry.
 * @evidence contracts/e2e.md#necessary-boundary Installation, native registration and output publication, dependency runtime loading and the actual WASM linker output require real product executions.
 * @evidence contracts/e2e.md#shared-execution The callbacks borrow one SDK, compiler and Go object cache. Compatible native compilation inputs reuse the utility plugin cache. The WASM check reads prebuilt artifacts.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity Each consumer gets a tracked child root and a shared object cache. An unresolved launcher marks its mutable inputs retained. Explicit workspace executable fallback is cleared so compiler resolution remains with the prepared root.
 * @evidence contracts/e2e.md#preserved-coverage Keeps the raw loader, lint write, linked paths, types behind a path alias, combined utility build, installed banner and WASM release assertions across the named utility/* boundaries on Linux x64 (7.1). The raw host follows the CLI graph epochs and checks failure and recovery in one process.
 */
export function utilityBoundaries(installation: {
  root: string;
  ttsc: string;
  ttsx: string;
  retain: (reason: string) => void;
}): readonly { id: string; run: () => void | Promise<void> }[] {
  const fixtures = fileURLToPath(
    new URL("../../../fixtures/", import.meta.url),
  );
  const cache = path.join(installation.root, "utility-native-plugins");
  const spawn =
    (launcher: string, cwd: string) =>
    (args: string[], env?: NodeJS.ProcessEnv) =>
      TestProject.spawn(process.execPath, [launcher, ...args], {
        cwd,
        env: {
          TTSC_BINARY: undefined,
          TTSC_TSGO_BINARY: undefined,
          TTSC_TTSX_BINARY: installation.ttsx,
          PATH: TestUtilityPlugins.goPath(),
          TTSC_CACHE_DIR: cache,
          TTSC_GO_CACHE_DIR: TestProject.sharedGoBuildCache(),
          ...env,
        },
      });
  const retain = (root: string, reason: string) => {
    installation.retain(reason);
    TestProject.retainTemporaryDirectory(root, reason);
  };
  const run =
    (launcher: string, cwd: string) =>
    (args: string[], env?: NodeJS.ProcessEnv) => {
      const result = spawn(launcher, cwd)(args, env);
      if (
        result.error !== undefined ||
        result.signal !== null ||
        result.status === null
      ) {
        const reason = `Utility launcher did not return normally in ${cwd}`;
        retain(cwd, reason);
      }
      assert.equal(result.error, undefined);
      assert.equal(result.signal, null);
      assert.notEqual(result.status, null);
      return result;
    };
  return [
    {
      id: "utility/lint-transport",
      run: () => {
        const root = TestProject.tmpdir("utility-lint-", installation.root);
        case_lint_checks_and_fixes_with_contributor_options(
          root,
          run(installation.ttsc, root),
        );
      },
    },
    {
      id: "utility/lint-config-transport",
      run: async () => {
        const owner = TestProject.tmpdir("utility-config-", installation.root);
        const root = path.join(TestProject.physicalPath(owner), "project");
        const lintWrapperRoot = prepareUtilityConfigWorkspace(root, fixtures);
        fs.mkdirSync(cache, { recursive: true });
        const workspace = {
          root,
          cache,
          lintWrapperRoot,
          retain: (reason: string) => retain(owner, reason),
        };
        const requireInstalled = createRequire(
          path.join(installation.root, "package.json"),
        );
        const { TtscCompiler } = requireInstalled(
          "ttsc",
        ) as typeof import("../../../../../packages/ttsc/lib/index.js");
        const { resolveTsgo } = requireInstalled(
          path.resolve(
            path.dirname(installation.ttsc),
            "../compiler/internal/resolveTsgo.js",
          ),
        ) as typeof import("../../../../../packages/ttsc/lib/compiler/internal/resolveTsgo");
        const target = {
          ttsc: installation.ttsc,
          ttsx: installation.ttsx,
          nativeCompiler: resolveTsgo({ cwd: installation.root, env: {} })
            .binary,
          compiler: TtscCompiler,
        };
        nativeLintConfigCorpus(workspace, target);
        TestUtilityPlugins.seedPackages(path.join(root, "tools/native-watch"), [
          "lint",
        ]);
        await residentConfigCorpus(
          { allocatedRoot: owner, root, cache, retain: workspace.retain },
          { ...target, scriptGraph: workspace },
        );
      },
    },
    {
      id: "utility/lint-write-commands",
      run: async () => {
        const root = TestProject.tmpdir(
          "utility-lint-write-",
          installation.root,
        );
        TestProject.copyDirectory(
          path.join(fixtures, "lint", "write-boundary"),
          root,
        );
        await test_lint_write_commands_share_one_consumer({
          root,
          cache,
          retain: (reason) => retain(root, reason),
          run: spawn(installation.ttsc, root),
        });
      },
    },
    {
      id: "utility/paths-raw-host",
      run: () => {
        const root = TestProject.tmpdir("utility-paths-", installation.root);
        test_ttsc_utility_plugins_paths_side_loads_into_driver_host({
          root,
          run: run(installation.ttsc, root),
        });
      },
    },
    {
      id: "utility/paths-checked-types",
      run: () => {
        const root = TestProject.tmpdir("utility-types-", installation.root);
        case_paths_and_lint_keep_the_types_of_a_transform(
          root,
          run(installation.ttsc, root),
        );
      },
    },
    {
      id: "utility/linked-emit",
      run: () => {
        const root = TestProject.tmpdir("utility-emit-", installation.root);
        TestProject.copyDirectory(
          path.join(fixtures, "ttsc", "projects", "ttsc-utility-plugins"),
          root,
        );
        test_ttsc_utility_plugins_lint_banner_paths_and_strip_run_together_in_ttsc_build(
          { root, run: run(installation.ttsc, root) },
        );
      },
    },
    {
      id: "utility/banner-package",
      run: () => {
        const root = TestProject.tmpdir("utility-banner-", installation.root);
        TestProject.copyDirectory(
          path.join(fixtures, "utilities", "workspace", "banner", "ttsx"),
          root,
        );
        TestUtilityPlugins.seedPackages(root, ["banner"]);
        case_banner_ttsx_discovers_an_installed_package_root_config(
          root,
          run(installation.ttsx, root),
        );
      },
    },
    {
      id: "utility/wasm-release",
      run: case_wasm_build_stamps_release_metadata,
    },
  ];
}
