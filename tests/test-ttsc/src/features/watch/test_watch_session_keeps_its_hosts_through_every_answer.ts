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
 *    host's TypeScript report runs the compiler once.
 * 4. Refuse the exit: nothing follows it, in this cycle or the next.
 * 5. Ask who holds another text of a file: each host that answers is asked, but
 *    not one that has yet to hear of a change of that file.
 * 6. Ask where unresolved imports are looked for: the latest host of the last cycle
 *    is asked, an earlier one of that cycle only when it cannot tell, and a cycle
 *    that no such host answered leaves none (samchon/ttsc#2895).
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
  await asksWhoeverHoldsAText();
  await asksWhoAnsweredLast();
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
 * Ask which hosts hold another text of a file: those that answer, unless a
 * change of that file still waits for them (samchon/ttsc#2881).
 */
async function asksWhoeverHoldsAText(): Promise<void> {
  const { compile, lint, log, open, reported, sources } = authorWatchHosts();
  const [a, b, c] = sources;
  const answers = { answersCandidates: true as const };
  const watch = open([lint, compile]);
  const ask = async (file: string): Promise<[boolean, string[]]> => {
    log.length = 0;
    return [await watch.session.holdsOtherText(file), [...log]];
  };
  const emit = { emit: true };
  const [byLint, byCompile] = ["lint", "compile"].map(
    (name) => `${name} {"candidates":["c.ts"]}`,
  ) as [string, string];
  try {
    assert.deepEqual(await ask(c), [false, []], "no host started");
    watch.answer("lint", reported);
    await watch.cycle({}, emit);
    assert.deepEqual(await ask(c), [false, [byLint]], "one host never said so");
    watch.answer("lint", reported);
    watch.answer("compile", answers);
    await watch.cycle({ changed: [a] }, emit);
    for (const [lints, compiles, differs] of [
      [{ membership: "same" }, { membership: "same" }, false],
      [{ membership: "moved" }, { membership: "same" }, true],
      [{ membership: "same" }, { membership: "moved" }, true],
      [{ membership: "unknown" }, {}, false],
    ] as const) {
      watch.answer("lint", lints);
      watch.answer("compile", compiles);
      assert.deepEqual(await ask(c), [differs, [byLint, byCompile]]);
    }

    // The emitting host never heard of this edit, since the check before failed.
    watch.answer("lint", { ...reported, status: 1 });
    await watch.cycle({ changed: [c] }, emit);
    watch.answer("compile", { membership: "moved" });
    assert.deepEqual(await ask(c), [false, [byLint]], "it reads the file yet");
    assert.equal((await ask(b))[0], true, "another file is not on its way");
    watch.answer("lint", { ...reported, status: 1 });
    await watch.cycle({ invalidate: true }, emit);
    assert.equal((await ask(b))[1].length, 1, "nor is one before a new load");

    watch.answer("lint", new Error("pipe closed"));
    assert.deepEqual(
      await ask(c),
      [false, [byLint]],
      "a failure tells nothing",
    );
  } finally {
    await watch.session.close().catch(() => {});
  }
  assert.deepEqual(await ask(c), [false, []], "no host is left");
}
