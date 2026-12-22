import fs from "node:fs";
import http from "node:http";
import type { Socket } from "node:net";
import path from "node:path";
import { HeldTerminationSignals } from "ttsc/internal/termination-signals";

import { TtscGraphLauncherArguments } from "./TtscGraphLauncherArguments";
import { TtscGraphViewSnapshot } from "./TtscGraphViewSnapshot";
import { GraphHost } from "./internal/GraphHost";
import type { IGraphHost } from "./internal/IGraphHost";
import { InstalledGraphBinary } from "./internal/InstalledGraphBinary";
import { TtscGraphNativeArguments } from "./model/TtscGraphNativeArguments";
import { publishArtifacts } from "./model/publishedArtifacts";
import { captureProcessOutput, ensureExecutable } from "./nativeExecutable";
import { reduce } from "./reduce";
import { resolveGraphBinary } from "./resolveGraphBinary";

/**
 * `ttsc-graph view`: build the project's code graph, reduce it, and serve a
 * self-contained 3D viewer on a localhost port, opening the browser. The native
 * binary produces the graph (the same `dump` the docs document); everything
 * else is local and offline. The process stays alive serving until Ctrl+C.
 *
 * @evidence contracts/common.md#principled-implementation Loopback binding must succeed before native preparation starts. Only a version-validated, reduced snapshot and bundled assets become ready; requests during preparation receive 503.
 * @evidence contracts/common.md#clear-and-simple-design CLI parsing, native capture, reduction and loopback serving have explicit boundaries; browser opening is a best-effort convenience.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Native failure remains a nonzero outcome and viewer absence remains an installation error rather than a fallback to fabricated graph data.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains offline operation, native producer responsibility and the process lifetime.
 * @evidence contracts/portability.md#os-neutral-implementation Binary selection and Node paths/fs use native abstractions; browser opening isolates Windows start, macOS open and other-host xdg-open commands.
 * @evidence contracts/performance.md#efficient-algorithms Native capture and reduction process the dump once; JSON and viewer assets are materialized once and reused by HTTP responses.
 * @evidence contracts/performance.md#reuse-equivalent-work All requests to this one-shot viewer share the same reduced graph string and asset buffers; a new source snapshot requires another viewer invocation.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Capture descriptors are created after artifact publication, whose plugin wait a signal can end at once, and are disposed in finally. Signal cancellation cancels scheduled preparation or publication, drops the payload and closes owned sockets/server; bind failure releases signal listeners without starting native work. The listeners are held, so a synchronous wait for another process during preparation, such as a plugin build lock, sets them aside and a signal ends the viewer at once; a child the preparation runs keeps them, and its signal is handled once the child returns.
 */
