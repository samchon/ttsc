import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";

import { launchGraph } from "../../../../packages/graph/src/internal/launchGraph";
import { viewResponse } from "../../../../packages/graph/src/internal/viewResponse";
import { OwnedSynchronousProcess } from "../../../../packages/ttsc/src/internal/OwnedSynchronousProcess";
import { TestProject } from "../../../utils/src/TestProject";
import { serveContract } from "./internal/graphContract";
import {
  SuppliedChild,
  settle,
  suppliedGraphHost,
} from "./internal/suppliedGraphHost";

const PRODUCER = path.resolve("/producer/ttscgraph");
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"] as const;

/**
 * Verifies the viewer serves its page and graph, opens each platform's browser
 * and ends with the status of the signal that stopped it.
 *
 * Its signal listeners step aside while its preparation waits for another
 * process. A listener runs only when the event loop turns, so the viewer once
 * ignored Ctrl+C for as long as another process built a plugin.
 *
 * 1. View on every platform, with a browser that starts, fails later or cannot be
 *    started, and fetch each address. Ask for the port in use, and run without
 *    the bundled page.
 * 2. Stop the running viewers by termination, a closed terminal and Ctrl+Break,
 *    each while it reads a request.
 * 3. Run the shared wait of a plugin build in a starting viewer and count its
 *    listeners around it, then interrupt it before it prepared anything.
 *    Interrupt a viewer whose graph was just built, and one whose port is not
 *    open yet. Let a preparation throw.
 * 4. Ask for every address without a graph.
 *
 * @evidence contracts/testing.md#behavioral-verification The launcher builds the page from a supplied dump and serves it on a real loopback port; the responses, the opener request, the status and Node's own list of signal listeners are read.
 * @evidence contracts/testing.md#independent-expectations Each opener command is its platform's documented one, and every status is 128 plus its signal's number: 2, 15, 1 and Windows' 21.
 * @evidence contracts/testing.md#distinguishing-cases Three platforms and three ways a browser start ends all keep the page served, while a taken port and a missing page end the viewer; the listeners are counted before, during and after the wait and after the end. A stop comes before the port is open, before the preparation, right after it and while a visitor's request is half sent.
 * @evidence contracts/testing.md#execution-ownership In process, with supplied programs and no signal sent; the listeners the viewer installed are called directly. Every server is joined before the temporary directory is removed.
 */
