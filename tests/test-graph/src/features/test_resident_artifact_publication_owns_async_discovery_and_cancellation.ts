import assert from "node:assert/strict";
import type { CapabilityPluginResolver } from "ttsc";

import { ArtifactFreshness } from "../../../../packages/graph/src/model/ArtifactFreshness";
import { ArtifactPublication } from "../../../../packages/graph/src/model/ArtifactPublication";
import type { TtscLintDaemon } from "../../../../packages/graph/src/model/TtscLintDaemon";
import { TestProject } from "../../../utils/src/TestProject";

/**
 * Verifies resident publication awaits its owning discovery and joins cancelled
 * verbs.
 *
 * Explicit resolver and daemon contracts expose admission and release without
 * starting a compiler, worker or native product process.
 *
 * 1. Suspend cold discovery, cancel it and return a late proof; require release
 *    without publication.
 * 2. Publish through direct fallback and require both ordered phases and original
 *    proof freshness. The set has no input, so checking it must write nothing
 *    beside the process (samchon/ttsc#2844). The unit guard refuses that write
 *    where the checkout and the temporary directory are on two devices.
 * 3. Publish from publishers that state, omit or imply the sources that can add to
 *    their sets, and require the merged statement. Each publisher is told once
 *    to drop its Program, after all of them answered.
 * 4. Cancel two fallback commands and require every command to settle before proof
 *    release. Cancel a daemon request and join its close before releasing
 *    publication authority.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls actual ArtifactPublication.publishResident and ArtifactFreshness.isStaleResident with explicit SDK/daemon contract implementations. Late cancelled discovery must release once without running verbs; direct fallback preserves argv and phase order, freshness calls the original proof, and cancelled publisher phases join every owner before release.
 * @evidence contracts/testing.md#independent-expectations Authored gates, cancellation signals, command arguments and event order define the oracle independently of publication code. Empty graph output is legitimate resolved absence; this unit does not certify SDK worker execution or kernel process containment.
 * @evidence contracts/testing.md#distinguishing-cases Cold unresolved discovery, already-aborted admission, fresh/withdrawn proof, resolved/unavailable empty lookups, cancellation during a false freshness reply, release failure preserving cancellation, two publisher commands with asymmetric cancellation completion, and successful/failed daemon close retain separate failure identities. Real native cold builds belong to the installed E2E population.
 * @evidence contracts/testing.md#execution-ownership Runs the portable publication owner directly in the source-unit process with explicit dependency contracts and temporary project coordinates. No foreign method is replaced and no native artifact, worker, compiler Program or product host is launched.
 */