export function runView(
  argv: readonly string[],
  host: IGraphHost = GraphHost.NATIVE,
): number | void {
  const opts = TtscGraphLauncherArguments.view(argv);

  // The producer belongs to this package's installation; `--cwd` selects the
  // project the native process graphs and, by its TypeScript line, which of
  // the installation's producers graphs it.
  const binary = resolveGraphBinary(host.env, opts.cwd, host);
  if (binary === null) {
    host.write("stderr", `${InstalledGraphBinary.missingMessage(host)}\n`);
    return 1;
  }
  ensureExecutable(binary, host.platform);

  let prepared: Exclude<ReturnType<typeof prepareView>, number> | undefined;
  let state: "binding" | "preparing" | "ready" | "closing" | "closed" =
    "binding";
  let pending: NodeJS.Immediate | undefined;
  let closeRequested = false;
  let endpoint = `127.0.0.1:${opts.port}`;
  const connections = new Set<Socket>();
  const server = http.createServer((req, res) => {
    if (state !== "ready" || prepared === undefined) {
      res.writeHead(503, {
        "content-type": "text/plain; charset=utf-8",
        connection: "close",
      });
      res.end("The graph viewer is not ready.\n");
      return;
    }
    const url = (req.url ?? "/").split("?")[0];
    if (url === "/graph.json") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(prepared.graphJson);
    } else if (url === "/viewer.js") {
      res.writeHead(200, {
        "content-type": "application/javascript; charset=utf-8",
      });
      res.end(prepared.viewerJs);
    } else {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(prepared.indexHtml);
    }
  });
  const signalReleases: (() => void)[] = [];
  const releaseSignals = (): void => {
    for (const release of signalReleases.splice(0)) release();
  };
  const reportCloseFailure = (error: Error): void => {
    host.complete(1);
    host.write(
      "stderr",
      `@ttsc/graph: could not close the 3D viewer at ${endpoint} (${error.message}).\n`,
    );
  };
  const stop = (): void => {
    if (state === "closed") return;
    state = "closing";
    if (pending !== undefined) {
      clearImmediate(pending);
      pending = undefined;
    }
    prepared = undefined;
    for (const connection of connections) connection.destroy();
    // If cancellation preceded the listening event, that event owns closure.
    if (!server.listening || closeRequested) return;
    closeRequested = true;
    try {
      server.close((error) => {
        if (error) reportCloseFailure(error);
      });
    } catch (error) {
      reportCloseFailure(
        error instanceof Error ? error : new Error(String(error)),
      );
    }
  };
  const interrupt = (): void => {
    host.complete(130);
    stop();
  };
  const terminate = (): void => {
    host.complete(143);
    stop();
  };
  server.on("connection", (connection) => {
    connections.add(connection);
    connection.once("close", () => connections.delete(connection));
    if (state === "closing" || state === "closed") connection.destroy();
  });
  server.once("close", () => {
    if (pending !== undefined) {
      clearImmediate(pending);
      pending = undefined;
    }
    state = "closed";
    prepared = undefined;
    releaseSignals();
  });
  server.on("error", (error: NodeJS.ErrnoException) => {
    const detail =
      typeof error.code === "string"
        ? `${error.code}: ${error.message}`
        : error.message;
    host.write(
      "stderr",
      `@ttsc/graph: could not serve the 3D viewer at ${endpoint} (${detail}).\n`,
    );
    host.complete(1);
    if (!server.listening && !closeRequested) {
      state = "closed";
      if (pending !== undefined) {
        clearImmediate(pending);
        pending = undefined;
      }
      prepared = undefined;
      releaseSignals();
    } else stop();
  });
  // Held, so a synchronous wait for another process during preparation, such
  // as a plugin build lock, sets them aside and a signal then ends the viewer
  // at once instead of after the wait.
  signalReleases.push(
    HeldTerminationSignals.hold("SIGINT", interrupt),
    HeldTerminationSignals.hold("SIGTERM", terminate),
  );
  try {
    server.listen(opts.port, "127.0.0.1", () => {
      if (state === "closing") {
        stop();
        return;
      }
      if (state !== "binding") return;
      const address = server.address();
      const port =
        typeof address === "object" && address ? address.port : opts.port;
      endpoint = `127.0.0.1:${port}`;
      state = "preparing";
      pending = setImmediate(() => {
        pending = undefined;
        if (state !== "preparing") return;
        try {
          const result = prepareView(opts, binary, host);
          if (typeof result === "number") {
            host.complete(result);
            stop();
            return;
          }
          // Yield after synchronous native preparation so queued cancellation
          // and transport events are handled before publishing readiness.
          pending = setImmediate(() => {
            pending = undefined;
            if (state !== "preparing") return;
            prepared = result;
            state = "ready";
            const counts = result.payload.counts;
            const url = `http://${endpoint}/`;
            host.write(
              "stderr",
              `@ttsc/graph: ${counts.nodes.toLocaleString()} nodes / ${counts.links.toLocaleString()} edges` +
                ` (from ${counts.rawNodes.toLocaleString()} / ${counts.rawEdges.toLocaleString()})\n`,
            );
            host.write(
              "stderr",
              `@ttsc/graph: serving the 3D viewer at ${url}\n`,
            );
            host.write("stderr", "@ttsc/graph: press Ctrl+C to stop.\n");
            if (opts.open) openBrowser(url, host);
          });
        } catch (error) {
          host.write(
            "stderr",
            `@ttsc/graph: could not prepare the 3D viewer (${String(error)}).\n`,
          );
          host.complete(1);
          stop();
        }
      });
    });
  } catch (error) {
    state = "closed";
    releaseSignals();
    throw error;
  }
}

