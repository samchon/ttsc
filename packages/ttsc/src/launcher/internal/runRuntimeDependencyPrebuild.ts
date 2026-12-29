/**
 * Sequentially prebuild and publish each dependency `tsconfig` for a `ttsx`
 * background prebuild worker, continuing past individual failures so the main
 * program reports any failing project when it reaches it.
 *
 * @evidence contracts/common.md#principled-implementation Stores each built project before starting the next so admission locks never nest, and isolates per-project errors to allow remaining projects to prebuild.
 * @evidence contracts/common.md#clear-and-simple-design Extracts the sequential prebuild loop from the CLI worker bootstrap for direct unit testing.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Never fabricates build outputs for failed projects; failed projects simply remain unbuilt for the program to handle.
 * @evidence contracts/common.md#meaningful-documentation States sequential publish-before-next ordering and error isolation.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure async loop over injected callbacks.
 * @evidence contracts/performance.md#efficient-algorithms Linear sequential loop over supplied project list with no parallel lock contention.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work `installRuntimeHooks.prebuild` owns build cache reuse.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains no state beyond the loop.
 */
export async function runRuntimeDependencyPrebuild(
  projects: readonly string[],
  hooks: {
    readonly prebuild: (tsconfig: string) => void;
    readonly publishPrebuilt: () => Promise<void>;
  },
): Promise<void> {
  for (const tsconfig of projects) {
    try {
      hooks.prebuild(tsconfig);
      await hooks.publishPrebuilt();
    } catch {
      // The program builds this project itself when it reaches it.
    }
  }
}
