import { compilerEnvironment } from "./compilerEnvironment";

/**
 * Identify what a normalized invocation snapshot asks of the compiler: its
 * arguments with their directory, and the other variables of ttsc that select a
 * compile, such as another compiler (samchon/ttsc#2746).
 *
 * Node's own `NODE_OPTIONS` and `NODE_PATH` are absent. Hosts change them
 * between their processes, and a record written by one is proven by another.
 *
 * @evidence contracts/common.md#principled-implementation The ordered pair retains raw argv and cwd, where absence differs from explicit empty argv, and ttsc's own projection names the other variables.
 * @evidence contracts/common.md#clear-and-simple-design All cache owners use this projection, separate from capture.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No argument is dropped based on a consumer or expected output.
 * @evidence contracts/common.md#meaningful-documentation The headline states the normalized-snapshot premise and scope, and the next paragraph what is absent.
 * @evidence contracts/portability.md#os-neutral-implementation resolveCompilerEnvironment normalizes native environment names; cwd spelling and JSON argv remain unchanged.
 * @evidence contracts/performance.md#efficient-algorithms One pass over the variable names selects the rows, and serialization scans their text.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work This projection owns no cache or shared operation.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Only the returned string escapes the call.
 */
export function compilerEnvironmentIdentity(
  env: NodeJS.ProcessEnv = process.env,
): string {
  return JSON.stringify([
    env.TTSC_TSGO_ARGS ?? null,
    env.TTSC_TSGO_ARGS_CWD ?? null,
    ...compilerEnvironment
      .selection(env)
      .filter(([name]) => !name.startsWith("NODE_")),
  ]);
}
