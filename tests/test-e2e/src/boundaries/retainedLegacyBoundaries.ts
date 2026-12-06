import { test_ttsx_builds_a_failing_project_once_for_every_file_it_owns } from "../features/ttsc/ttsx-runtime/test_ttsx_builds_a_failing_project_once_for_every_file_it_owns";
import { test_ttsx_ttsc_cache_dir_relocates_the_runtime_cache } from "../features/ttsc/ttsx-runtime/test_ttsx_ttsc_cache_dir_relocates_the_runtime_cache";
import { enterScenarioTemporaryParent } from "../internal/enterScenarioTemporaryParent";

type Cell =
  | "win32-x64"
  | "linux-arm64"
  | "darwin-arm64"
  | "linux-x64-typescript-7.1";

type Operation = () => unknown;

/**
 * Run the legacy entries whose assertions have no other executed owner.
 *
 * Only two runtime scenarios await their transferred package unit tests before
 * final retirement. Each runs once here, under its original name, on the cell
 * whose host it needs. The receipt gate checks each name against the coverage
 * ledger.
 *
 * 1. Select the cell's remaining standalone scenarios.
 * 2. Await each scenario under the private temporary parent the fallback used, and
 *    report a false result with the reason its host lacks.
 *
 * @evidence contracts/testing.md#behavioral-verification Each registration calls the original exported body with its own launches and assertions; this dispatcher adds no expectation.
 * @evidence contracts/testing.md#independent-expectations Expectations stay in the original bodies, authored independently of this placement.
 * @evidence contracts/testing.md#distinguishing-cases Every body has its own receipt, so one failure or skip cannot hide another. A false result becomes the host capability skip that the ledger permits for that cell only.
 * @evidence contracts/testing.md#execution-ownership The candidate boundary runner calls this function with its receipt observer for the selected cell. The coverage ledger lists every name per cell, and the gate rejects a missing, duplicate or unplanned receipt.
 * @evidence contracts/e2e.md#necessary-boundary The retained distinctions await their direct package unit owners before retirement.
 * @evidence contracts/e2e.md#shared-execution Standalone scenarios prepare private projects and share only the Go object cache, as they did in the fallback.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity Bodies run one after another. Standalone scenarios share the physical temporary parent outside the checkout and restore the previous temporary variables afterwards.
 * @evidence contracts/e2e.md#preserved-coverage Each legacy entry without another executed owner runs once on a cell where the legacy matrix also ran it, so no retained assertion depends on the removed workflow.
 */
export async function retainedLegacyBoundaries(
  cell: Cell,
  run: (
    id: string,
    operation: () => Promise<void | { skip: string }>,
  ) => Promise<void>,
): Promise<void> {
  const scenarios = SCENARIOS[cell];
  if (scenarios.length === 0) return;
  const scenario = (id: string, operation: Operation, capability?: string) =>
    run(id, async () =>
      (await operation()) === false
        ? { skip: capability ?? "Legacy callback returned false" }
        : undefined,
    );
  const restore = enterScenarioTemporaryParent();
  try {
    for (const [id, operation, capability] of scenarios)
      await scenario(id, operation, capability);
  } finally {
    restore();
  }
}

/**
 * Standalone fallback scenarios, by cell, with the capability a false result
 * reports.
 */
const SCENARIOS: Record<
  Cell,
  readonly (readonly [string, Operation, string?])[]
> = {
  "win32-x64": [],
  "linux-arm64": [],
  "darwin-arm64": [],
  "linux-x64-typescript-7.1": [
    [
      "test_ttsx_builds_a_failing_project_once_for_every_file_it_owns",
      test_ttsx_builds_a_failing_project_once_for_every_file_it_owns,
    ],
    [
      "test_ttsx_ttsc_cache_dir_relocates_the_runtime_cache",
      test_ttsx_ttsc_cache_dir_relocates_the_runtime_cache,
    ],
  ],
};
