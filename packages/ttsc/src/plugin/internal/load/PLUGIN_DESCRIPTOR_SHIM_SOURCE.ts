import path from "node:path";

import { PLUGIN_DESCRIPTOR_FAILURE_SOURCE } from "./PLUGIN_DESCRIPTOR_FAILURE_SOURCE";
import { PLUGIN_INPUT_OBSERVATION_PATH } from "./PLUGIN_INPUT_OBSERVATION_PATH";

/**
 * The descriptor shim's emitted source.
 *
 * Exported so a regression can inspect the same bytes ttsx executes. This
 * template consumes its own escapes, so reading this file's text instead would
 * check characters no consumer ever sees — and a dropped backslash turns an
 * escape into the character it was escaping: a raw line terminator inside a
 * string literal, which stops the shim parsing and takes every descriptor load
 * with it.
 */
export const PLUGIN_DESCRIPTOR_SHIM_SOURCE = [
  `// @ts-nocheck`,
  `import { writeFileSync } from "node:fs";`,
  `import { createRequire } from "node:module";`,
  `import { pathToFileURL } from "node:url";`,
  // The import is inside the try, not above it. A descriptor that cannot be
  // found, or whose module body throws, fails exactly where a descriptor
  // whose factory throws does, and a caller deserves the same reason for
  // both — "Cannot find module ./missing" is as actionable as anything the
  // factory could have said.
  `try {`,
  `  const { PluginDescriptorInputObservation } = createRequire(import.meta.url).cache[${JSON.stringify(PLUGIN_INPUT_OBSERVATION_PATH)}].exports;`,
  `  const { PluginDescriptorInputReport } = createRequire(import.meta.url)(${JSON.stringify(path.resolve(path.dirname(PLUGIN_INPUT_OBSERVATION_PATH), "PluginDescriptorInputReport.js"))});`,
  `  const { PluginDescriptorInputRecorder } = createRequire(import.meta.url)(${JSON.stringify(path.resolve(path.dirname(PLUGIN_INPUT_OBSERVATION_PATH), "PluginDescriptorInputRecorder.js"))});`,
  // Runtime hooks are installed before this shim loads. Arm their internal
  // side channel only for the descriptor import itself, after this shim's own
  // imports have resolved, so ttsc implementation files never become project
  // cache inputs.
  `  process.env.TTSC_PLUGIN_DESCRIPTOR_INPUTS_ACTIVE = "1";`,
  `  PluginDescriptorInputRecorder.watchHooks();`,
  `  const mod = await import(pathToFileURL(process.env.TTSC_PLUGIN_ENTRY).href);`,
  `  const context = JSON.parse(process.env.TTSC_PLUGIN_CONTEXT);`,
  `  const candidate = mod.createTtscPlugin ?? mod.default ?? mod.plugin ?? mod;`,
  `  const descriptor =`,
  `    typeof candidate === "function" ? candidate(context) : candidate;`,
  // Membership must be checked before JSON drops functions, undefined values,
  // and inherited properties. The parent cannot recover those descriptor keys.
  `  if (descriptor && typeof descriptor === "object" && ("transformSource" in descriptor || "transformOutput" in descriptor)) {`,
  `    throw new Error("ttsc: plugin descriptor declares unsupported JS transform functions; declare a native backend instead");`,
  `  }`,
  `  const serializedDescriptor = JSON.stringify(descriptor);`,
  // The inputs that moved while the descriptor ran join the report as unstable
  // ones before it closes.
  `  const recorded = PluginDescriptorInputRecorder.finish();`,
  `  PluginDescriptorInputReport.finish();`,
  `  const observation = PluginDescriptorInputObservation.snapshot();`,
  `  observation.complete = observation.complete && recorded.complete === true;`,
  `  const payload = { observation };`,
  `  if (serializedDescriptor !== undefined) payload.descriptor = JSON.parse(serializedDescriptor);`,
  `  writeFileSync(process.env.TTSC_PLUGIN_DESCRIPTOR_OUT, JSON.stringify(payload));`,
  `} catch (error) {`,
  // The stack streams to the user's stderr on its own. This puts the reason
  // a caller can act on into the channel the parent already reads, so the
  // failure is not reduced to a bare exit status.
  // The escape is doubled on purpose: this template consumes one level, so
  // `\\n` here is what puts the two-character escape into the emitted shim.
  // A single `\n` would put a raw line terminator inside a string literal,
  // and the shim would stop parsing — taking every descriptor load with it.
  `  process.stderr.write((error instanceof Error && error.stack ? error.stack : String(error)) + "\\n");`,
  `  try {`,
  `    writeFileSync(process.env.TTSC_PLUGIN_DESCRIPTOR_OUT, JSON.stringify(describeFailure(error)));`,
  `  } catch {}`,
  `  process.exit(1);`,
  `}`,
  PLUGIN_DESCRIPTOR_FAILURE_SOURCE,
  ``,
].join("\n");
