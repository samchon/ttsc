import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { deliverWatchEvent } from "../../../../utils/src/RecordedWatchers";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredTopology } from "../../internal/AuthoredTopology";

/**
 * Verifies a plugin source edited while its selection is published again is
 * still told.
 *
 * A build first names the module and the package of a plugin, and the narrower
 * selection only once the plugin is loaded. An edit between the two must be
 * compared with the bytes of the first, or the plugin runs from an old binary.
 *
 * 1. Name the module and the package of a plugin, which tells nothing. Edit a
 *    source, and name the package, the module, or both again: the edit is
 *    told.
 * 2. Name another plugin in its place, or remove and create the package again: the
 *    next edit is told.
 * 3. Queue an edit and name no plugin: each of its watches closes, the queued edit
 *    is not told, and an edit of the compiler's source still is.
 *
 * @evidence contracts/testing.md#behavioral-verification The real topology takes each publication and decides about real edits, whose events the case delivers.
 * @evidence contracts/testing.md#independent-expectations The case makes every edit itself and knows whether its file is selected at that moment.
 * @evidence contracts/testing.md#distinguishing-cases A selection narrowed to the package or to the module, repeated, switched, created again and emptied. A baseline taken anew at a publication tells nothing of the edits before it.
 * @evidence contracts/testing.md#execution-ownership The unit supplies the file events and owns its folders. No compiler, build or watcher of the system starts.
 */
export async function test_watch_topology_keeps_plugin_baselines_when_the_selection_narrows(): Promise<void> {
  const ledger = new TestFailureLedger();
  const fixture = path.join(
    TestProject.WORKSPACE_ROOT,
    "packages/ttsc/test/fixtures/unit/watch_plugin_notifications_report_only_keyed_source_changes/inputs-1",
  );
  /** Lay one plugin below a directory, and name its module and package. */
  const plugin = (
    base: string,
  ): { module: string; package: string; go: string } => {
    TestProject.copyDirectory(fixture, base);
    const module = path.join(base, "plugin");
    const directory = path.join(module, "internal", "mark");
    const go = path.join(directory, "mark.go");
    fs.renameSync(`${go}.txt`, go);
    return { module, package: directory, go };
  };
  /** Publish a module and its package first, and give the case what follows. */
  const row = (
    name: string,
    body: (
      watch: AuthoredTopology,
      first: ReturnType<typeof plugin>,
      root: string,
    ) => Promise<void>,
  ): Promise<void> =>
    ledger.rowAsync(name, async () => {
      const root = TestProject.physicalPath(
        TestProject.createProject({
          "main.ts": "export const input = 1;\n",
          "tsconfig.json": JSON.stringify({ files: ["main.ts"] }),
        }),
      );
      const source = path.join(root, "main.ts");
      const first = plugin(root);
      const watch = new AuthoredTopology(root, () => [source], {
        files: [source],
      });
      try {
        watch.topology.refresh(false);
        watch.topology.setExtraInputs([first.module, first.package]);
        await watch.topology.whenIdle();
        assert.deepEqual(watch.changes, [], "the first publication is quiet");
        await body(watch, first, root);
        assert.equal(
          watch.topologyChanges,
          0,
          "Go interest changed compiler membership",
        );
      } finally {
        watch.close();
      }
    });
  /** Edit a source, publish, and only then deliver the event of the edit. */
  const told = async (
    watch: AuthoredTopology,
    edited: string,
    publish: () => void,
  ): Promise<void> => {
    fs.appendFileSync(edited, "// changed after preliminary publication\n");
    publish();
    deliverWatchEvent(watch.watchers, edited, "change");
    await watch.topology.whenIdle();
    assert.ok(
      watch.changes.some(
        (change) => change.kind === "plugin" && change.path === edited,
      ),
      "the publication absorbed or lost the source change",
    );
  };

  await row("narrowed to the package", (watch, first) =>
    told(watch, first.go, () => watch.topology.setExtraInputs([first.package])),
  );
  await row("narrowed to the module", (watch, first) =>
    told(watch, path.join(first.module, "go.mod"), () =>
      watch.topology.setExtraInputs([first.module]),
    ),
  );
  await row("published again", (watch, first) =>
    told(watch, first.go, () =>
      watch.topology.setExtraInputs([first.module, first.package]),
    ),
  );
  await row("another plugin", async (watch, _first, root) => {
    const next = plugin(path.join(root, "selected"));
    watch.topology.setExtraInputs([next.module, next.package]);
    await told(watch, next.go, () => {});
  });
  await row("a package created again", async (watch, first) => {
    const bytes = fs.readFileSync(first.go);
    fs.rmSync(first.package, { recursive: true });
    watch.topology.refresh(true);
    fs.mkdirSync(first.package, { recursive: true });
    fs.writeFileSync(first.go, bytes);
    deliverWatchEvent(watch.watchers, first.package, "rename");
    await watch.topology.whenIdle();
    watch.changes.length = 0;
    await told(watch, first.go, () => {});
  });
  await row("no plugin", async (watch, first, root) => {
    fs.appendFileSync(first.go, "// changed after preliminary publication\n");
    const watchers = watch.watchers.filter(
      ({ active, location }) =>
        active &&
        (location === first.module ||
          location.startsWith(first.module + path.sep)),
    );
    assert.ok(
      watchers.some(({ location }) => location === first.package),
      "the package must be watched before it is let go",
    );
    // Queue through a live watch, then withdraw before the topology decides
    // about it. A closed watch cannot receive a later authored event.
    deliverWatchEvent(watch.watchers, first.go, "change");
    watch.topology.setExtraInputs([]);
    assert.ok(
      watchers.every(({ active }) => !active),
      "an empty selection did not close the watches of its plugin",
    );
    await watch.topology.whenIdle();
    assert.deepEqual([...watch.changes], [], "the queued edit was told");

    const source = path.join(root, "main.ts");
    fs.appendFileSync(source, "// compiler input survives\n");
    deliverWatchEvent(watch.watchers, source, "change");
    await watch.topology.whenIdle();
    assert.ok(watch.changes.length > 0, "the compiler's source went with it");
    assert.deepEqual(
      watch.changes.filter(
        ({ kind, path: changed }) => kind !== "compiler" || changed !== source,
      ),
      [],
    );
  });
  ledger.throwIfFailed("plugin publication handoffs failed");
}
