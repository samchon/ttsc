import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { SidecarEnvironment } from "../../../../packages/ttsc/lib/compiler/internal/sharedHost/SidecarEnvironment.js";
import { test_ttscserver_exits_on_exit_while_stdin_stays_open } from "../features/ttsc/ttscserver/test_ttscserver_exits_on_exit_while_stdin_stays_open";
import { test_ttscserver_exits_on_stdin_close } from "../features/ttsc/ttscserver/test_ttscserver_exits_on_stdin_close";
import {
  TtscserverClient,
  runTtscserverSession,
  waitForTtscserverOutcome,
} from "../internal/ttsc/internal/ttscserver";

/**
 * Verifies the installed editor launcher delivers native diagnostics for live
 * edits.
 *
 * 1. Initialize the candidate's launcher on an authored TypeScript project.
 * 2. Open the source and check its diagnostic and upstream language queries.
 * 3. Repair the assignment in the editor and require no findings.
 * 4. Join shutdown and require a pending notification wait to reject.
 * 5. Require independent exits with open stdin and with EOF before initialize.
 *
 * @evidence contracts/testing.md#behavioral-verification Framed stdio carries initialize, file watching registration, didOpen, pull diagnostics and four language requests to the native upstream. A rejected unknown method and a ranged edit exercise refusal and new-buffer state. Closing the same process rejects an unmatched notification wait.
 * @evidence contracts/testing.md#independent-expectations Assigning a string to a number requires TS2322 at the authored binding. Declared names, a declaration and its use prescribe the query results. Assigning 1 withdraws the finding. The pinned TypeScript-Go servers report InvalidRequest for unknown methods. Clean shutdown exits zero.
 * @evidence contracts/testing.md#distinguishing-cases Initial diagnostic, forwarded requests, rejected method, repaired buffer and close rejection establish separate outcomes. The edited source must stay unchanged on disk. Separate processes distinguish protocol exit with an open pipe from starting with immediate EOF and no handshake.
 * @evidence contracts/testing.md#execution-ownership The installed compatibility runner supplies a prepared consumer and exact candidate launcher. This scenario owns the private project and the launched editor connection, not candidate installation.
 * @evidence contracts/e2e.md#necessary-boundary Direct proxy and compiler units cannot prove the installed launcher selected a runnable native server, forwarded stdio and delivered a diagnostic from the real upstream process after a live edit.
 * @evidence contracts/e2e.md#shared-execution Both buffers and the unknown-method control use a single server session. The two pipe lifetimes each destroy their connection and require new processes. All three use the same installed leaf, launcher and compiler resolution.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity Each call owns a unique child directory beneath that candidate. Each process joins before the next starts or the project is released. On failure the current process is checked separately for direct closure. Unresolved close carries the owning directory and original failure to the caller.
 * @evidence contracts/e2e.md#preserved-coverage The installed launcher retains registration, hover, symbol, reference, completion, diagnostics, edit and close observations under compiler.lsp.transport. It also runs the original open-pipe exit and immediate-EOF assertions with their original deadlines. compiler.lsp.contributors retains sidecar actions, native mutation and abrupt termination.
 */
