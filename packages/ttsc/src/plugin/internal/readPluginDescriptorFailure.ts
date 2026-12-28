import fs from "node:fs";
import path from "node:path";

/**
 * Read what a descriptor evaluator wrote to its result file when it stopped on
 * an error it can name (`PLUGIN_DESCRIPTOR_FAILURE_SOURCE`).
 *
 * This is the other half of classifying how the evaluation ended: the status
 * says that it failed (`pluginDescriptorProcessFailure`), and this says why.
 *
 * Only a well-formed envelope is honoured. A real descriptor never carries its
 * key, and every other shape leaves the process status to speak for itself: an
 * absent file, an evaluator that died before writing, a half-written result, or
 * a descriptor written before a later non-zero exit.
 *
 * @param outputPath The result file.
 * @returns The trimmed reason, empty when there is none; the absolute paths
 *   that the error lists as files that can repair it; and whether `ttsx` can
 *   load what Node could not.
 * @evidence contracts/common.md#principled-implementation Every member comes from the evaluator's own envelope, and a file without one names neither a reason nor a file to repair.
 * @evidence contracts/common.md#clear-and-simple-design One reader answers all three questions about one file, while the process classifier interprets launch, signal and status.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The reserved key is a field of the protocol, so no error text is interpreted. A relative path has no known base and is left out.
 * @evidence contracts/common.md#meaningful-documentation The prose lists the refused shapes, and the return tag states each member.
 * @evidence contracts/portability.md#os-neutral-implementation Node reads the native path as given, and its path module decides what is absolute.
 * @evidence contracts/performance.md#efficient-algorithms One read and one parse of a small file, only after a failure.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each evaluation writes a file of its own.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The answer belongs to the caller, and no descriptor stays open.
 */
export function readPluginDescriptorFailure(outputPath: string): {
  inputs: string[];
  reason: string;
  retryWithTtsx: boolean;
} {
  let envelope: {
    __ttscLoaderError?: unknown;
    __ttscRetryWithTtsx?: unknown;
    inputs?: unknown;
  } | null = null;
  try {
    envelope = JSON.parse(fs.readFileSync(outputPath, "utf8"));
  } catch {
    // Without a readable envelope the status alone tells the failure.
  }
  const reason = envelope?.__ttscLoaderError;
  if (typeof reason !== "string")
    return { inputs: [], reason: "", retryWithTtsx: false };
  return {
    inputs: Array.isArray(envelope?.inputs)
      ? envelope.inputs.filter(
          (file): file is string =>
            typeof file === "string" && path.isAbsolute(file),
        )
      : [],
    reason: reason.trim(),
    retryWithTtsx: envelope?.__ttscRetryWithTtsx === true,
  };
}
