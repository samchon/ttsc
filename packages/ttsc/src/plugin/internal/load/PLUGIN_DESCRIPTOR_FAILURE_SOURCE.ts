/**
 * What both descriptor evaluators write when an evaluation fails, as the source
 * of the function `describeFailure`.
 *
 * It names the reason and, as `inputs`, the files that the thrown error lists
 * in `hostInputs`: a factory reads files that no resolution shows. The value
 * can be anything, so a member that throws or has another shape is left out and
 * never hides the reason. `readPluginDescriptorFailure` reads the answer.
 */
export const PLUGIN_DESCRIPTOR_FAILURE_SOURCE = [
  `function describeFailure(error) {`,
  `  const failure = { __ttscLoaderError: error instanceof Error ? error.message : String(error) };`,
  `  try {`,
  `    const { hostInputs } = error;`,
  `    if (Array.isArray(hostInputs)) failure.inputs = hostInputs.filter((file) => typeof file === "string");`,
  `  } catch {}`,
  `  return failure;`,
  `}`,
].join("\n");
