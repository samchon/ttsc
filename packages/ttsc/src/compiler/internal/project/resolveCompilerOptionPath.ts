import path from "node:path";

/**
 * Resolve a path from a config file, including an inherited input pattern.
 * TypeScript-Go accepts both separators on every host. A leading `${configDir}`
 * chooses the consuming project even when its case differs. Only the exact
 * spelling is substituted, as in tsoptions/tsconfigparsing.go.
 *
 * @param declaringDir Directory of the config that supplied the path.
 * @param configDir Directory of the project consuming the merged options.
 * @param value The config spelling before native path resolution.
 * @evidence contracts/common.md#principled-implementation The two anchors follow the compiler's template test. Replacing the template with ./ keeps a following slash relative to the consuming project.
 * @evidence contracts/common.md#clear-and-simple-design The option reader and the input walker share one conversion from config syntax to native paths.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The template prefix decides the anchor without probing either directory or guessing which one exists.
 * @evidence contracts/common.md#meaningful-documentation The parameters distinguish a preset from the consuming project and the summary explains the case rule.
 * @evidence contracts/portability.md#os-neutral-implementation Fold config separators before path.resolve on every host. Even absolute inherited values return with native separators. Native directory entries never pass through this conversion.
 * @evidence contracts/performance.md#efficient-algorithms A bounded prefix check, separator normalization and native resolution take linear work in the path text.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The caller supplies one spelling and both anchors. There is no lookup or shared filesystem reading.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Only the resulting path escapes the call.
 */
export function resolveCompilerOptionPath(
  declaringDir: string,
  configDir: string,
  value: string,
): string {
  const normalized = value.replaceAll("\\", "/");
  const template = "${configDir}";
  return normalized.slice(0, template.length).toLowerCase() === "${configdir}"
    ? path.resolve(configDir, normalized.replace(template, "./"))
    : path.resolve(declaringDir, normalized);
}
