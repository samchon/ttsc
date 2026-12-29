import { windowsEnvironmentNames } from "./windowsEnvironmentNames";

/**
 * Answer what a plugin would read for a name in `environment`: the value, or
 * null when the variable is unset.
 *
 * A caller that already merged its environment can supply a function instead,
 * which then owns the rule for names.
 *
 * @evidence contracts/common.md#principled-implementation The answer has the form of a recorded read, where null is an unset variable and an empty string is a value.
 * @evidence contracts/common.md#clear-and-simple-design One reader carries the name rule for every comparison with a recorded read.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No variable is special, and an inherited property of the environment object is not a variable.
 * @evidence contracts/common.md#meaningful-documentation The prose states what null means and who owns the name rule of a supplied function.
 * @evidence contracts/portability.md#os-neutral-implementation Windows names compare without case and the lexically first spelling answers, as in ttsc's sidecar environment. Other systems compare names exactly.
 * @evidence contracts/performance.md#efficient-algorithms Windows scans the names of an environment once, at the first question. Elsewhere each question is one lookup.
 * @evidence contracts/performance.md#reuse-equivalent-work The questions of one reader share its name index. The caller supplies an environment that stands still meanwhile.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The index holds names only and ends with the reader.
 */
export function environmentInputReader(
  environment: NodeJS.ProcessEnv | ((name: string) => string | undefined),
  platform: NodeJS.Platform = process.platform,
): (name: string) => string | null {
  if (typeof environment === "function")
    return (name) => environment(name) ?? null;
  if (platform !== "win32")
    return (name) =>
      Object.hasOwn(environment, name) ? (environment[name] ?? null) : null;
  let names: ReadonlyMap<string, string> | undefined;
  return (name) => {
    names ??= windowsEnvironmentNames(environment);
    const key = names.get(name.toUpperCase());
    return key === undefined ? null : (environment[key] ?? null);
  };
}
