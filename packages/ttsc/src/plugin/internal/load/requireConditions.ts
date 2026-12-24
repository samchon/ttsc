import Module from "node:module";

/**
 * The conditions this process's `require.resolve` reads a package's `exports`
 * by, or `undefined` when the runtime does not tell them.
 *
 * They depend on the release and on the options of the process, such as
 * `--conditions`, and no documented member lists them. Node hands them to every
 * resolve hook, so one is registered for a single request of its own.
 *
 * @evidence contracts/common.md#principled-implementation The resolver itself states its conditions through the supported hook API; a runtime without that API yields no answer.
 * @evidence contracts/common.md#clear-and-simple-design One request, answered by the hook that reads its context.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No list of Node's conditions is copied, and the hook is removed again whatever the request does.
 * @evidence contracts/common.md#meaningful-documentation The prose states what the answer depends on and why a hook is asked.
 * @evidence contracts/portability.md#os-neutral-implementation The request ends at a builtin module, so no path is involved.
 * @evidence contracts/performance.md#efficient-algorithms One resolution of a builtin module, without file access.
 * @evidence contracts/performance.md#reuse-equivalent-work The conditions are fixed for a process, so it asks once.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One short list is kept, and the hook ends with its request.
 */
export function requireConditions(): readonly string[] | undefined {
  return (asked ??= { conditions: ask() }).conditions;
}

let asked: { conditions: readonly string[] | undefined } | undefined;

function ask(): readonly string[] | undefined {
  let conditions: readonly string[] | undefined;
  try {
    const hook = Module.registerHooks({
      resolve(_specifier, context) {
        conditions = [...context.conditions];
        return { shortCircuit: true, url: "node:path" };
      },
    });
    try {
      Module.createRequire(__filename)("ttsc-require-conditions");
    } finally {
      hook.deregister();
    }
  } catch {
    // An older runtime, or another one, has no such hooks.
  }
  return conditions;
}