export async function case_lsp_transport(options: {
  launcher: string;
  cwd: string;
  env?: NodeJS.ProcessEnv;
  retain?: (reason: string) => void;
}): Promise<void> {
  const root = fs.mkdtempSync(path.join(options.cwd, "lsp-"));
  const source = path.join(root, "main.ts");
  const uri = pathToFileURL(source).href;
  const invalid =
    "// \u03c0\nexport const value: number = 'wrong';\nexport const copy = value;\n";
  const active: { client?: TtscserverClient } = {};
  try {
    fs.writeFileSync(source, invalid);
    fs.writeFileSync(
      path.join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: { strict: true, types: [] },
        files: ["main.ts"],
      }),
    );
    const env = SidecarEnvironment.merge(options.env ?? process.env);
    for (const key of [
      "NODE_PATH",
      "TTSC_BINARY",
      "TTSCSERVER_BINARY",
      "TTSC_TSGO_BINARY",
      "TTSC_LSP_PLUGINS_FILE",
      "TTSC_LSP_PLUGINS_JSON",
    ])
      SidecarEnvironment.write(env, key, undefined);
    const start = () => {
      const client = TtscserverClient.startInstalledLauncher(
        options.launcher,
        root,
        env,
      );
      active.client = client;
      return client;
    };
    const { closedWaiter } = await runTtscserverSession(
      start(),
      async (session) => {
        const initialized = await session.request<{
          capabilities?: {
            diagnosticProvider?: unknown;
            hoverProvider?: unknown;
            documentSymbolProvider?: unknown;
            referencesProvider?: unknown;
            completionProvider?: unknown;
          };
        }>(
          "initialize",
          {
            processId: process.pid,
            rootUri: pathToFileURL(root).href,
            capabilities: {
              workspace: {
                didChangeWatchedFiles: {
                  dynamicRegistration: true,
                  relativePatternSupport: true,
                },
              },
              textDocument: {
                completion: { contextSupport: true },
                diagnostic: {},
                documentSymbol: { hierarchicalDocumentSymbolSupport: true },
                hover: { contentFormat: ["markdown", "plaintext"] },
              },
            },
          },
          REQUEST_TIMEOUT,
        );
        assert.ok(initialized.capabilities?.diagnosticProvider);
        assert.ok(initialized.capabilities.hoverProvider);
        assert.ok(initialized.capabilities.documentSymbolProvider);
        assert.ok(initialized.capabilities.referencesProvider);
        assert.ok(initialized.capabilities.completionProvider);
        session.notify("initialized", {});
        session.notify("textDocument/didOpen", {
          textDocument: {
            languageId: "typescript",
            text: invalid,
            uri,
            version: 1,
          },
        });

        const diagnostics = () =>
          session.request<{
            kind: string;
            items?: Array<{ code: number; range: unknown; severity: number }>;
          }>(
            "textDocument/diagnostic",
            { textDocument: { uri } },
            REQUEST_TIMEOUT,
          );
        const initial = await diagnostics();
        assert.equal(initial.kind, "full");
        assert.deepEqual(
          initial.items?.map(({ code, range, severity }) => ({
            code,
            range,
            severity,
          })),
          [
            {
              code: 2322,
              range: {
                start: { line: 1, character: 13 },
                end: { line: 1, character: 18 },
              },
              severity: 1,
            },
          ],
        );
        await verifyLanguageQueries(session, source, uri);
        await assert.rejects(
          session.request("ttsc/testUnknownMethod", {}, REQUEST_TIMEOUT),
          /^Error: -32600: InvalidRequest$/,
        );

        session.notify("textDocument/didChange", {
          contentChanges: [
            {
              range: {
                start: { line: 1, character: 29 },
                end: { line: 1, character: 36 },
              },
              text: "1",
            },
          ],
          textDocument: { uri, version: 2 },
        });
        const repaired = await diagnostics();
        assert.equal(repaired.kind, "full");
        assert.deepEqual(repaired.items, []);
        assert.equal(fs.readFileSync(source, "utf8"), invalid);
        session.notify("textDocument/didClose", { textDocument: { uri } });
        const closedWaiter = session
          .waitForNotification(
            "textDocument/publishDiagnostics",
            () => false,
            REQUEST_TIMEOUT,
          )
          .then(
            () => undefined,
            (error: unknown) => error,
          );
        return { closedWaiter };
      },
      REQUEST_TIMEOUT,
    );
    assert.match(
      String(await closedWaiter),
      /ttscserver exited before response \(code=0, signal=null,/,
    );
    await test_ttscserver_exits_on_exit_while_stdin_stays_open(start);
    await test_ttscserver_exits_on_stdin_close(start);
  } catch (failure) {
    const { client } = active;
    if (client !== undefined) {
      try {
        const code = await waitForTtscserverOutcome(
          client.waitForExit(),
          1_000,
          "installed editor launcher did not close",
        );
        assert.notEqual(
          code,
          null,
          "installed editor launcher exited by signal",
        );
      } catch (closeFailure) {
        const reason = `Installed LSP project still has unresolved owners at ${root}`;
        const errors = [failure, closeFailure];
        try {
          options.retain?.(reason);
        } catch (retainFailure) {
          errors.push(retainFailure);
        }
        throw new AggregateError(errors, reason);
      }
    }
    try {
      fs.rmSync(root, { recursive: true });
    } catch (cleanup) {
      throw new AggregateError(
        [failure, cleanup],
        `Installed LSP project cleanup failed at ${root}`,
      );
    }
    throw failure;
  }
  fs.rmSync(root, { recursive: true });
}

const REQUEST_TIMEOUT = 60_000;

async function verifyLanguageQueries(
  session: TtscserverClient,
  source: string,
  uri: string,
): Promise<void> {
  const textDocument = { uri };
  const binding = { line: 1, character: 13 };
  const hover = await session.request<{ contents: unknown }>(
    "textDocument/hover",
    { position: binding, textDocument },
    REQUEST_TIMEOUT,
  );
  assert.match(JSON.stringify(hover.contents), /value: number/);
  assert.ok(
    session.serverRequestMethods().includes("client/registerCapability"),
  );
  const symbols = await session.request<Array<{ name: string }>>(
    "textDocument/documentSymbol",
    { textDocument },
    REQUEST_TIMEOUT,
  );
  assert.deepEqual(symbols.map(({ name }) => name).sort(), ["copy", "value"]);
  const references = await session.request<
    Array<{
      uri: string;
      range: { start: { line: number; character: number } };
    }>
  >(
    "textDocument/references",
    {
      context: { includeDeclaration: true },
      position: binding,
      textDocument,
    },
    REQUEST_TIMEOUT,
  );
  assert.deepEqual(
    references
      .filter(({ uri }) => path.relative(fileURLToPath(uri), source) === "")
      .map(({ range }) => `${range.start.line}:${range.start.character}`)
      .sort(),
    ["1:13", "2:20"],
  );
  type CompletionItem = { label: string };
  const completion = await session.request<
    CompletionItem[] | { items: CompletionItem[] }
  >(
    "textDocument/completion",
    {
      context: { triggerKind: 1 },
      position: { line: 2, character: 23 },
      textDocument,
    },
    REQUEST_TIMEOUT,
  );
  assert.ok(
    (Array.isArray(completion) ? completion : completion.items).some(
      ({ label }) => label === "value",
    ),
  );
}
