import assert from "node:assert/strict";

import type { TtscGraphLinePeer } from "../../../../packages/graph/src/model/TtscGraphLinePeer";
import { TtscGraphNativeArguments } from "../../../../packages/graph/src/model/TtscGraphNativeArguments";
import { TtscLintDaemonState } from "../../../../packages/graph/src/model/TtscLintDaemonState";

/** Declared port recordings only; input lines/events are supplied by each case. */
const fixture = (retirement?: Promise<void>) => {
  const ports: {
    events: TtscGraphLinePeer.Events;
    writes: { verb: string; invalidate: boolean }[];
    closed: number;
  }[] = [];
  const daemon = new TtscLintDaemonState((events) => {
    const port = {
      events,
      writes: [] as { verb: string; invalidate: boolean }[],
      closed: 0,
    };
    ports.push(port);
    return {
      stderr: "",
      write: (line, done) => {
        port.writes.push(JSON.parse(line));
        done();
      },
      close: (terminate) => {
        // A detached reader alone would leave the process running.
        if (terminate) port.closed++;
        return retirement;
      },
    };
  });
  return { daemon, ports };
};

const admitted = async (
  ports: ReturnType<typeof fixture>["ports"],
  count: number,
  index = 0,
) => {
  for (let turn = 0; turn < 20; turn++) {
    const port = ports[index];
    if (port !== undefined && port.writes.length >= count) return port;
    await Promise.resolve();
  }
  assert.fail("daemon queue did not admit request");
};

/**
 * Verifies the lint daemon state returns supported replies, answers null when
 * it cannot, and serializes concurrent asks.
 *
 * A null answer means the caller must run the direct command; it must never be
 * mistaken for an empty project. Replies carry no request id, so a second
 * caller must wait until the first reply has been consumed.
 *
 * 1. Ask two supported verbs and check each reply's content, the invalidate flag
 *    written for each, and the whole lint argv with and without a context.
 * 2. Decline a verb, or end or fail the transport without a reply; require pending
 *    and later asks to wait for its end, joined or refused, then return null
 *    with no new port. Ask two verbs at once and require the second request
 *    line to be written only after the first reply arrives. Reply with no
 *    object, fail the start and the write, and send a line nobody waits for:
 *    each asks for the direct command and none throws.
 * 3. Release the Program between two verbs, granted, refused and answered with
 *    something else, and before the first and after the last.
 * 4. End a sidecar that had answered, idle and with an open question. The next
 *    question starts another once it is gone, until one ends without an answer
 *    (samchon/ttsc#2605).
 *
 * @evidence contracts/testing.md#behavioral-verification TtscLintDaemonState.ask returns parsed supported code-0 replies and literal invalidate flags, while a code-1 reply retires once and yields null. An unsupported-sidecar exit(2, null) keeps pending and queued fallback asks unsettled until release settles either way, then yields null without another port. Concurrent supported asks write one at a time. The lint argv is lsp-serve with the given directory, config, plugins and, when there is one, context.
 * @evidence contracts/testing.md#independent-expectations Verbs, servedBy marker, flags, reply/exit codes, null results, opener/close count one and unchanged write count one are authored literals. Deferred release and its refusal are declared transport inputs; replies are authored JSON lines, not daemon output. Null is the owning fallback signal, not proof of actual direct-command execution.
 * @evidence contracts/testing.md#distinguishing-cases Served, declined, malformed, no-numeric-code and concurrent replies remain covered. Exit without a reply contrasts a delayed joined release with a refused one; neither publishes fallback nor writes a queued ask before it settles. A separate retirement decision case qualifies zero/nonzero, signal, forced, unknown and transport-error coordinates. A failed start, a failed write, a JSON null and a line no request waits for are rows of their own.
 * @evidence contracts/testing.md#execution-ownership Runs TtscLintDaemonState and TtscGraphNativeArguments.lint in the test process against recorded line ports that the test feeds JSON lines and exit events through the declared events; no lint sidecar process, direct-command fallback or real transport is involved.
 */
