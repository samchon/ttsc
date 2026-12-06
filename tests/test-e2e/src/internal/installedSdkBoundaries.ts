import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";

import type { InstalledSdk } from "./InstalledSdk";

/**
 * Verifies the packed SDK's filesystem and child process connections.
 *
 * 1. Load each owner from the same prepared SDK when its callback runs.
 * 2. Execute each scenario against its own filesystem or process fixture.
 *
 * @evidence contracts/testing.md#behavioral-verification Each callback uses the packed SDK export that owns snapshot merge, path identity, native lock retirement or resident child closure. The scenarios exercise real files, directories, held descriptors and child lifetimes.
 * @evidence contracts/testing.md#independent-expectations The scenarios use native file and directory observations, literal owner records and authored worker exit and pipe behavior as their expectations. Missing installed operations fail at resolution or invocation.
 * @evidence contracts/testing.md#distinguishing-cases Distinct callbacks observe snapshot deduplication, absent-path identity, case-sensitive directories, held rename and independent resident closure. Their scenario assertions keep each platform distinction.
 * @evidence contracts/testing.md#execution-ownership The candidate runner and the retained test_e2e_installation entry invoke these callbacks with their prepared SDK. Each callback keeps the ID of its candidate receipt and its original scenario name.
 * @evidence contracts/e2e.md#necessary-boundary Authored operations cannot prove the packed SDK includes working exports or that the installed child owner handles real EOF, exit and inherited pipes.
 * @evidence contracts/e2e.md#shared-execution The callbacks borrow one installed SDK. They build no compiler or plugin. Filesystem fixtures and resident child lifetimes stay separate because their mutable state and effects differ.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity The prepared SDK and package resolution remain read-only. Each underlying scenario owns its fixture, open descriptors and subprocesses. The caller owns the packed installation and records each settled result.
 * @evidence contracts/e2e.md#preserved-coverage The callbacks use the original installed filesystem, lock and resident scenarios with the same installed operations and expected outcomes.
 */
export function installedSdkBoundaries(sdk: InstalledSdk.Workspace): readonly {
  id: string;
  name: string;
  run: () => Promise<void>;
}[] {
  const installedModule = (file: string): string =>
    pathToFileURL(path.join(sdk.sdk, file)).href;
  const pathIdentity = () => {
    const owner = sdk.requireInstalled(
      "ttsc/path-identity",
    ) as typeof import("ttsc/path-identity");
    assert.equal(
      typeof owner.createProjectInputPathIdentityContext,
      "function",
      "Installed path identity owner",
    );
    return owner.createProjectInputPathIdentityContext;
  };
  return [
    {
      id: "packaging.snapshot-merge",
      name: "case_project_input_snapshot_merge_uses_filesystem_identities",
      run: async () => {
        const { case_project_input_snapshot_merge_uses_filesystem_identities } =
          await import("../features/ttsc/os-boundaries/watch/case_project_input_snapshot_merge_uses_filesystem_identities");
        const owner = await import(
          installedModule(
            "lib/compiler/internal/build/mergeProjectInputSnapshots.js",
          )
        );
        case_project_input_snapshot_merge_uses_filesystem_identities(
          owner.mergeProjectInputSnapshots,
        );
      },
    },
    {
      id: "packaging.path-identity",
      name: "case_project_input_path_identity_defaults_to_platform_case_semantics",
      run: async () => {
        const {
          case_project_input_path_identity_defaults_to_platform_case_semantics,
        } =
          await import("../features/ttsc/os-boundaries/watch/case_project_input_path_identity_defaults_to_platform_case_semantics");
        case_project_input_path_identity_defaults_to_platform_case_semantics(
          pathIdentity(),
        );
      },
    },
    {
      id: "packaging.directory-case",
      name: "case_project_input_path_identity_respects_directory_case_semantics",
      run: async () => {
        const {
          case_project_input_path_identity_respects_directory_case_semantics,
        } =
          await import("../features/ttsc/os-boundaries/watch/case_project_input_path_identity_respects_directory_case_semantics");
        case_project_input_path_identity_respects_directory_case_semantics(
          pathIdentity(),
        );
      },
    },
    {
      id: "packaging.lock-retirement",
      name: "case_buildlock_retire_waits_out_a_peers_read_of_the_held_generation",
      run: async () => {
        const {
          case_buildlock_retire_waits_out_a_peers_read_of_the_held_generation,
        } =
          await import("../features/ttsc/os-boundaries/source-plugin/case_buildlock_retire_waits_out_a_peers_read_of_the_held_generation");
        const owner = await import(
          installedModule("lib/internal/retireLockDirectory.js")
        );
        case_buildlock_retire_waits_out_a_peers_read_of_the_held_generation(
          owner.retireLockDirectory,
        );
      },
    },
    {
      id: "packaging.resident-lifetime",
      name: "case_resident_check_process_joins_actual_child_lifetimes",
      run: async () => {
        const { case_resident_check_process_joins_actual_child_lifetimes } =
          await import("../features/ttsc/os-boundaries/process/case_resident_check_process_joins_actual_child_lifetimes");
        const moduleURL = installedModule(
          "lib/compiler/internal/ResidentCheckProcess.js",
        );
        const { ResidentCheckProcess } = await import(moduleURL);
        assert.equal(
          typeof ResidentCheckProcess,
          "function",
          "Installed process lifetime owner",
        );
        await case_resident_check_process_joins_actual_child_lifetimes({
          ResidentCheckProcess,
          moduleURL,
        });
      },
    },
  ];
}
