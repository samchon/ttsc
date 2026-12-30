import { nativeRealpath } from "../../../internal/pathIdentity/nativeRealpath";

/**
 * The physical path a location leads to, or an empty text where it leads
 * nowhere.
 *
 * @param realpath Names the physical path, or throws where nothing stands; the
 *   filesystem's own by default.
 * @evidence contracts/common.md#principled-implementation The filesystem resolves every link on the way itself.
 * @evidence contracts/common.md#clear-and-simple-design One comparable text says where a link leads and that it leads nowhere.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A failure is an answer of its own and never the location's own spelling.
 * @evidence contracts/common.md#meaningful-documentation The summary states both answers.
 * @evidence contracts/portability.md#os-neutral-implementation The native resolution answers on every platform.
 * @evidence contracts/performance.md#efficient-algorithms One native call.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The question is about the present state.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is kept.
 */
export function physicalPathOf(
  location: string,
  realpath: (location: string) => string = nativeRealpath,
): string {
  try {
    return realpath(location);
  } catch {
    return "";
  }
}
