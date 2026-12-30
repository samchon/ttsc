import assert from "node:assert/strict";
import path from "node:path";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import {
  ROLLDOWN_HOST_META,
  ROLLUP_HOST_META,
  createHostHookSession,
  runHostHook,
} from "../../internal/createHostHookSession";

/**
 * Verifies Rollup, Rolldown and Vite build and serve hooks open, keep and
 * release the sessions their hosts declare.
 *
 * A pass boundary taken for a session end compiles the project again on every
 * rebuild (samchon/ttsc#1300, samchon/ttsc#1301), and an end taken for a pass
 * boundary keeps every watcher open. Each host names the two differently. A
 * watch that does not hold its compiler loads the project again after a pause.
 *
 * 1. Build once and again with Rollup, Rolldown and Vite, without a watcher. Then
 *    run two passes of each watching build, and close its watcher.
 * 2. Check Vite's Rollup versus Rolldown watcher record-pattern preparation.
 * 3. Serve with Vite, with and without a watcher, over an overlapping restart.
 *
 * @evidence contracts/testing.md#behavioral-verification Real plugin hooks use a supplied compiler, bridge and serve observer across one-shot builds, watching builds and Vite dev servers.
 * @evidence contracts/testing.md#independent-expectations Every call list, compile count and alias path is written from the host's documented lifecycle, not read from the plugin.
 * @evidence contracts/testing.md#distinguishing-cases One-shot and watching builds across Rollup, Rolldown and Vite, Rollup versus Rolldown watcher patterns, and watching versus watcherless overlapping Vite servers.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. The working directory and the environment are parameters, no process or native watch opens, and every row collects failures through TestFailureLedger.
 */
export async function test_host_hooks_open_keep_and_release_the_session_each_host_declares(): Promise<void> {
  // Every session is a row with a project of its own.
  const ledger = new TestFailureLedger();
  await assertBuilds(ledger);
  await assertRecordPatterns(ledger);
  await assertServers(ledger);
  ledger.throwIfFailed("a host's session went wrong");
}

