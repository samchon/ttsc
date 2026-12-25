import { windowsEnvironmentNames } from "../../../compiler/internal/input/windowsEnvironmentNames";

/**
 * Read Windows launcher variables for one synchronous search or validation.
 * An exact value wins. Otherwise the lexically first spelling with the same
 * lowercase name wins, even if another alias was inserted first.
 *
 * @evidence contracts/common.md#principled-implementation The launcher and its witness use the same precedence for supplied environments with several aliases.
 * @evidence contracts/common.md#clear-and-simple-design One reader owns the index for a single observation.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Only the requested values are read. The environment is never rewritten.
 * @evidence contracts/common.md#meaningful-documentation The comment states both precedence and the lifetime of the reader.
 * @evidence contracts/portability.md#os-neutral-implementation Only Windows tool lookups select this policy.
 * @evidence contracts/performance.md#efficient-algorithms Exact lookups need no index. The first miss selects the least spelling per lowercase name in one pass.
 * @evidence contracts/performance.md#reuse-equivalent-work All aliases in one search share the same enumeration.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The reader keeps only its input and one spelling per name until the synchronous operation ends.
 */
export function windowsGoEnvironment(
  env: NodeJS.ProcessEnv,
): (name: string) => string | undefined {
  let names: ReadonlyMap<string, string> | undefined;
  return (name) => {
    const exact = env[name];
    if (exact !== undefined) return exact;
    names ??= windowsEnvironmentNames(env, (key) => key.toLowerCase());
    const key = names.get(name.toLowerCase());
    return key === undefined ? undefined : env[key];
  };
}
