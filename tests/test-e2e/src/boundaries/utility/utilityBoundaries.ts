import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { test_ttsc_utility_plugins_lint_banner_paths_and_strip_run_together_in_ttsc_build } from "../../features/ttsc/native-plugins/utility/test_ttsc_utility_plugins_lint_banner_paths_and_strip_run_together_in_ttsc_build";
import { TestUtilityPlugins } from "../../internal/ttsc/internal/TestUtilityPlugins";
import { case_banner_ttsx_discovers_an_installed_package_root_config } from "./case_banner_ttsx_discovers_an_installed_package_root_config";
import { case_lint_checks_and_fixes_with_contributor_options } from "./case_lint_checks_and_fixes_with_contributor_options";
import { case_wasm_build_stamps_release_metadata } from "./case_wasm_build_stamps_release_metadata";

/**
 * Registers the utility checks against one prepared compiler installation.
 *
 * @evidence contracts/testing.md#behavioral-verification The four callbacks call the actual installed lint/writer, combined emitter, dependency runtime and built WASM API. Each callback owns its assertions and closure condition.
 * @evidence contracts/testing.md#independent-expectations The runner's cell manifest requires the four IDs. The scenarios use literal output, source bytes, installed dependency identity and the independent release metadata they check.
 * @evidence contracts/testing.md#distinguishing-cases The command, runtime and version API connections settle separately. A missing callback or failed launcher cannot be replaced by a receipt from another scenario.
 * @evidence contracts/testing.md#execution-ownership The candidate runner passes the shared installed root and launchers and awaits each callback by ID. Fresh children resolve the selected compiler through the common package ancestry.
 * @evidence contracts/e2e.md#necessary-boundary Installation, native registration and output publication, dependency runtime loading and the actual WASM linker output require real product executions.
 * @evidence contracts/e2e.md#shared-execution The installed compiler, go objects and native SDK are already prepared. Only cases that observe cold publication use their own plugin cache. The WASM check reads prebuilt artifacts.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity Each consumer gets a tracked child root and a shared object cache. An unresolved launcher marks its mutable inputs retained. Explicit workspace executable fallback is cleared so compiler resolution remains with the prepared root.
 * @evidence contracts/e2e.md#preserved-coverage The legacy commands stay registered through rehearsal. The utility migration inventory names the candidate owners and remaining legacy-only distinctions.
 */
export function utilityBoundaries(installation: {
  root: string;
  ttsc: string;
  ttsx: string;
  retain: (reason: string) => void;
}): readonly { id: string; run: () => void }[] {
  const fixtures = fileURLToPath(
    new URL("../../../fixtures/", import.meta.url),
  );
  const run =
    (launcher: string, cwd: string) =>
    (args: string[], env?: NodeJS.ProcessEnv) => {
      const result = TestProject.spawn(process.execPath, [launcher, ...args], {
        cwd,
        env: {
          TTSC_BINARY: undefined,
          TTSC_TSGO_BINARY: undefined,
          PATH: TestUtilityPlugins.goPath(),
          TTSC_CACHE_DIR: path.join(cwd, "native-plugins"),
          TTSC_GO_CACHE_DIR: TestProject.sharedGoBuildCache(),
          ...env,
        },
      });
      if (
        result.error !== undefined ||
        result.signal !== null ||
        result.status === null
      ) {
        const reason = `Utility launcher did not return normally in ${cwd}`;
        installation.retain(reason);
        TestProject.retainTemporaryDirectory(cwd, reason);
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