async function assertBuilds(ledger: TestFailureLedger): Promise<void> {
  for (const { framework, meta, polls, vite } of [
    { framework: "rollup", meta: ROLLUP_HOST_META, polls: false, vite: false },
    {
      framework: "rolldown",
      meta: ROLLDOWN_HOST_META,
      polls: true,
      vite: false,
    },
    { framework: "vite", meta: ROLLUP_HOST_META, polls: true, vite: true },
  ] as const) {
    // Rollup alone asks before it serves a module from its cache.
    const answered = framework !== "rolldown";

    // One-shot builds: no bridge opens, and one signal is the only file.
    const once = createHostHookSession(framework);
    try {
      const context = once.context({ ...meta, watchMode: false });
      const block = once.raw[framework] as Record<string, unknown>;
      if (vite)
        await runHostHook(block.configResolved, context, {
          build: {},
          command: "build",
          optimizeDeps: {},
          resolve: { alias: [{ find: "@lib", replacement: "/src" }] },
          root: once.project.root,
        });
      await runHostHook(once.raw.buildStart, context);
      const delivered = await once.transform(context, "a.ts");
      await once.transform(context, "b.ts");
      const [request, ...others] = once.project.asked();
      assert.equal(others.length, 0, `${framework}: one compile a build`);
      assert.equal(request!.reuse, undefined, "one build holds no compiler");
      const alias: string[] | undefined = JSON.parse(request!.config)
        .compilerOptions?.paths?.["@lib"];
      assert.equal(
        alias && path.resolve(alias[0]!),
        vite ? path.join(once.project.root, "src") : undefined,
        `${framework}: an alias belongs to the root of its host`,
      );
      const [signal] = once.signals("a.ts");
      assert.deepEqual(once.watched(), [signal, signal], framework);
      const kept = delivered?.[once.raw.name] as
        | { record: { file: string } }
        | undefined;
      assert.equal(kept?.record.file, answered ? once.record : undefined);
      assert.equal(
        await runHostHook(
          once.raw.transform,
          context,
          "",
          `${once.project.file("a.ts")}?raw`,
        ),
        undefined,
        "a wrapper of the host is not the file's program",
      );
      await runHostHook(block.buildEnd, context);
      assert.deepEqual(once.calls(), vite ? ["serve dispose"] : [], framework);
      // The next environment or config is built from the same generation.
      assert.equal(once.project.cache.size, 1, framework);
      await runHostHook(once.raw.buildStart, context);
      await once.transform(context, "a.ts");
      assert.equal(once.asked(), 0, `${framework}: the next build`);
      once.project.write("a.ts", "export const a = 22;\n");
      await runHostHook(block.buildEnd, context);
      await runHostHook(once.raw.buildStart, context);
      await once.transform(context, "a.ts");
      assert.equal(once.asked(), 1, `${framework}: an edit between builds`);
    } catch (cause) {
      ledger.add(new Error(`${framework}, one-shot builds`, { cause }));
    } finally {
      once.project.release();
    }

    // A watching build: one bridge and one generation over its passes.
    const watching = createHostHookSession(
      framework,
      framework === "rolldown" ? { CHOKIDAR_USEPOLLING: "true" } : {},
    );
    try {
      const context = watching.context({ ...meta, watchMode: true });
      const block = watching.raw[framework] as Record<string, unknown>;
      const ended = vite ? ["serve dispose"] : [];
      if (vite)
        await runHostHook(block.configResolved, context, {
          build: { watch: { chokidar: { usePolling: true } } },
          command: "build",
          optimizeDeps: {},
          resolve: { alias: [] },
          root: watching.project.root,
        });
      await runHostHook(watching.raw.buildStart, context);
      assert.deepEqual(
        watching.calls(),
        [`bridge open${polls ? " polling" : ""}`, "bridge begin 1"],
        framework,
      );
      const meta1 = await watching.transform(context, "a.ts");
      await watching.transform(context, "b.ts");
      assert.deepEqual(watching.calls(), [
        "bridge register 1",
        "bridge register 1",
      ]);
      const [signal] = watching.signals("a.ts");
      assert.deepEqual(watching.watched(), [signal, signal]);
      const [opened, ...more] = watching.project.asked();
      assert.equal(more.length, 0);
      const lease = opened!.reuse?.lease;
      assert.ok(lease, `${framework}: a watch holds its compiler at once`);
      if (answered) {
        const ask = (): unknown =>
          runHostHook(block.shouldTransformCachedModule, context, {
            id: watching.project.file("a.ts"),
            meta: meta1,
          });
        assert.equal(ask(), null, "a module of the current generation");
        watching.state.owed = true;
        assert.equal(ask(), true, "a signal is still owed");
        watching.state.owed = false;
      } else assert.equal(block.shouldTransformCachedModule, undefined);
      await runHostHook(block.buildEnd, context);
      assert.deepEqual(
        watching.calls(),
        ["bridge compiled", ...ended],
        `${framework}: a pass ended`,
      );
      assert.equal(watching.project.cache.size, 1, framework);

      watching.project.write("a.ts", "export const a = 22;\n");
      await runHostHook(
        block.watchChange,
        context,
        watching.project.file("a.ts"),
        {
          event: "update",
        },
      );
      assert.deepEqual(watching.calls(), ["bridge changed a.ts"]);
      assert.deepEqual(watching.watched(), []);
      await runHostHook(watching.raw.buildStart, context);
      assert.deepEqual(
        watching.watched(),
        [signal],
        `${framework}: the host forgets a plugin's file with each build`,
      );
      await watching.transform(context, "a.ts");
      assert.deepEqual(
        watching.calls(),
        ["bridge begin 2", "bridge register 2"],
        `${framework}: the bridge stays open`,
      );
      const [rebuilt, ...repeated] = watching.project.asked();
      assert.equal(repeated.length, 0);
      assert.equal(rebuilt!.reuse?.previous?.type, "success", framework);
      assert.equal(rebuilt!.reuse?.lease, lease, `${framework}: and keeps it`);

      await runHostHook(block.buildEnd, context, new Error("supplied failure"));
      assert.deepEqual(watching.calls(), ["bridge compiled failed", ...ended]);

      await runHostHook(block.closeWatcher, context);
      assert.deepEqual(watching.calls(), [...ended, "bridge close"], framework);
      // Rollup's lease outlives the watcher; Vite's watching build owns its own.
      assert.equal(watching.project.cache.size, vite ? 0 : 1, framework);
    } catch (cause) {
      ledger.add(new Error(`${framework}, a watching build`, { cause }));
    } finally {
      watching.project.release();
    }
  }
}

