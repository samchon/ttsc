import assert from "node:assert/strict";

import { authorWatchHosts } from "../../internal/authorWatchHosts";

/**
 * Verifies a watch session starts each resident check host once, tells it every
 * change once and in order, and replaces it only after it ended.
 *
 * A resident host holds a loaded Program. A change lost behind another plugin's
 * failure leaves stale diagnostics, and a second process beside a host that may
 * still run corrupts outputs.
 *
 * 1. Check with two hosts: each starts once, the second is not asked after the
 *    first failed, and then hears both cycles' changes.
 * 2. Ask about membership: the host that reported the Program answers, and a
 *    failed question means unknown.
 * 3. Break the first host's transport: its exit is awaited, the one-shot check
 *    answers, and the next cycle starts one new host. A failure without the
 *    host's TypeScript report runs the compiler once. The host of a transform
 *    falls back alike and leaves the check host alone.
 * 4. Refuse the exit: nothing follows it, in this cycle or the next.
 * 5. Ask whether the last cycle read a file as it is: each host that answers is
 *    asked, but not one that has yet to hear of a change of that file. Only a
 *    cycle whose readers all compared it is proved (samchon/ttsc#2884). A
 *    process that ran once, a host that cannot compare, ended or failed, a
 *    cycle that threw and a plugin's setup prove nothing, and a running cycle
 *    ends first.
 * 6. Ask where unresolved imports are looked for: the latest host of the last
 *    cycle is asked, an earlier one of that cycle only when it cannot tell, and
 *    a cycle that no such host answered leaves none (samchon/ttsc#2895).
 *
 * @evidence contracts/testing.md#behavioral-verification The production session runs whole cycles; hosts, native commands and the plugin load are supplied and record what they were asked.
 * @evidence contracts/testing.md#independent-expectations Each change's delivery, each start and each one-shot command follow from the authored answers.
 * @evidence contracts/testing.md#distinguishing-cases Success, a reported and an unreported failure, a broken transport and an unknown exit; a host that answers about membership and one that never declared to.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a test-owned project; no host, compiler or plugin build starts.
 */
export async function test_watch_session_keeps_its_hosts_through_every_answer(): Promise<void> {
  const { audit, compiler, lint, log, open, reported, root, sources } =
    authorWatchHosts();
  const [a, b, c] = sources;
  const watch = open([lint, audit]);
  try {
    // 1. Hosts start once and hear every change.
    watch.answer("lint", { ...reported, programFiles: [a, b, c] });
    const first = await watch.cycle({});
    assert.deepEqual(first.programFiles, [a, b, c]);
    assert.deepEqual(log, [
      "load",
      "lint starts check-serve",
      "lint {}",
      "audit starts check-serve",
      "audit {}",
    ]);
    assert.deepEqual(
      watch.starts.map(({ cwd, env }) => [cwd, env.TTSC_TSGO_BINARY]),
      [
        [root, compiler],
        [root, compiler],
      ],
    );
    assert.equal(watch.starts[0]!.env.TTSC_BATCH, undefined);
    watch.answer("lint", { ...reported, status: 1, stderr: "lint error\n" });
    const failed = await watch.cycle({ changed: [a] });
    assert.equal(failed.status, 1);
    assert.equal(failed.stderr, "lint error\n");
    assert.deepEqual(log, ['lint {"changed":["a.ts"]}']);
    // A host that never declared to answer about membership is not asked.
    watch.answer("audit", { programFiles: [a] });
    await watch.cycle({ changed: [b], external: [c], invalidate: true });
    assert.deepEqual(log, [
      'lint {"changed":["b.ts"],"external":["c.ts"],"invalidate":true}',
      'audit {"changed":["a.ts","b.ts"],"external":["c.ts"],"invalidate":true}',
    ]);

    // 2. Membership is the reporting host's to tell.
    watch.answer("lint", { membership: "same" }, {}, new Error("pipe closed"));
    log.length = 0;
    assert.equal(await watch.session.membership([c]), "same");
    assert.equal(await watch.session.membership([c]), "unknown");
    assert.equal(await watch.session.membership([c]), "unknown");
    assert.deepEqual(log, Array(3).fill('lint {"candidates":["c.ts"]}'));

    // 3. One broken transport costs one one-shot check and one new host.
    watch.answer("lint", new Error("pipe closed"));
    const fallen = await watch.cycle({ changed: [a] });
    assert.equal(fallen.status, 0);
    assert.match(fallen.stdout, /lint one-shot/);
    assert.deepEqual(log, [
      'lint {"changed":["a.ts"]}',
      "lint exits",
      "lint runs check",
      'audit {"changed":["a.ts"]}',
    ]);
    assert.equal(await watch.session.membership([c]), "unknown");
    watch.answer("lint", { status: 2, stderr: "panic\n" });
    const panicked = await watch.cycle({ changed: [b] });
    assert.equal(panicked.status, 2);
    assert.match(panicked.stderr, /panic/);
    assert.deepEqual(log, [
      "lint starts check-serve",
      'lint {"changed":["b.ts"]}',
      "tsc runs check",
    ]);
    // It named no Program, so it holds none to answer from.
    log.length = 0;
    assert.equal(await watch.session.membership([c]), "unknown");
    assert.equal(log.length, 0, log.join("\n"));
    await watch.cycle({ reload: true });
    assert.deepEqual(log.splice(0, 2).sort(), ["audit exits", "lint exits"]);
    assert.deepEqual(log, [
      "load",
      "lint starts check-serve",
      "lint {}",
      "audit starts check-serve",
      "audit {}",
    ]);

    // 4. Nothing may run beside a host whose exit is unknown.
    watch.answer("lint", new Error("pipe closed"));
    watch.refuseExit(new Error("still running"));
    await assert.rejects(watch.cycle({ changed: [a] }), /still running/);
    assert.deepEqual(log, ['lint {"changed":["a.ts"]}', "lint exits"]);
    await assert.rejects(watch.cycle({ changed: [a] }), /still running/);
    assert.equal(log.length, 0, log.join("\n"));
  } finally {
    await watch.session.close().catch(() => {});
  }
  await replacesTheHostOfATransform();
  await asksWhoeverHoldsAText();
  await asksWhoAnsweredLast();
}

