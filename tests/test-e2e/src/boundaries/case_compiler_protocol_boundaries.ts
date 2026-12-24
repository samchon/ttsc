import { loaderCommandLifetimeCorpus } from "../batch/loaderCommandLifetimeCorpus";
import { test_residenttransformprocess_lifecycle } from "../features/ttsc/api/test_residenttransformprocess_lifecycle";
import { test_residenttransformprocess_request_bounds } from "../features/ttsc/api/test_residenttransformprocess_request_bounds";
import { test_testproject_exit_removes_joined_temporary_roots } from "../features/ttsc/api/test_testproject_exit_removes_joined_temporary_roots";
import { test_testproject_exit_retains_owned_roots_with_unknown_descendants } from "../features/ttsc/api/test_testproject_exit_retains_owned_roots_with_unknown_descendants";
import { test_compiler_shared_program_preserves_emit_and_diagnostic_boundaries } from "../features/ttsc/compiler/test_compiler_shared_program_preserves_emit_and_diagnostic_boundaries";
import { test_ttsc_transform_host_failure_reports_its_own_program_once } from "../features/ttsc/native-plugins/utility/test_ttsc_transform_host_failure_reports_its_own_program_once";
import { test_resolution_recorder_observes_require_resolve_through_the_supported_hooks } from "../features/ttsc/project/test_resolution_recorder_observes_require_resolve_through_the_supported_hooks";
import { test_spawn_sync_resilient_broker_preserves_process_contract } from "../features/ttsc/project/test_spawn_sync_resilient_broker_preserves_process_contract";
import { case_snapshot_compiler_preserves_forwarded_arguments } from "../features/ttsc/scenes/case_snapshot_compiler_preserves_forwarded_arguments";
import { test_ttscserver_exits_on_exit_while_stdin_stays_open } from "../features/ttsc/ttscserver/test_ttscserver_exits_on_exit_while_stdin_stays_open";
import { test_ttscserver_exits_on_stdin_close } from "../features/ttsc/ttscserver/test_ttscserver_exits_on_stdin_close";
import { test_ttscserver_session_reports_its_own_failure_before_its_shutdowns } from "../features/ttsc/ttscserver/test_ttscserver_session_reports_its_own_failure_before_its_shutdowns";
import { test_vscode_install_script_installs_default_bundled_vsix } from "../features/ttsc/ttscserver/test_vscode_install_script_installs_default_bundled_vsix";
import { enterScenarioTemporaryParent } from "../internal/enterScenarioTemporaryParent";

/**
 * Verifies the distinct compiler and editor process connections.
 *
 * 1. Run the existing snapshot, resident and broker process owners.
 * 2. Observe each editor terminal case and the bundled installation command.
 *
 * @evidence contracts/testing.md#behavioral-verification Each listed invocation calls its original real process or native compiler path, settles child outcomes and retains its independent verdict.
 * @evidence contracts/testing.md#independent-expectations Authored output and argv, literal closure statuses, requested cancellation and original error objects remain the oracles of the invoked owners.
 * @evidence contracts/testing.md#distinguishing-cases Snapshot options, resident rejection, shutdown and host death, broker process behavior, loader framing and contained cancellation, temporary-root cleanup and retention, server EOF, live-input exit, primary error ordering, default VSIX selection, supported resolution-recorder hooks, transform-host failure recovery and the shared compiler Program corpus each have a separate receipt.
 * @evidence contracts/testing.md#execution-ownership The Linux arm64 compatibility entry supplies the receipt recorder. Every callback here is required on that cell, including the POSIX VSIX command which is unavailable on Windows.
 * @evidence contracts/e2e.md#necessary-boundary Direct units can observe policy but cannot prove a real process receives an argv, terminates over a pipe, consults Node's public resolve hooks, suppresses or recovers a transform-host recheck, executes emitted output and watch transitions, or forwards the installed extension path.
 * @evidence contracts/e2e.md#shared-execution Each callback borrows built workspace artifacts and owns only the actual process lifetimes needed for its distinct terminal cases. Standalone compiler scenarios run under a private temporary parent outside the checkout and restore the inherited variables afterwards. No shared consumer preparation or package build is invoked.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity Process cases use independent fixtures or ephemeral peers. The invoked owners retain uncertain inputs and settle before the next receipt.
 * @evidence contracts/e2e.md#preserved-coverage The registered scenarios keep their actual process and stream controls. Other native process, installation and project fixtures retain independent owners.
 */
export async function case_compiler_protocol_boundaries(
  run: (
    id: string,
    action: () => void | false | Promise<void | false>,
  ) => Promise<void>,
): Promise<void> {
  await run("compiler.loader-command-lifetimes", loaderCommandLifetimeCorpus);
  await run(
    "test_testproject_exit_removes_joined_temporary_roots",
    test_testproject_exit_removes_joined_temporary_roots,
  );
  await run(
    "test_testproject_exit_retains_owned_roots_with_unknown_descendants",
    test_testproject_exit_retains_owned_roots_with_unknown_descendants,
  );
  await run(
    "case_snapshot_compiler_preserves_forwarded_arguments",
    case_snapshot_compiler_preserves_forwarded_arguments,
  );
  await run(
    "test_residenttransformprocess_lifecycle",
    test_residenttransformprocess_lifecycle,
  );
  await run(
    "test_residenttransformprocess_request_bounds",
    test_residenttransformprocess_request_bounds,
  );
  await run(
    "test_spawn_sync_resilient_broker_preserves_process_contract",
    test_spawn_sync_resilient_broker_preserves_process_contract,
  );
  await run(
    "test_ttscserver_exits_on_stdin_close",
    test_ttscserver_exits_on_stdin_close,
  );
  await run(
    "test_ttscserver_exits_on_exit_while_stdin_stays_open",
    test_ttscserver_exits_on_exit_while_stdin_stays_open,
  );
  await run(
    "test_ttscserver_session_reports_its_own_failure_before_its_shutdowns",
    test_ttscserver_session_reports_its_own_failure_before_its_shutdowns,
  );
  await run(
    "test_vscode_install_script_installs_default_bundled_vsix",
    test_vscode_install_script_installs_default_bundled_vsix,
  );
  await run(
    "compiler.resolution-recorder",
    test_resolution_recorder_observes_require_resolve_through_the_supported_hooks,
  );
  const restore = enterScenarioTemporaryParent();
  try {
    await run(
      "compiler.transform-host-failure",
      test_ttsc_transform_host_failure_reports_its_own_program_once,
    );
    await run(
      "compiler.shared-program",
      test_compiler_shared_program_preserves_emit_and_diagnostic_boundaries,
    );
  } finally {
    restore();
  }
}