export async function test_resident_artifact_publication_owns_async_discovery_and_cancellation(): Promise<void> {
  const cwd = TestProject.tmpdir("graph-resident-publication-");
  const options = { cwd, tsconfig: "tsconfig.json" };
  const plugin = {
    binary: "publisher",
    manifest: "manifest",
    projectContext: "context",
  };
  let releaseCount = 0;
  let resolveCount = 0;
  let commands = 0;
  let current = true;
  let freshnessCalls = 0;
  const proof: CapabilityPluginResolver.Resolution = {
    status: "resolved",
    plugins: [plugin],
    isCurrent: async () => {
      freshnessCalls++;
      return current;
    },
    release: async () => {
      releaseCount++;
    },
  };
  let finishDiscovery!: (proof: CapabilityPluginResolver.Resolution) => void;
  const discovery = new Promise<CapabilityPluginResolver.Resolution>(
    (resolve) => {
      finishDiscovery = resolve;
    },
  );
  const cancelled = new AbortController();
  const cold = ArtifactPublication.publishResident(
    { ...options, signal: cancelled.signal },
    () => undefined,
    {
      resolve: async (_options, request) => {
        resolveCount++;
        assert.equal(request?.signal, cancelled.signal);
        return discovery;
      },
      runCommand: async () => {
        commands++;
        throw new Error("unexpected command");
      },
    },
  );
  void cold.catch(() => undefined);
  assert.equal(resolveCount, 1);
  assert.equal(commands, 0);
  cancelled.abort(new DOMException("cancelled cold discovery", "AbortError"));
  finishDiscovery(proof);
  await assert.rejects(cold, { name: "AbortError" });
  assert.equal(releaseCount, 1);
  assert.equal(commands, 0);
  await assert.rejects(
    ArtifactPublication.publishResident(
      { ...options, signal: cancelled.signal },
      () => undefined,
      {
        resolve: async () => {
          resolveCount++;
          return proof;
        },
        runCommand: async () => {
          throw new Error("unexpected command");
        },
      },
    ),
    { name: "AbortError" },
  );
  assert.equal(resolveCount, 1);

  const verbs: string[] = [];
  const published = await ArtifactPublication.publishResident(
    options,
    () => undefined,
    {
      resolve: async () => proof,
      runCommand: async (command, args, spawnOptions, request) => {
        assert.equal(command, plugin.binary);
        assert.deepEqual(args.slice(1, 6), [
          "--cwd",
          cwd,
          "--tsconfig",
          options.tsconfig,
          "--plugins-json=manifest",
        ]);
        assert.ok(args.includes("--project-context-json=context"));
        assert.equal(spawnOptions.windowsHide, true);
        assert.equal(request?.signal, undefined);
        verbs.push(args[0]!);
        return {
          pid: 1,
          output: [],
          stdout: args[0] === "project-inputs" ? "{}" : "[]",
          stderr: "",
          status: 0,
          signal: null,
        };
      },
    },
  );
  assert.deepEqual(verbs, ["project-inputs", "graph-nodes"]);
  assert.equal(published.file, null);
  assert.equal(published.discovery, proof);
  assert.equal(await ArtifactFreshness.isStaleResident(published), false);
  current = false;
  assert.equal(await ArtifactFreshness.isStaleResident(published), true);
  assert.equal(freshnessCalls, 2);
  await published.discovery.release();
  assert.equal(releaseCount, 2);

  // A publisher states which sources can add to its set. One that says nothing
  // is complete, unless it names documents and gave none.
  const node = JSON.stringify([{ address: "docs/sale.md#pricing" }]);
  const documents = JSON.stringify({ globs: ["docs/*.md"] });
  const events = "/project/src/events/**/*.ts";
  const orders = "/project/src/orders/*.ts";
  for (const [expected, ...answers] of [
    [undefined, [documents, node]],
    [[], [documents, "[]"]],
    [[], [JSON.stringify({ files: ["sale.md"] }), "not json"]],
    [undefined, [JSON.stringify({ reloadFiles: ["lint.config.ts"] }), "[]"]],
    [[], [documents, node], [documents, "[]"]],
    [undefined, [documents, node], ["{}", "[]"]],
    [[events], [documents, node, [events]]],
    [[events], [documents, "[]", [events]]],
    [[], [documents, node, []]],
    [
      [events, orders],
      [documents, node, [events]],
      [documents, node, [orders]],
    ],
    [[], [documents, node, [events]], [documents, node, []]],
    // A stated completeness ends the question an empty set would leave open.
    [undefined, [documents, "[]", null]],
    [[events], [documents, "[]", null], [documents, node, [events]]],
    [[], [documents, "[]", null], [documents, "[]"]],
  ] as [
    string[] | undefined,
    ...[inputs: string, nodes: string, pendingSources?: string[] | null][],
  ][]) {
    const started = Date.now();
    const sidecars = new Map<
      string,
      Pick<TtscLintDaemon, "ask" | "release" | "close">
    >();
    const asked: string[] = [];
    const answered = await ArtifactPublication.publishResident(
      options,
      ({ binary }) => {
        const known = sidecars.get(binary);
        if (known !== undefined) return known;
        const sidecar = {
          ask: async (verb: string) => {
            asked.push(verb);
            const [inputs, nodes, sources] = answers[Number(binary)]!;
            return verb === "project-inputs"
              ? { result: inputs }
              : { result: nodes, pendingSources: sources };
          },
          // The answer waits for no release.
          release: () => {
            asked.push("release");
            return new Promise<void>(() => undefined);
          },
          close: async () => undefined,
        };
        sidecars.set(binary, sidecar);
        return sidecar;
      },
      {
        resolve: async () => ({
          ...proof,
          plugins: answers.map((_, index) => ({
            ...plugin,
            binary: String(index),
          })),
          release: async () => undefined,
        }),
        runCommand: async () => {
          throw new Error("an answering daemon must not enter fallback");
        },
      },
    );
    assert.deepEqual(
      answered.pending?.sources,
      expected,
      JSON.stringify(answers),
    );
    if (answered.pending !== undefined)
      assert.ok(answered.pending.since < started, "a source time is truncated");
    // Each sidecar drops its Program once, after the last of them answered.
    assert.deepEqual(
      asked,
      ["project-inputs", "graph-nodes", "release"].flatMap((entry) =>
        answers.map(() => entry),
      ),
    );
  }
  for (const status of ["resolved", "unavailable"] as const) {
    const absent = await ArtifactPublication.publishResident(
      options,
      () => {
        assert.fail("an empty lookup must not open a publisher");
      },
      {
        resolve: async () => ({
          ...proof,
          status,
          plugins: [],
          release: async () => undefined,
        }),
        runCommand: async () => {
          throw new Error("empty lookup must not run a command");
        },
      },
    );
    assert.equal(absent.file, null);
    current = true;
    assert.equal(
      await ArtifactFreshness.isStaleResident(absent),
      status === "unavailable",
    );
    await absent.discovery.release();
  }

  const group = new AbortController();
  let bothStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    bothStarted = resolve;
  });
  let finishSecond!: () => void;
  const second = new Promise<void>((resolve) => {
    finishSecond = resolve;
  });
  let active = 0;
  let finished = 0;
  const groupedProof: CapabilityPluginResolver.Resolution = {
    ...proof,
    plugins: [plugin, { ...plugin, binary: "second" }],
    release: async () => {
      assert.equal(
        finished,
        2,
        "proof released before every cancelled command joined",
      );
      releaseCount++;
    },
  };
  const grouped = ArtifactPublication.publishResident(
    { ...options, signal: group.signal },
    () => undefined,
    {
      resolve: async () => groupedProof,
      runCommand: async (command, _args, _spawnOptions, request) => {
        assert.equal(request?.signal, group.signal);
        active++;
        if (active === 2) bothStarted();
        await new Promise<void>((resolve) => {
          group.signal.addEventListener("abort", () => resolve(), {
            once: true,
          });
        });
        if (command === "second") await second;
        finished++;
        throw group.signal.reason;
      },
    },
  );
  let groupSettled = false;
  void grouped.then(
    () => {
      groupSettled = true;
    },
    () => {
      groupSettled = true;
    },
  );
  await started;
  group.abort(new DOMException("cancelled publisher group", "AbortError"));
  await Promise.resolve();
  assert.equal(groupSettled, false);
  assert.equal(releaseCount, 2);
  finishSecond();
  await assert.rejects(grouped, AggregateError);
  assert.equal(finished, 2);
  assert.equal(releaseCount, 3);

  const daemonAbort = new AbortController();
  let daemonStarted!: () => void;
  const asking = new Promise<void>((resolve) => {
    daemonStarted = resolve;
  });
  let finishAsk!: (value: null) => void;
  const answer = new Promise<null>((resolve) => {
    finishAsk = resolve;
  });
  let daemonClosed = false;
  const daemonPublication = ArtifactPublication.publishResident(
    { ...options, signal: daemonAbort.signal },
    () => ({
      ask: async () => {
        daemonStarted();
        return answer;
      },
      release: async () => assert.fail("released before it answered"),
      close: async () => {
        daemonClosed = true;
        finishAsk(null);
      },
    }),
    {
      resolve: async () => ({
        ...proof,
        release: async () => {
          assert.equal(daemonClosed, true);
          releaseCount++;
        },
      }),
      runCommand: async () => {
        throw new Error("cancelled daemon must not enter fallback");
      },
    },
  );
  void daemonPublication.catch(() => undefined);
  await asking;
  daemonAbort.abort(new DOMException("cancelled daemon", "AbortError"));
  await assert.rejects(daemonPublication, AggregateError);
  assert.equal(daemonClosed, true);
  assert.equal(releaseCount, 4);

  const closeAbort = new AbortController();
  const closeFailure = new Error("daemon retirement failed");
  let finishFailedAsk!: (value: null) => void;
  const failedAnswer = new Promise<null>((resolve) => {
    finishFailedAsk = resolve;
  });
  let closeStarted!: () => void;
  const closingStarted = new Promise<void>((resolve) => {
    closeStarted = resolve;
  });
  const failedDaemon = ArtifactPublication.publishResident(
    { ...options, signal: closeAbort.signal },
    () => ({
      ask: async () => {
        closeStarted();
        return failedAnswer;
      },
      release: async () => assert.fail("released before it answered"),
      close: async () => {
        finishFailedAsk(null);
        throw closeFailure;
      },
    }),
    {
      resolve: async () => proof,
      runCommand: async () => {
        throw new Error("cancelled daemon must not enter fallback");
      },
    },
  );
  void failedDaemon.catch(() => undefined);
  await closingStarted;
  closeAbort.abort(new DOMException("cancelled failed daemon", "AbortError"));
  await assert.rejects(failedDaemon, (error: unknown) => {
    assert.ok(error instanceof AggregateError);
    assert.ok(error.errors[0] instanceof AggregateError);
    assert.deepEqual(error.errors[0].errors, [
      closeAbort.signal.reason,
      closeFailure,
    ]);
    return true;
  });

  const staleAbort = new AbortController();
  await assert.rejects(
    ArtifactFreshness.isStaleResident(
      {
        ...published,
        discovery: {
          ...proof,
          isCurrent: async () => {
            staleAbort.abort(
              new DOMException("cancelled freshness", "AbortError"),
            );
            return false;
          },
        },
      },
      { signal: staleAbort.signal },
    ),
    { name: "AbortError" },
  );

  const releaseAbort = new AbortController();
  const cleanupFailure = new Error("proof release failed");
  await assert.rejects(
    ArtifactPublication.publishResident(
      { ...options, signal: releaseAbort.signal },
      () => undefined,
      {
        resolve: async () => {
          releaseAbort.abort(
            new DOMException("cancelled late proof", "AbortError"),
          );
          return {
            ...proof,
            release: async () => {
              throw cleanupFailure;
            },
          };
        },
        runCommand: async () => {
          throw new Error("unexpected command");
        },
      },
    ),
    (error: unknown) => {
      assert.ok(error instanceof AggregateError);
      assert.deepEqual(error.errors, [
        releaseAbort.signal.reason,
        cleanupFailure,
      ]);
      return true;
    },
  );
}
