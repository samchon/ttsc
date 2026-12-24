import { createHash } from "node:crypto";

/**
 * The line by which a native host states that it reported every TypeScript
 * diagnostic of the Program its command named.
 *
 * This is the Go driver's side of the protocol, written here so a case can
 * answer as a host does, or as one that signs for another process.
 *
 * @param args The arguments the host was started with.
 * @param env The environment it was started with, which holds the token.
 * @param pid The process the receipt names.
 */
export function signDiagnosticsReceipt(
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  pid: number,
): string {
  const command = createHash("sha256");
  for (const part of [
    ...args,
    ...[
      "TTSC_TSGO_ARGS",
      "TTSC_TSGO_ARGS_CWD",
      "TTSC_SEMANTIC_CONFIG_PATH",
      "TTSC_PLUGIN_CONFIG_DIR",
      "TTSC_COMPILATION_SNAPSHOT",
      "TTSC_LINKED_PLUGINS_JSON",
    ].map((name) => env[name] ?? ""),
  ])
    command.update(part, "utf8").update("\0");
  return `\n${env.TTSC_DIAGNOSTICS_COMPLETION_TOKEN} ${JSON.stringify({
    command: command.digest("hex"),
    pid,
  })}\n`;
}
