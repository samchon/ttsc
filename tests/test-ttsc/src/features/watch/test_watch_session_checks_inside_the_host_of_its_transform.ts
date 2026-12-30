import assert from "node:assert/strict";

import { authorWatchHosts } from "../../internal/authorWatchHosts";

/**
 * Verifies a check linked into the host of a transform runs there, so one
 * process answers both stages from one Program.
 *
 * Two hosts would load the same Program twice, and a compiler run beside them a
 * third time.
 *
 * 1. Check: one host starts and is told which check it runs. The watch hears what
 *    that check consulted about the workspace.
 * 2. Let it answer a warning, an error and its repair: status and text pass
 *    through, and nothing runs beside it.
 * 3. Break its transport: it ends, and its own one-shot check answers.
 * 4. Select another binary: it starts only after the former host ended.
 * 5. Take a host that cannot stay: its command runs once in every cycle.
 *
 * @evidence contracts/testing.md#behavioral-verification The production session runs whole analysis cycles; the host is supplied and records what it was asked.
 * @evidence contracts/testing.md#independent-expectations One start, one request a cycle and each status follow from the authored answers.
 * @evidence contracts/testing.md#distinguishing-cases A warning, an error, its repair, a broken transport and another selected binary.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a test-owned project; no host, compiler or plugin build starts.
 */
export async function test_watch_session_checks_inside_the_host_of_its_transform(): Promise<void> {
  const { compile, lint, log, open, plugin, reported, schema, sources } =
    authorWatchHosts();
  const [a, b, c] = sources;
  const selected = [{ ...lint, linkedCheck: true as const }, compile];
  const watch = open(selected);
  try {
    watch.answer(
      "compile",
      {
        ...reported,
        programFiles: [a, b, c],
        workspaceInputs: { [schema]: "missing" },
      },
      { ...reported, stderr: "warning\n" },
      { ...reported, status: 1, stderr: "error\n" },
      reported,
      new Error("pipe closed"),
    );

    // 1. One Program for both stages.
    const consulted: object[] = [];
    const first = await watch.cycle(
      {},
      { onWorkspaceInputs: (inputs) => consulted.push(inputs) },
    );
    assert.deepEqual(first.programFiles, [a, b, c]);
    assert.deepEqual(consulted, [{ [schema]: "missing" }]);
    assert.deepEqual(log, ["load", "compile starts check-serve", "compile {}"]);
    const { env } = watch.starts[0]!;
    assert.deepEqual(
      (JSON.parse(env.TTSC_LINKED_PLUGINS_JSON!) as { name: string }[]).map(
        ({ name }) => name,
      ),
      ["lint"],
    );

    // 2. Every answer passes through.
    for (const [status, stderr] of [
      [0, "warning\n"],
      [1, "error\n"],
      [0, ""],
    ] as const) {
      const result = await watch.cycle({ changed: [a] });
      assert.deepEqual([result.status, result.stderr], [status, stderr]);
      assert.deepEqual(log, ['compile {"changed":["a.ts"]}']);
    }

    // 3. The host's own command stands in for it.
    const fallen = await watch.cycle({ changed: [b] });
    assert.match(fallen.stdout, /compile one-shot/);
    assert.deepEqual(log, [
      'compile {"changed":["b.ts"]}',
      "compile exits",
      "compile runs check",
    ]);

    // 4. One host at a time.
    await watch.cycle({ changed: [a] });
    selected[1] = plugin("recompiled", "transform", compile.capabilities);
    await watch.cycle({ reload: true });
    assert.deepEqual(log, [
      "compile exits",
      "load",
      "recompiled starts check-serve",
      "recompiled {}",
    ]);
  } finally {
    await watch.session.close();
  }

  // 5.
  const passing = open([
    { ...lint, linkedCheck: true },
    plugin("once", "transform", {}),
  ]);
  try {
    const { stdout } = await passing.cycle({});
    assert.match(stdout, /once one-shot/);
    assert.deepEqual(log, ["load", "once runs check"]);
    await passing.cycle({ changed: [a] });
    assert.deepEqual(log, ["once runs check"]);
  } finally {
    await passing.session.close();
  }
}
