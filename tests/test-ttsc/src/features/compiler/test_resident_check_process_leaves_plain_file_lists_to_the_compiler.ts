import assert from "node:assert/strict";
import fs from "node:fs";
import { MessageChannel } from "node:worker_threads";

import { ResidentCheckProcess } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcess";
import { ResidentCheckProcessHost } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcessHost";
import type { ResidentCheckProcessOptions } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcessOptions";
import type { ResidentCheckRequest } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckRequest";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";
import { AuthoredHostProcess } from "../../internal/AuthoredHostProcess";
import { authorWatchHosts } from "../../internal/authorWatchHosts";

/**
 * Verifies that only a plugin needs the worker to compare file lists (#3531).
 *
 * The plain compiler already compares lists. Keeping the originals in its
 * worker duplicates every path for the lifetime of the watch.
 *
 * 1. Take the compiler and plugin launches from one emitting watch cycle.
 * 2. Repeat a list after a marker and require a fresh compiler array.
 * 3. Withdraw, replace and release lists, then restart with a list held.
 * 4. Repeat the plugin list after a marker and require the same array.
 *
 * @evidence contracts/testing.md#behavioral-verification The watch supplies real startup options. The client and worker dispatcher exchange cloned replies and the host records the client's acknowledgement.
 * @evidence contracts/testing.md#independent-expectations A full transfer yields a new array. A marker returns the previous array. This exposes use of a comparison copy without measuring garbage collection.
 * @evidence contracts/testing.md#distinguishing-cases An equal full list distinguishes the two hosts. Only an actual marker reuses the plain list. Neither withdrawal, release nor restart lets a marker recover an expired list.
 * @evidence contracts/testing.md#execution-ownership This unit owns a temporary project, in-process channels and authored streams. It closes each client and the watch without starting a process or thread.
 */
export async function test_resident_check_process_leaves_plain_file_lists_to_the_compiler(): Promise<void> {
  const { at, lint, open, reported, root, sources } = authorWatchHosts();
  const compiler = new AuthoredCompiler(root);
  fs.writeFileSync(
    at("node_modules", "typescript", "package.json"),
    JSON.stringify({
      name: "typescript",
      version: AuthoredCompiler.VERSION,
      gitHead: "0123456789abcdef",
    }),
  );
  const host = at(
    process.platform === "win32" ? "ttsc-compile.exe" : "ttsc-compile",
  );
  fs.writeFileSync(host, "");
  const watch = open([lint]);
  try {
    watch.answer("lint", reported);
    await watch.cycle(
      {},
      {
        binary: compiler.binary,
        emit: true,
        env: { TTSC_BINARY: at("ttsc") },
      },
    );
  } finally {
    await watch.session.close();
  }
  const [plugin, plain] = watch.starts;
  assert.ok(plugin?.binary === lint.binary && plain?.binary === host);

  const [a, b] = sources;
  const full = { programFiles: [a.replaceAll("\\", "/")] };
  const marker = { programFilesUnchanged: true };
  const resident = start(plain);
  try {
    const first = await resident.ask(full, false);
    assert.deepEqual(first.programFiles, [a]);
    assert.equal(
      (await resident.ask(marker, true)).programFiles,
      first.programFiles,
    );
    const repeated = await resident.ask(full, true);
    assert.deepEqual(repeated.programFiles, [a]);
    assert.notEqual(
      repeated.programFiles,
      first.programFiles,
      "the worker compared the plain compiler's full list after a marker",
    );
    assert.ok(Object.isFrozen(repeated.programFiles));
    assert.equal(
      (await resident.ask(marker, true)).programFiles,
      repeated.programFiles,
    );
    const withdrawn = await resident.ask({ programFiles: [] }, true);
    assert.equal(withdrawn.programFilesWithdrawn, true);
    assert.equal((await resident.ask(marker, false)).programFiles, undefined);
    const next = await resident.ask({ programFiles: [b] }, false);
    assert.deepEqual(next.programFiles, [b]);
    assert.equal(
      (await resident.ask(marker, true)).programFiles,
      next.programFiles,
    );
    const released = await resident.ask(full, true, { release: true });
    assert.equal(released.programFiles, undefined);
    assert.equal((await resident.ask(marker, false)).programFiles, undefined);
    assert.deepEqual((await resident.ask(full, false)).programFiles, [a]);
  } finally {
    await resident.close();
  }
  const restarted = start(plain);
  try {
    assert.equal((await restarted.ask(marker, false)).programFiles, undefined);
    assert.deepEqual((await restarted.ask(full, false)).programFiles, [a]);
  } finally {
    await restarted.close();
  }

  const check = start(plugin);
  try {
    const first = await check.ask(full, false);
    assert.deepEqual(first.programFiles, [a]);
    assert.ok(Object.isFrozen(first.programFiles));
    assert.equal(
      (await check.ask(marker, true)).programFiles,
      first.programFiles,
    );
    const repeated = await check.ask(full, true);
    assert.equal(repeated.programFiles, first.programFiles);
  } finally {
    await check.close();
  }
}

/** Connect a real client and worker dispatcher to a scripted native host. */
function start(options: ResidentCheckProcessOptions) {
  const { port1, port2 } = new MessageChannel();
  let answer: object;
  let held: unknown;
  const starter = AuthoredHostProcess.starter({
    line(line, host) {
      held = (JSON.parse(line) as ResidentCheckRequest).programFilesHeld;
      const reply = {
        status: 0,
        stdout: "",
        stderr: "",
        telemetry: {
          pid: host.pid,
          programLoads: 1,
          programUpdates: 0,
          reused: true,
        },
        ...answer,
      };
      host.stdout.write(`${JSON.stringify(reply)}\n`);
    },
  });
  ResidentCheckProcessHost.serve(port2, starter.start);
  port1.once("close", () => port1.emit("exit", 0));
  const client = new ResidentCheckProcess(
    options,
    port1 as unknown as ReturnType<typeof ResidentCheckProcess.open>,
  );
  return {
    close: () => client.close(),
    async ask(
      fields: object,
      claims: boolean,
      request: ResidentCheckRequest = {},
    ) {
      answer = fields;
      const result = await client.request(request);
      assert.equal(held, claims ? true : undefined);
      return result;
    },
  };
}