/** Prepare one validated native snapshot and its bundled viewer assets. */
function prepareView(
  opts: ReturnType<typeof TtscGraphLauncherArguments.view>,
  binary: string,
  host: IGraphHost,
) {
  host.write(
    "stderr",
    `@ttsc/graph: building the graph for ${opts.cwd} (${opts.tsconfig})...\n`,
  );
  // The same artifacts the dump, the loader, and the resident session ask for.
  // Without this the viewer draws a different graph from the one every other
  // entry point answers with, and it already carries the colours for the nodes
  // it would be missing. It may wait for another process's plugin build, which
  // a signal ends at once, so it runs before this run owns any temporary file.
  const artifacts = publishArtifacts(
    {
      cwd: opts.cwd,
      tsconfig: opts.tsconfig,
      runExternalCode: opts.runExternalCode,
    },
    host,
  );
  // The dump goes to a file rather than a pipe, so no output ceiling applies.
  const capture = captureProcessOutput(opts.cwd, host.temporary);
  let dump;
  let dumpStdout: string;
  let dumpStderr: string;
  try {
    // A wait before it may have set the held listeners aside; the dump runs
    // with them back, so a signal meanwhile still releases the capture.
    dump = HeldTerminationSignals.whileChildRuns(() =>
      host.spawnSync(
        binary,
        [
          "dump",
          "--cwd",
          opts.cwd,
          "--tsconfig",
          opts.tsconfig,
          ...(artifacts.file === null ? [] : ["--artifacts", artifacts.file]),
          ...TtscGraphNativeArguments.permission(opts.runExternalCode),
        ],
        {
          stdio: ["ignore", capture.stdoutFd, capture.stderrFd],
          windowsHide: true,
        },
      ),
    );
    dumpStdout = capture.read("stdout");
    dumpStderr = capture.read("stderr");
  } finally {
    capture.dispose();
  }
  if (dump.error) {
    host.write("stderr", `@ttsc/graph: ${dump.error.message}\n`);
    return 1;
  }
  if (dump.status !== 0) {
    host.write("stderr", dumpStderr || "@ttsc/graph: dump failed\n");
    return dump.status ?? 1;
  }

  const snapshot = TtscGraphViewSnapshot.decode(dumpStdout);
  if (!snapshot.ok) {
    host.write("stderr", snapshot.diagnostic);
    return snapshot.code;
  }

  const payload = reduce(snapshot.raw, { maxNodes: opts.maxNodes });
  payload.project = path.basename(path.resolve(opts.cwd));
  const graphJson = JSON.stringify(payload);

  let indexHtml: Buffer;
  let viewerJs: Buffer;
  try {
    indexHtml = fs.readFileSync(path.join(host.viewer, "index.html"));
    viewerJs = fs.readFileSync(path.join(host.viewer, "viewer.js"));
  } catch (err) {
    host.write(
      "stderr",
      `@ttsc/graph: the bundled viewer is missing (${String(err)}). ` +
        "Reinstall @ttsc/graph.\n",
    );
    return 1;
  }

  return { payload, graphJson, indexHtml, viewerJs };
}

/** Best-effort open the URL in the default browser; the URL is printed anyway. */
function openBrowser(url: string, host: IGraphHost): void {
  const [opener, ...args] =
    host.platform === "win32"
      ? ["cmd", "/c", "start", "", url]
      : [host.platform === "darwin" ? "open" : "xdg-open", url];
  try {
    host
      .spawn(opener!, args, {
        stdio: "ignore",
        detached: true,
        ...(host.platform === "win32" ? { windowsHide: true } : {}),
      })
      .on("error", () => undefined)
      .unref();
  } catch {
    /* the URL is printed; opening is a convenience */
  }
}