export async function test_ttscgraph_lint_daemon_answers_or_says_it_cannot(): Promise<void> {
  const errors: unknown[] = [];
  for (const run of [
    verifyServes,
    verifyRejectedVerb,
    verifyMissingServe,
    verifyConcurrent,
    verifyMalformedReplies,
    verifyLostTransport,
    verifyRelease,
    verifyReplaced,
  ]) {
    try {
      await run();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length !== 0)
    throw new AggregateError(errors, "lint daemon state scenarios failed");
}

async function verifyServes(): Promise<void> {
  const { daemon, ports } = fixture();
  try {
    const first = daemon.ask("project-inputs", true);
    const port = await admitted(ports, 1);
    port.events.line(
      JSON.stringify({
        code: 0,
        result: { servedBy: "daemon", verb: "project-inputs" },
      }),
    );
    const inputs = await first;
    assert.notEqual(inputs, null);
    assert.equal(JSON.parse(inputs!.result).servedBy, "daemon");
    const second = daemon.ask("graph-nodes", false);
    await admitted(ports, 2);
    port.events.line(
      JSON.stringify({
        code: 0,
        result: { servedBy: "daemon", verb: "graph-nodes" },
      }),
    );
    assert.equal(JSON.parse((await second)!.result).verb, "graph-nodes");
    assert.equal(ports.length, 1);
    const context = '{"physicalProjectRoot":"/fixture"}';
    const target = [
      "lsp-serve",
      "--cwd=/fixture",
      "--tsconfig=tsconfig.json",
      "--plugins-json=[]",
    ];
    for (const [supplied, expected] of [
      [undefined, target],
      [context, [...target, `--project-context-json=${context}`]],
    ] as const)
      assert.deepEqual(
        TtscGraphNativeArguments.lint(
          "/fixture",
          "tsconfig.json",
          "[]",
          supplied,
        ),
        expected,
      );
    assert.deepEqual(
      port.writes.map((request) => [request.verb, request.invalidate]),
      [
        ["project-inputs", true],
        ["graph-nodes", false],
      ],
    );
  } finally {
    await daemon.close();
  }
}

async function verifyRejectedVerb(): Promise<void> {
  const { daemon, ports } = fixture();
  try {
    const initial = daemon.ask("project-inputs", true);
    const port = await admitted(ports, 1);
    port.events.line('{"code":0,"result":{"verb":"project-inputs"}}');
    assert.notEqual(await initial, null);
    const rejected = daemon.ask("graph-nodes", false);
    await admitted(ports, 2);
    port.events.line('{"code":1,"result":null}');
    assert.equal(await rejected, null);
    assert.equal(await daemon.ask("project-inputs", true), null);
    assert.equal(ports.length, 1);
    assert.equal(port.closed, 1);
  } finally {
    await daemon.close();
  }
}

async function verifyMissingServe(): Promise<void> {
  const failures: Error[] = [];
  for (const outcome of ["joined", "transport", "unjoined"] as const) {
    let release!: () => void;
    let refuse!: (error: Error) => void;
    const retirement = new Promise<void>((resolve, reject) => {
      release = resolve;
      refuse = reject;
    });
    const { daemon, ports } = fixture(retirement);
    try {
      const first = daemon.ask("project-inputs", true);
      const port = await admitted(ports, 1);
      const later = daemon.ask("graph-nodes", false);
      let settlements = 0;
      const settled = () => {
        settlements++;
      };
      for (const ask of [first, later]) void ask.then(settled, settled);
      if (outcome === "transport")
        port.events.error(new Error("authored read failure"));
      else port.events.exit(2, null);
      // A shutdown meanwhile waits for the same end.
      if (outcome === "unjoined") void daemon.close().then(settled, settled);
      for (let turn = 0; turn < 20; turn++) await Promise.resolve();
      assert.equal(settlements, 0, "settled before the sidecar was gone");
      assert.equal(port.writes.length, 1, "queued ask reached failed daemon");
      assert.equal(port.closed, 1);
      // However it ended, the direct command can answer once it is gone.
      if (outcome === "unjoined")
        refuse(new Error("authored lint release could not be joined"));
      else release();
      assert.equal(await first, null);
      assert.equal(await later, null);
      assert.equal(await daemon.ask("project-inputs", true), null);
      await daemon.close();
      assert.equal(ports.length, 1);
      assert.equal(port.closed, 1);
      assert.equal(port.writes.length, 1);
    } catch (error) {
      failures.push(
        new Error(`${outcome}: ${String(error)}`, { cause: error }),
      );
    } finally {
      release();
      await daemon.close().catch(() => undefined);
    }
  }
  if (failures.length > 0)
    throw new AggregateError(failures, "missing serve release matrix failed");
}

async function verifyConcurrent(): Promise<void> {
  const { daemon, ports } = fixture();
  try {
    const first = daemon.ask("project-inputs", true);
    const second = daemon.ask("graph-nodes", false);
    const port = await admitted(ports, 1);
    for (let turn = 0; turn < 5; turn++) await Promise.resolve();
    assert.equal(
      port.writes.length,
      1,
      "second request was written before first reply",
    );
    port.events.line('{"code":0,"result":{"verb":"project-inputs"}}');
    assert.equal(JSON.parse((await first)!.result).verb, "project-inputs");
    await admitted(ports, 2);
    port.events.line(
      '{"code":0,"result":{"verb":"graph-nodes"},"pendingSources":["/p/*.ts"]}',
    );
    // Absent and stated sources stay apart, and the result excludes them.
    assert.deepEqual(Object.keys((await first)!), ["result"]);
    assert.deepEqual(await second, {
      result: '{"verb":"graph-nodes"}',
      pendingSources: ["/p/*.ts"],
    });
    const complete = daemon.ask("graph-nodes", false);
    await admitted(ports, 3);
    port.events.line('{"code":0,"result":[],"pendingSources":null}');
    assert.deepEqual(await complete, { result: "[]", pendingSources: null });
    assert.deepEqual(
      port.writes.map((request) => request.verb),
      ["project-inputs", "graph-nodes", "graph-nodes"],
    );
    assert.equal(ports.length, 1);
  } finally {
    await daemon.close();
  }
}

/** One that worked and ended is replaced; one that ends at once is the last. */
async function verifyReplaced(): Promise<void> {
  for (const open of [false, true]) {
    let gone!: () => void;
    let refuse!: (error: Error) => void;
    const { daemon, ports } = fixture(
      new Promise<void>((resolve, reject) => {
        gone = resolve;
        refuse = reject;
      }),
    );
    try {
      const first = daemon.ask("project-inputs", true);
      const port = await admitted(ports, 1);
      port.events.line('{"code":0,"result":1}');
      let left: ReturnType<typeof daemon.ask> | undefined;
      if (open) {
        left = daemon.ask("graph-nodes", false);
        await admitted(ports, 2);
      }
      // Idle, it ends in the moment of its answer.
      port.events.exit(null, "SIGKILL");
      assert.deepEqual(await first, { result: "1" });
      const next = daemon.ask("project-inputs", true);
      for (let turn = 0; turn < 20; turn++) await Promise.resolve();
      assert.equal(ports.length, 1, "a sidecar ran beside its predecessor");
      if (open) refuse(new Error("authored end by a signal"));
      else gone();
      if (left !== undefined) assert.equal(await left, null);
      const second = await admitted(ports, 1, 1);
      port.events.line('{"code":0,"result":"from the dead"}');
      port.events.exit(null, "SIGKILL");
      second.events.line('{"code":0,"result":2}');
      assert.deepEqual(await next, { result: "2" });

      second.events.exit(1, null);
      const last = daemon.ask("project-inputs", true);
      (await admitted(ports, 1, 2)).events.exit(1, null);
      assert.equal(await last, null);
      assert.equal(await daemon.ask("graph-nodes", false), null);
      assert.deepEqual(
        ports.map(({ closed }) => closed),
        [1, 1, 1],
      );
    } finally {
      gone();
      // Nobody waits for how a sidecar ended that nobody closed.
      await daemon.close();
    }
  }
}

/**
 * A release starts no sidecar, waits its turn, and ends the sidecar only when
 * its reply is no answer.
 */
async function verifyRelease(): Promise<void> {
  for (const [name, reply, retired] of [
    ["released", '{"code":0,"result":null}', false],
    ["refused", '{"code":2,"result":null}', false],
    ["malformed", "not JSON", true],
  ] as const) {
    const { daemon, ports } = fixture();
    try {
      await daemon.release();
      assert.equal(ports.length, 0, name);
      const nodes = daemon.ask("graph-nodes", false);
      const released = daemon.release();
      const next = daemon.ask("project-inputs", true);
      const port = await admitted(ports, 1);
      for (let turn = 0; turn < 5; turn++) await Promise.resolve();
      assert.equal(port.writes.length, 1, name);
      port.events.line('{"code":0,"result":[]}');
      assert.deepEqual(await nodes, { result: "[]" }, name);
      await admitted(ports, 2);
      port.events.line(reply);
      await released;
      if (!retired) {
        await admitted(ports, 3);
        port.events.line('{"code":0,"result":{}}');
      }
      assert.deepEqual(await next, retired ? null : { result: "{}" }, name);
      assert.deepEqual(
        port.writes,
        [
          { invalidate: false, verb: "graph-nodes" },
          { invalidate: true, verb: "" },
          { invalidate: true, verb: "project-inputs" },
        ].slice(0, retired ? 2 : 3),
        name,
      );
      assert.equal(port.closed, retired ? 1 : 0, name);
      await daemon.close();
      await daemon.release();
      assert.equal(ports.length, 1, name);
    } finally {
      await daemon.close();
    }
  }
}

/** A sidecar that cannot start or be written to is never asked again. */
async function verifyLostTransport(): Promise<void> {
  let opened = 0;
  const absent = new TtscLintDaemonState(() => {
    opened++;
    throw new Error("authored start failure");
  });
  assert.equal(await absent.ask("project-inputs", true), null);
  assert.equal(await absent.ask("graph-nodes", false), null);
  assert.equal(opened, 1);
  await absent.close();

  for (const outcome of [new Error("authored write failure"), null]) {
    let written = 0;
    let closed = 0;
    let events!: TtscGraphLinePeer.Events;
    const daemon = new TtscLintDaemonState((supplied) => {
      events = supplied;
      return {
        stderr: "",
        write: (_line, done) => {
          written++;
          done(outcome);
          // Only the first line answers; the one after it belongs to no one.
          if (outcome === null) events.line('{"code":0}');
          events.line('{"code":0,"result":"late"}');
        },
        close: () => {
          closed++;
        },
      };
    });
    const answer = await daemon.ask("project-inputs", true);
    if (outcome === null) assert.deepEqual(answer, { result: "null" });
    else {
      assert.equal(answer, null);
      assert.equal(await daemon.ask("graph-nodes", false), null);
      assert.equal(closed, 1);
      assert.equal(written, 1);
    }
    await daemon.close();
    await daemon.close();
    assert.equal(closed, 1);
  }
}

/** Invalid JSON and absent reply codes retire ownership rather than succeed. */
async function verifyMalformedReplies(): Promise<void> {
  const errors: unknown[] = [];
  for (const line of ["not JSON", "null", "7", '{"result":{}}']) {
    const { daemon, ports } = fixture();
    try {
      const pending = daemon.ask("project-inputs", true);
      const port = await admitted(ports, 1);
      port.events.line(line);
      assert.equal(await pending, null);
      assert.equal(await daemon.ask("graph-nodes", false), null);
      assert.equal(port.closed, 1);
      assert.equal(ports.length, 1);
    } catch (error) {
      errors.push(error);
    } finally {
      await daemon.close();
    }
  }
  if (errors.length)
    throw new AggregateError(errors, "malformed daemon replies");
}