/** Break the transport of a transform's host beside a check host. */
async function replacesTheHostOfATransform(): Promise<void> {
  const { compile, lint, log, open, reported, sources } = authorWatchHosts();
  const [a, b] = sources;
  const watch = open([lint, compile]);
  try {
    watch.answer("lint", reported, reported, reported);
    watch.answer("compile", reported, new Error("pipe closed"), reported);
    await watch.cycle({});
    const fallen = await watch.cycle({ changed: [a] });
    assert.equal(fallen.status, 0);
    assert.match(fallen.stdout, /compile one-shot/);
    assert.deepEqual(log, [
      'lint {"changed":["a.ts"]}',
      'compile {"changed":["a.ts"]}',
      "compile exits",
      "compile runs check",
    ]);
    await watch.cycle({ changed: [b] });
    assert.deepEqual(log, [
      'lint {"changed":["b.ts"]}',
      "compile starts check-serve",
      'compile {"changed":["b.ts"]}',
    ]);
  } finally {
    await watch.session.close();
  }
}

/** Ask where the imports the last cycle left unresolved are looked for. */
async function asksWhoAnsweredLast(): Promise<void> {
  const { compile, lint, log, open, reported } = authorWatchHosts();
  const answers = { ...reported, answersLookups: true as const };
  const watch = open([lint, compile]);
  const lookups = { files: [], lines: ["a step"] };
  const ask = async (): Promise<[unknown, string[]]> => {
    log.length = 0;
    return [await watch.session.unresolvedLookups(), [...log]];
  };
  const emit = { emit: true };
  try {
    assert.deepEqual(await ask(), [undefined, []], "no host started");
    watch.answer("lint", answers);
    watch.answer("compile", answers);
    await watch.cycle({}, emit);
    watch.answer("compile", { lookups });
    assert.deepEqual(await ask(), [lookups, ['compile {"lookups":true}']]);
    for (const reply of [{}, new Error("pipe closed")]) {
      watch.answer("compile", reply);
      watch.answer("lint", { lookups });
      assert.deepEqual(await ask(), [
        lookups,
        ['compile {"lookups":true}', 'lint {"lookups":true}'],
      ]);
    }

    watch.answer("lint", { ...answers, status: 1 });
    await watch.cycle({}, emit);
    watch.answer("lint", { lookups });
    assert.deepEqual(await ask(), [lookups, ['lint {"lookups":true}']]);
    watch.answer("lint", new Error("pipe closed"));
    assert.deepEqual(await ask(), [undefined, ['lint {"lookups":true}']]);

    watch.answer("lint", { ...reported, status: 1 });
    await watch.cycle({}, emit);
    assert.deepEqual(await ask(), [undefined, []], "a host that cannot tell");
  } finally {
    await watch.session.close().catch(() => {});
  }
  assert.deepEqual(await ask(), [undefined, []], "no host is left");
}

/**
 * Ask whether the last cycle read a file as it is: every host that answers is
 * asked, unless a change of that file still waits for it (samchon/ttsc#2881).
 */