export async function test_ttscgraph_view_serves_until_it_is_interrupted(): Promise<void> {
  const temporary = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-graph-viewer-"),
  );
  const cwd = path.join(temporary, "project");
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(temporary, "index.html"), "<main>graph</main>");
  fs.writeFileSync(path.join(temporary, "viewer.js"), "draw();");
  const dump = JSON.stringify(serveContract().steps[0]!.dump);
  const before = new Set(SIGNALS.flatMap((name) => process.listeners(name)));
  /** The listeners viewers hold, by signal, in the order they were installed. */
  const held = (name: (typeof SIGNALS)[number]) =>
    process
      .listeners(name)
      .filter((listener) => !before.has(listener)) as (() => void)[];
  const count = () => SIGNALS.map((name) => held(name).length);
  const view = (
    platform: NodeJS.Platform,
    child: SuppliedChild | undefined,
    options: { argv?: string[]; viewer?: string; building?: () => void } = {},
  ) => {
    const supplied = suppliedGraphHost({
      temporary,
      viewer: options.viewer,
      platform,
      env: { TTSC_GRAPH_BINARY: PRODUCER },
      run: () => {
        options.building?.();
        return { stdout: dump };
      },
      spawn: () => {
        if (child === undefined) throw new Error("spawn EACCES");
        return child;
      },
    });
    launchGraph(["view", "--cwd", cwd, ...(options.argv ?? [])], supplied.host);
    return supplied;
  };
  const ready = async (supplied: ReturnType<typeof view>): Promise<string> => {
    while (
      supplied.statuses.length === 0 &&
      !supplied.written.stderr.includes("press Ctrl+C")
    )
      await settle(1);
    const url = /serving the 3D viewer at (\S+)/u.exec(supplied.written.stderr);
    assert.ok(url, supplied.written.stderr);
    return url[1]!;
  };
  try {
    // 1. The page, on every platform and whatever the browser does.
    for (const [platform, opener, child, signal, ended] of [
      [
        "win32",
        ["cmd", "/c", "start", ""],
        new SuppliedChild(),
        "SIGBREAK",
        149,
      ],
      ["darwin", ["open"], new SuppliedChild(), "SIGTERM", 143],
      ["linux", ["xdg-open"], undefined, "SIGHUP", 129],
    ] as const) {
      const supplied = view(platform, child);
      const url = await ready(supplied);
      child?.emit("error", new Error("spawn ENOENT"));
      assert.deepEqual(supplied.started, [
        {
          binary: opener[0],
          args: [...opener.slice(1), url],
          options: {
            stdio: "ignore",
            detached: true,
            ...(platform === "win32" ? { windowsHide: true } : {}),
          },
        },
      ]);
      assert.equal(child?.unreferenced ?? true, true);
      const get = async (address: string) => {
        const response = await fetch(new URL(address, url));
        return [
          response.status,
          response.headers.get("content-type"),
          await response.text(),
        ] as const;
      };
      assert.deepEqual(await get("/"), [
        200,
        "text/html; charset=utf-8",
        "<main>graph</main>",
      ]);
      assert.deepEqual(await get("/viewer.js?v=1"), [
        200,
        "application/javascript; charset=utf-8",
        "draw();",
      ]);
      const [status, type, body] = await get("/graph.json");
      const payload = JSON.parse(body);
      assert.deepEqual(
        [status, type, payload.project],
        [200, "application/json", "project"],
      );
      assert.ok(payload.counts.nodes > 0);

      // No browser on request, a taken port and a missing page.
      const quiet = view(platform, undefined, { argv: ["--no-open"] });
      await ready(quiet);
      assert.deepEqual(quiet.started, []);
      held("SIGINT").at(-1)!();
      while (count().some((length) => length > 1)) await settle(1);
      assert.deepEqual(quiet.statuses, [130]);
      const taken = view(platform, undefined, {
        argv: ["--no-open", "--port", new URL(url).port],
      });
      while (taken.statuses.length === 0) await settle(1);
      assert.deepEqual([taken.statuses, taken.started], [[1], []]);
      assert.match(taken.written.stderr, /could not serve .*EADDRINUSE/u);
      const pageless = view(platform, undefined, {
        argv: ["--no-open"],
        viewer: cwd,
      });
      while (pageless.statuses.length === 0) await settle(1);
      assert.deepEqual(pageless.statuses, [1]);
      assert.match(pageless.written.stderr, /bundled viewer is missing/u);

      // 2. A stopped viewer ends a request it is still reading, and releases its
      // port and its listeners.
      while (count().some((length) => length > 1)) await settle(1);
      const visitor = net.connect(Number(new URL(url).port), "127.0.0.1");
      visitor.on("error", () => undefined);
      try {
        const left = new Promise((resolve) => visitor.once("close", resolve));
        // The answer to the first request proves the second one arrived.
        const answered = new Promise((resolve) =>
          visitor.once("data", resolve),
        );
        visitor.write(
          "GET / HTTP/1.1\r\nHost: local\r\n\r\nGET / HTTP/1.1\r\n",
        );
        await answered;
        held(signal)[0]!();
        await left;
      } finally {
        visitor.destroy();
      }
      while (count().some((length) => length > 0)) await settle(1);
      assert.deepEqual(supplied.statuses, [ended]);
      await assert.rejects(fetch(url));
    }

    // 3. Aside while a wait blocks, back once the event loop turned.
    const waiting = view("linux", undefined, { argv: ["--no-open"] });
    const installed = count();
    const [interrupt] = held("SIGINT");
    OwnedSynchronousProcess.sleep(1);
    const aside = count();
    const turned = await new Promise<number[]>((resolve) =>
      setImmediate(() => {
        // In the same turn, before the preparation the viewer queued.
        resolve(count());
        interrupt!();
      }),
    );
    assert.deepEqual(
      [installed, aside, turned],
      [1, 0, 1].map((length) => SIGNALS.map(() => length)),
    );
    while (count().some((length) => length > 0)) await settle(1);
    assert.deepEqual([waiting.statuses, waiting.ran], [[130], []]);

    // A signal that arrives while the graph is built is handled in the turn
    // after it, before the viewer would announce itself.
    const late = view("linux", new SuppliedChild(), {
      building: () => {
        setImmediate(stop!);
      },
    });
    const [stop] = held("SIGINT");
    while (count().some((length) => length > 0)) await settle(1);
    await settle();
    assert.deepEqual(
      [late.statuses, late.ran.length, late.started],
      [[130], 1, []],
    );
    assert.doesNotMatch(late.written.stderr, /serving/u);

    // The port opens in a later turn than the launch.
    const early = view("linux", undefined, { argv: ["--no-open"] });
    held("SIGINT")[0]!();
    while (count().some((length) => length > 0)) await settle(1);
    assert.deepEqual([early.statuses, early.ran], [[130], []]);

    const failing = view("linux", undefined, {
      argv: ["--no-open"],
      building: () => {
        throw new Error("no memory left");
      },
    });
    while (count().some((length) => length > 0)) await settle(1);
    assert.deepEqual(failing.statuses, [1]);
    assert.match(
      failing.written.stderr,
      /could not prepare the 3D viewer \(Error: no memory left\)/u,
    );

    // 4. Whoever asks a viewer that has no graph is told to come back.
    for (const address of ["/", "/graph.json", "/viewer.js", undefined])
      assert.deepEqual(viewResponse(undefined, address), {
        status: 503,
        headers: {
          "content-type": "text/plain; charset=utf-8",
          connection: "close",
        },
        body: "The graph viewer is not ready.\n",
      });
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}