/** Only Rollup's watcher, behind Vite, passes over the records unless told. */
async function assertRecordPatterns(ledger: TestFailureLedger): Promise<void> {
  for (const [meta, prepared] of [
    [ROLLUP_HOST_META, true],
    [ROLLDOWN_HOST_META, false],
  ] as const) {
    const session = createHostHookSession("vite");
    try {
      const watch = {};
      const config = {
        build: { watch },
        command: "build",
        optimizeDeps: {},
        resolve: { alias: [] },
        root: session.project.root,
      };
      await runHostHook(
        (session.raw.vite as Record<string, unknown>).configResolved,
        session.context(meta),
        config,
      );
      assert.equal(config.build.watch !== watch, prepared);
    } catch (cause) {
      ledger.add(new Error(`record patterns, told: ${prepared}`, { cause }));
    } finally {
      session.project.release();
    }
  }
}

async function assertServers(ledger: TestFailureLedger): Promise<void> {
  for (const watch of [{}, null]) {
    const session = createHostHookSession("vite");
    try {
      const vite = session.raw.vite as Record<string, unknown>;
      const refuse = () => assert.fail("a compiler input is no import");
      const [old, next] = [{}, {}].map(() => ({
        addWatchFile: refuse,
        meta: ROLLDOWN_HOST_META,
      }));
      const optimizeDeps: {
        rolldownOptions?: {
          plugins: {
            transform(source: string, file: string): Promise<{ code: string }>;
          }[];
        };
      } = {};
      await runHostHook(vite.configResolved, old, {
        command: "serve",
        optimizeDeps,
        resolve: { alias: [] },
        root: session.project.root,
        server: { watch },
      });
      await runHostHook(vite.configureServer, old, {});
      await runHostHook(session.raw.buildStart, old);
      await runHostHook(session.raw.buildStart, next);
      assert.deepEqual(session.calls(), ["serve attach"]);

      const heard = (name: string, at: number): string[] =>
        watch === null
          ? []
          : [`serve begin ${at}`, `serve replace ${name} ${at}`];
      assert.equal(await session.transform(old, "a.ts"), undefined);
      assert.deepEqual(session.calls(), heard("a.ts", 1));
      const scanned = await optimizeDeps.rolldownOptions!.plugins[0]!.transform(
        session.project.read("b.ts"),
        session.project.file("b.ts"),
      );
      assert.equal(
        scanned.code,
        `/* compiled */ ${session.project.read("b.ts")}`,
      );
      assert.deepEqual(session.calls(), heard("b.ts", 2));
      const requests = session.project.asked();
      assert.equal(requests.length, 1, "the scan shares the generation");
      assert.equal(
        requests[0]!.reuse?.lease !== undefined,
        watch !== null,
        "only a server that hears edits holds its compiler",
      );
      if (watch !== null) {
        session.project.write("a.ts", "export const a = 22;\n");
        await session.transform(old, "a.ts");
        assert.deepEqual(session.calls(), heard("a.ts", 3));
        assert.equal(session.asked(), 1);
      }

      const file = `${session.project.file("a.ts")}?v=1`;
      await runHostHook(vite.watchChange, old, file, { event: "update" });
      assert.deepEqual(session.calls(), []);
      await runHostHook(vite.watchChange, old, file, { event: "delete" });
      assert.deepEqual(session.calls(), ["serve forget a.ts"]);

      await runHostHook(vite.buildEnd, old);
      assert.deepEqual(session.calls(), [], "a restarted server still runs");
      assert.equal(session.project.cache.size, 1);
      await runHostHook(vite.buildEnd, next);
      assert.deepEqual(session.calls(), ["serve dispose"]);
      assert.equal(session.project.cache.size, 0);
    } catch (cause) {
      const kind = watch === null ? "a watcherless" : "a watching";
      ledger.add(new Error(`${kind} server`, { cause }));
    } finally {
      session.project.release();
    }
  }
}
