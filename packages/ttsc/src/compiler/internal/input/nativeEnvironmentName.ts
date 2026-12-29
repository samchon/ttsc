/**
 * Canonicalize an environment variable name under the target platform's lookup
 * rule: uppercase on Windows, exact spelling elsewhere.
 *
 * @param name Environment variable name.
 * @param platform Target platform; defaults to the running platform.
 * @evidence contracts/common.md#principled-implementation Matches Windows case-insensitive environment names and POSIX exact names at one owner.
 * @evidence contracts/common.md#clear-and-simple-design One pure function shared by `ttsc`, `@ttsc/unplugin`, and `@ttsc/metro`.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Takes `platform` as an explicit defaulted parameter so callers and unit tests never mutate `process.platform`.
 * @evidence contracts/common.md#meaningful-documentation States the platform rule and default parameter.
 * @evidence contracts/portability.md#os-neutral-implementation Isolates Windows uppercasing to the `win32` branch while leaving POSIX names untouched.
 * @evidence contracts/performance.md#efficient-algorithms Constant-time branch and at most one ASCII/UTF-16 uppercase conversion of `name`.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Trivial string operation; no cache warranted.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
 */
export function nativeEnvironmentName(
  name: string,
  platform: NodeJS.Platform = process.platform,
): string {
  return platform === "win32" ? name.toUpperCase() : name;
}
