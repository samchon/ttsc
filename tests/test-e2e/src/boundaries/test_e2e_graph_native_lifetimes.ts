import { createRequire } from "node:module";
import path from "node:path";

import { case_ttscgraph_line_peer_joins_actual_child_lifetimes } from "../features/graph/os-boundaries/process/case_ttscgraph_line_peer_joins_actual_child_lifetimes";
import { case_ttscgraph_artifacts_watch_a_project_that_publishes_none } from "../features/graph/scenes/case_ttscgraph_artifacts_watch_a_project_that_publishes_none";
import { case_ttscgraph_installed_consumers_resolve_their_own_native_binary } from "../features/graph/scenes/case_ttscgraph_installed_consumers_resolve_their_own_native_binary";
import { case_ttscgraph_installed_decoders_validate_wire_shapes } from "../features/graph/scenes/case_ttscgraph_installed_decoders_validate_wire_shapes";
import { case_ttscgraph_installed_launcher_preserves_argument_boundary } from "../features/graph/scenes/case_ttscgraph_installed_launcher_preserves_argument_boundary";
import { case_ttscgraph_launcher_repairs_non_executable_dump_binary } from "../features/graph/scenes/case_ttscgraph_launcher_repairs_non_executable_dump_binary";
import { case_ttscgraph_resident_adapter_owns_real_native_lifetime } from "../features/graph/scenes/case_ttscgraph_resident_adapter_owns_real_native_lifetime";
import { case_ttscgraph_resident_projection_matches_fresh_full } from "../features/graph/scenes/case_ttscgraph_resident_projection_matches_fresh_full";
import { Scenarios } from "../internal/Scenarios";
import { installedTargetBoundary } from "../internal/graph/internal/installedTargetBoundary";

/**
 * Verifies native Graph lifetime, installation and resident projection.
 *
 * 1. Reuse one fixture for actual installed selection and launcher behavior.
 * 2. Observe empty artifact discovery, native cancellation and replacement.
 * 3. Check resident projections against fresh native paths and join real pipes.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual consumer, default adapter, native projection and line peer cross executable, compiler and Node child boundaries.
 * @evidence contracts/testing.md#independent-expectations The called cases assert authored declarations, module layout, native permissions, process and pipe closure and the selected project input. Comparison to fresh full native output is used only for resident projection equivalence.
 * @evidence contracts/testing.md#distinguishing-cases Installer, missing installation, argv, POSIX mode, reading no-publisher inputs, abort, followed recovery, active and queued closure, and projection under file mutations have separate observations.
 * @evidence contracts/testing.md#execution-ownership The candidate runner invokes each case and supplies the line adapter from its installed Graph package. The packaging entry verifies the packed native executable separately.
 * @evidence contracts/e2e.md#necessary-boundary A source-unit port cannot establish real launcher resolution, executable mode, resident stdio and pipe ownership or producer equivalence through the wire.
 * @evidence contracts/e2e.md#shared-execution Selection, arguments, permissions and resident cases reuse installedTargetBoundary. The line-peer case uses the runner's packed Graph client. Separate child lifetimes exercise distinct terminal states.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity The invoked cases restore their original configuration only after safe retirement and withdraw shared reuse after unresolved closure. TestProject owns cleanup of allocations; the line-peer case owns its original descendants and streams.
 * @evidence contracts/e2e.md#preserved-coverage Retains legacy installation, permission, and fresh-full resident witnesses and reattaches the dormant exact no-publisher, launcher and default adapter cases. The line-peer keeps its independent child and pipe controls.
 */
export async function test_e2e_graph_native_lifetimes(
  open: NonNullable<
    Parameters<typeof case_ttscgraph_line_peer_joins_actual_child_lifetimes>[0]
  >,
  target?: {
    project: string;
    launcher: string;
    binary: string;
    retain(reason: string): void;
  },
): Promise<void> {
  if (target) installedTargetBoundary(target);
  const installed = target
    ? (createRequire(import.meta.url)(
        path.join(path.dirname(target.launcher), "index.js"),
      ) as typeof import("@ttsc/graph"))
    : undefined;
  await Scenarios.collect("Graph native lifetimes", [
    [
      "installed-consumers",
      case_ttscgraph_installed_consumers_resolve_their_own_native_binary,
    ],
    [
      "generated-wire-guards",
      case_ttscgraph_installed_decoders_validate_wire_shapes,
    ],
    [
      "launcher-arguments",
      case_ttscgraph_installed_launcher_preserves_argument_boundary,
    ],
    [
      "native-executable-mode",
      case_ttscgraph_launcher_repairs_non_executable_dump_binary,
    ],
    [
      "no-artifact-publisher",
      case_ttscgraph_artifacts_watch_a_project_that_publishes_none,
    ],
    [
      "resident-native-lifetime",
      () =>
        case_ttscgraph_resident_adapter_owns_real_native_lifetime(
          installed?.TtscGraphSession,
        ),
    ],
    [
      "resident-native-projection",
      case_ttscgraph_resident_projection_matches_fresh_full,
    ],
    [
      "line-peer-lifetimes",
      () => case_ttscgraph_line_peer_joins_actual_child_lifetimes(open),
    ],
  ]);
}