async function asksWhoeverHoldsAText(): Promise<void> {
  const { at, compile, lint, log, open, plugin, reported, sources } =
    authorWatchHosts();
  const [a, b, c] = sources;
  const answers = { answersCandidates: true as const };
  const watch = open([lint, compile]);
  const ask = async (
    file: string,
    { session } = watch,
  ): Promise<[string, string[]]> => {
    log.length = 0;
    return [await session.judgeRewrite(file), [...log]];
  };
  const emit = { emit: true as const };
  const [byLint, byCompile] = ["lint", "compile"].map(
    (name) => `${name} {"candidates":["c.ts"]}`,
  ) as [string, string];
  try {
    assert.deepEqual(await ask(c), ["unknown", []], "no host started");
    watch.answer("lint", reported, { membership: "same" });
    await watch.cycle({}, emit);
    assert.deepEqual(
      await ask(c),
      ["unknown", [byLint]],
      "one reader never said that it can compare",
    );
    watch.answer("lint", reported);
    watch.answer("compile", answers);
    await watch.cycle({ changed: [a] }, emit);
    for (const [lints, compiles, answer] of [
      [{ membership: "same" }, { membership: "same" }, "same"],
      [{ membership: "moved" }, { membership: "same" }, "moved"],
      [{ membership: "same" }, { membership: "moved" }, "moved"],
      [{ membership: "same" }, { membership: "unknown" }, "unknown"],
      [{ membership: "same" }, {}, "unknown"],
      [{ membership: "same" }, new Error("pipe closed"), "unknown"],
      [new Error("pipe closed"), { membership: "moved" }, "moved"],
    ] as const) {
      watch.answer("lint", lints);
      watch.answer("compile", compiles);
      assert.deepEqual(await ask(c), [answer, [byLint, byCompile]]);
    }

    // The emitting host never heard of this edit, since the check before failed.
    watch.answer("lint", { ...reported, status: 1 }, { membership: "same" });
    await watch.cycle({ changed: [c] }, emit);
    watch.answer("compile", { membership: "moved" });
    assert.deepEqual(await ask(c), ["same", [byLint]], "it reads the file yet");
    assert.equal((await ask(b))[0], "moved", "another file is not on its way");
    watch.answer("lint", { ...reported, status: 1 });
    await watch.cycle({ invalidate: true }, emit);
    assert.equal((await ask(b))[1].length, 1, "nor is one before a new load");

    // Who reads is known only once the cycle ended.
    watch.answer("lint", reported, { membership: "same" });
    watch.answer("compile", answers, { membership: "same" });
    const running = watch.cycle({ changed: [a] }, emit);
    assert.equal(await watch.session.judgeRewrite(c), "same");
    await running;
    assert.deepEqual(log.slice(-2), [byLint, byCompile]);
  } finally {
    await watch.session.close().catch(() => {});
  }
  assert.deepEqual(await ask(c), ["unknown", []], "no host is left");

  // One reader that ended is enough to know nothing, whatever the others say.
  const once = plugin("once", "transform", {});
  const silent = { ...lint, reportsTypeScriptDiagnostics: false };
  for (const [name, plugins, options, reply, ran] of [
    ["an emit", [lint, once], emit, reported, "once runs build"],
    ["a check", [lint], {}, new Error("pipe closed"), "lint runs check"],
    ["the compiler", [silent], {}, {}, "tsc runs check"],
  ] satisfies [
    string,
    Parameters<typeof open>[0],
    { emit?: true },
    object,
    string,
  ][]) {
    const other = open(plugins);
    try {
      other.answer("lint", reply);
      await other.cycle({}, options);
      assert.ok(
        log.some((line) => line.startsWith(ran)),
        log.join("\n"),
      );
      other.answer("lint", { membership: "same" });
      assert.equal((await ask(c, other))[0], "unknown", `${name} ran once`);
    } finally {
      await other.session.close().catch(() => {});
    }
  }

  // What a plugin tells about its inputs loads no source.
  const ruled = open([
    { ...lint, capabilities: { ...lint.capabilities, projectInputs: true } },
  ]);
  try {
    ruled.snapshots.push({ files: [], globs: [], root: at() });
    const publishes = { onProjectInputs: () => {} };
    for (const change of [{}, { external: [at("rules.md")] }]) {
      ruled.answer("lint", reported);
      await ruled.cycle(change, publishes);
      assert.ok(log.includes("lint runs project-inputs"), log.join("\n"));
      ruled.answer("lint", { membership: "same" });
      assert.equal((await ask(c, ruled))[0], "same");
    }
    // A replayed cycle read nothing, so the readers before it stand.
    await ruled.cycle({ delegated: true }, publishes);
    ruled.answer("lint", { membership: "same" });
    assert.equal((await ask(c, ruled))[0], "same");
    // Nobody knows what a cycle that threw had read.
    const refuses = (): never => {
      throw new Error("not watched");
    };
    await assert.rejects(
      ruled.cycle({ invalidate: true }, { onProjectInputs: refuses }),
      /not watched/,
    );
    ruled.answer("lint", { membership: "same" });
    assert.equal((await ask(c, ruled))[0], "unknown");
    ruled.failSetup(new Error("no plugin"));
    await ruled.cycle({ reload: true }, publishes).catch(() => {});
    assert.deepEqual(await ask(c, ruled), ["unknown", []]);
  } finally {
    await ruled.session.close().catch(() => {});
  }
}
