import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createMcpServer } from "@typia/mcp";
import typia from "typia";

import { TtscGraphApplication, TtscGraphSource } from "../TtscGraphApplication";
import { ITtscGraphApplication } from "../structures/ITtscGraphApplication";

/**
 * Describe the graph application as the controller an MCP server registers.
 *
 * `typia.llm.controller` reflects {@link ITtscGraphApplication} into the tool's
 * input and output schemas and its argument validator, with no hand-written
 * schema: the interface's JSDoc becomes the handshake instructions, the
 * method's becomes the tool description, and every property's becomes the
 * description of that field — including `audit`, whose JSDoc explains fact
 * provenance and coverage without claiming a second compiler check.
 *
 * Only a source the typia transform compiled can run it.
 *
 * @evidence contracts/common.md#principled-implementation The compiler generates schemas and validator from the interface the application implements, so they cannot differ from it.
 * @evidence contracts/common.md#clear-and-simple-design The one generated part of the server stands alone, and what serves it takes any controller.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No schema is written by hand, and an untransformed source throws instead of serving an empty one.
 * @evidence contracts/common.md#meaningful-documentation The comment states what each JSDoc becomes and what the function needs to run.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The controller holds the application it was given and no resource of its own.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The schema is a generated literal, with no loop of its own.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work called once per process; the schema reflection happens at compile time.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation It builds an in-memory object.
 */
export function reflectGraph(
  application: TtscGraphApplication,
): Parameters<typeof createMcpServer<ITtscGraphApplication>>[0] {
  return typia.llm.controller<ITtscGraphApplication>("ttsc-graph", application);
}

/**
 * Build the MCP server for a graph. `reflect` supplies the controller of its
 * tool, as {@link reflectGraph} generates it.
 *
 * The library owns registration and sends structured results once by default.
 * Its version option identifies this graph server in the handshake without
 * changing SDK internals after construction.
 *
 * @evidence contracts/common.md#principled-implementation The typed controller supplies reflected schemas and executor dispatch; the supported version option sets the MCP implementation identity at construction.
 * @evidence contracts/common.md#clear-and-simple-design The integration delegates registration and result serialization to the library instead of maintaining another transport implementation.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Handshake version uses the public createMcpServer option; no SDK private field or foreign method is patched.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs name the supplier of the controller, structured-result ownership and public version configuration.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources returns a server whose transport lifetime startServer owns.
 * @evidenceExclude contracts/performance.md#efficient-algorithms builds the MCP server once from the typia controller, with no loop of its own.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work called once per process; the schema reflection happens at compile time.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation creates an in-memory MCP server object; startServer attaches the stdio transport.
 */
export function createServer(
  graph: TtscGraphSource,
  version: string,
  reflect: typeof reflectGraph = reflectGraph,
): McpServer {
  return createMcpServer(reflect(new TtscGraphApplication(graph)), { version });
}
