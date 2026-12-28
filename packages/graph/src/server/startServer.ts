import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallbackScope } from "ttsc/internal/callback-scope";

import { GraphHost } from "../internal/GraphHost";
import type { IGraphHost } from "../internal/IGraphHost";
import { TtscGraphSession } from "../model/TtscGraphSession";
import { createServer, type reflectGraph } from "./createServer";
import { formatGraphFailure } from "./formatGraphFailure";

/**
 * Serve the graph tools over MCP on stdio. The server answers the MCP handshake
 * immediately and opens the resident incremental graph session on the first
 * real tool call, so a large project cannot make the client give up before
 * tools are advertised and an escape request still performs no graph work.
 *
 * The end of the input, or its failure, closes any lazily created native
 * session. A server that cannot be built rejects, and its caller ends the
 * process, so the client sees the end of the output instead of waiting for an
 * answer.
 *
 * @evidence contracts/common.md#principled-implementation A lazy provider opens the resident graph on demand while the stdio MCP transport advertises tools independently of index creation.
 * @evidence contracts/common.md#clear-and-simple-design This boundary owns transport wiring and session lifetime; createServer owns reflected tools and the session owns native snapshots.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts An escape request does not trigger a forced graph build or a fabricated empty graph response.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains lazy indexing and shutdown ownership; option comments specify project coordinates and handshake version.
 * @evidence contracts/portability.md#os-neutral-implementation The stdio transport and native session abstracts process handling across hosts; cwd and tsconfig are passed as project coordinates without shell interpolation.
 * @evidence contracts/performance.md#efficient-algorithms Startup registers one tool and transport without scanning the project; index work occurs only when the provider is requested.
 * @evidence contracts/performance.md#reuse-equivalent-work One resident session is shared by all tool calls for the selected project and refreshes its generation before use.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The server owns at most one session; the end or the failure of the input joins its child processes and pending requests; shutdown failure retains its nonzero exit and nested passive diagnostic.
 */
export async function startServer(
  options: {
    /** Project working directory, defaulting to the process directory. */
    cwd?: string;

    /**
     * Configuration path interpreted relative to cwd, defaulting to
     * tsconfig.json.
     */
    tsconfig?: string;

    /** Upstream mapper permission fixed for this server's resident session. */
    runExternalCode?: boolean;

    /** Server version reported in the MCP handshake. */
    version: string;
  },
  host: IGraphHost = GraphHost.NATIVE,
  reflect?: typeof reflectGraph,
): Promise<void> {
  const cwd = options.cwd ?? process.cwd();
  const tsconfig = options.tsconfig ?? "tsconfig.json";
  let session: TtscGraphSession | undefined;
  let closed = false;
  const server = createServer(
    async () => {
      if (closed) throw new Error("@ttsc/graph: server is closed");
      session ??= new TtscGraphSession(
        { cwd, tsconfig, runExternalCode: options.runExternalCode },
        host,
      );
      return session.graph();
    },
    options.version,
    reflect,
  );
  const transport = new StdioServerTransport(host.stdin, host.stdout);
  const scope = new CallbackScope((error) => {
    host.write("stderr", `@ttsc/graph: ${formatGraphFailure(error)}\n`);
    host.complete(1);
  });
  // An input that fails is closed without an end, and one that ended does not
  // have to close.
  for (const event of ["end", "close"])
    scope.listen("the end of the input", host.stdin, event, () => {
      if (closed) return;
      closed = true;
      return session?.close();
    });
  await server.connect(transport);
}
