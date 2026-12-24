import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { type WatchInputChange } from "../../../../../../packages/ttsc/lib/launcher/internal/watch/WatchInputChange.js";
import { WatchTopology } from "../../../../../../packages/ttsc/lib/launcher/internal/watch/WatchTopology.js";
import { waitFor } from "../../../../../utils/src/internal/waitFor";

/**
 * Verifies one native observer session classifies config and selected sources.
 *
 * One copied compiler baseline and one package-owned Go input tree serve
 * config, module, nested-source, pruned-directory and newly populated directory
 * events. The source unit owns unchanged notifications and fresh-session
 * fingerprint decisions; this boundary requires actual native delivery for each
 * changed path.
 *
 * 1. Register the shared config, positional source and selected plugin tree.
 * 2. Deliver config, module and nested-source edits amid pruned writes.
 * 3. Create a populated package before its own subscription exists.
 *
 * With `linked`, the caller names the project through a link, as macOS names
 * the temporary folder through `/var`. The config is then reported by its
 * physical path, which the project reader gives it, and a plugin source by the
 * path the caller declared (samchon/ttsc#2962).
 *
 * @evidence contracts/testing.md#behavioral-verification Actual native WatchTopology subscriptions deliver config, go.mod, nested Go source and newly created package inputs with config/plugin kinds. Writes under node_modules and .git never become plugin events.
 * @evidence contracts/testing.md#independent-expectations The authored config and selected plugin tree define literal paths and kinds; the independent source unit contrasts changed bytes with unchanged and excluded entries rather than generating expected events from topology output.
 * @evidence contracts/testing.md#distinguishing-cases Config mutation, module and nested-source mutation, pruned-directory noise and a newly populated directory retain distinct observable transitions. Only a linked root tells the physical spelling of a config from the declared spelling of a plugin source. The source unit preserves fresh-session quietness and unchanged-plugin attention.
 * @evidence contracts/testing.md#execution-ownership watchBoundaries calls this built WatchTopology body under watch-plugin-source on Windows x64, Linux arm64 and macOS arm64 with native observer defaults, and once more through a link under watch-linked-root on macOS arm64. A stub compiler listing answers its positional source's project; direct source units own portable event classification and content decisions.
 * @evidence contracts/e2e.md#necessary-boundary Actual backend delivery and registration of a newly populated plugin directory cannot be established by supplied callbacks. This one session retains the OS connection previously repeated by the config/plugin, pruning and new-directory entries.
 * @evidence contracts/e2e.md#shared-execution Three former private roots and four topology sessions become one upfront project, one package-owned Go input copy and one native topology lifetime. Existing built libraries are reused; copied Go bytes are inputs, not a Go build or new install. watchBoundaries collects this disjoint observer under watch-plugin-source independently of watch-compiler-topology and watch-resident-inputs.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity One TestProject root owns the copied project and module, and a linked run adds a folder that holds only the link. Each transition records its prior ledger position, every stimulus changes the asserted path, and finally closes the one live topology. Pruned noise changes only excluded directories.
 * @evidence contracts/e2e.md#preserved-coverage The former config/plugin classification, pruned-directory exclusion and newly registered package delivery assertions execute here. test_watch_plugin_notifications_report_only_keyed_source_changes preserves unchanged-plugin attention, both nested edits, pruned negative twins and two stable fresh-session refreshes through actual source operations.
 */
export const test_watch_topology_classifies_config_and_plugin_reload_inputs =
  async (linked: boolean = false): Promise<void> => {
    const allocated = TestProject.tmpdir("ttsc-native-plugin-watch-");
    let root = allocated;
    if (linked) {
      root = path.join(
        TestProject.tmpdir("ttsc-native-plugin-link-"),
        "project",
      );
      fs.symlinkSync(allocated, root, "junction");
    }
    TestProject.copyDirectory(
      path.join(
        TestProject.WORKSPACE_ROOT,
        "tests",
        "test-e2e",
        "fixtures",
        "ttsc",
        "api",
        "baseline",
      ),
      allocated,
    );
    const source = path.join(root, "src", "main.ts");
    const config = path.join(root, "tsconfig.json");
    // The project reader names the project by its physical path, whatever link
    // the caller named it through.
    const physical = TestProject.physicalPath(root);
    const plugin = path.join(root, "plugin");
    TestProject.copyDirectory(
      path.join(
        TestProject.WORKSPACE_ROOT,
        "packages",
        "ttsc",
        "test",
        "fixtures",
        "e2e",
        "plugin_source_state_holds_takes_a_digest_the_caller_vouches_for",
        "inputs-1",
      ),
      path.join(allocated, "plugin"),
    );
    const goMod = path.join(plugin, "go.mod");
    const nested = path.join(plugin, "internal", "rules", "rule.go");
    const pruned = [
      path.join(plugin, "node_modules"),
      path.join(plugin, ".git"),
    ];
    for (const directory of pruned)
      fs.mkdirSync(path.join(directory, "inner"), { recursive: true });
    const changes: WatchInputChange[] = [];
    let topologyFailure: Error | undefined;
    const owner = {
      check: () => {
        if (topologyFailure) throw topologyFailure;
      },
      // The topology never tells that an event will not come.
      turns: 300,
    };
    const failures: unknown[] = [];
    const topology = new WatchTopology(
      { cwd: root, files: [source], projectRoot: root, tsconfig: config },
      {
        onError: (location, error) => {
          const failure = new Error(`watch error on ${location}`, {
            cause: error,
          });
          topologyFailure ??= failure;
          failures.push(failure);
        },
        onInputChange: (change) => changes.push(change),
        onTopologyChange: () => undefined,
      },
      undefined,
      undefined,
      undefined,
      () => [source],
    );
    const verify = async (
      name: string,
      run: () => Promise<void>,
    ): Promise<void> => {
      topologyFailure = undefined;
      try {
        await run();
      } catch (error) {
        failures.push(new Error(name, { cause: error }));
      }
    };
    let pollution = 0;
    const pollute = (): void => {
      for (const directory of pruned) {
        fs.writeFileSync(
          path.join(directory, "inner", `write-${++pollution}.txt`),
          "x\n",
        );
        fs.writeFileSync(path.join(directory, `entry-${pollution}.txt`), "x\n");
      }
    };
    try {
      topology.refresh(false);
      topology.setExtraInputs([plugin]);
      await verify("config reload", async () => {
        const original = JSON.parse(fs.readFileSync(config, "utf8"));
        await waitForPath(
          owner,
          changes,
          path.join(physical, "tsconfig.json"),
          "config",
          () =>
            fs.writeFileSync(
              config,
              JSON.stringify({
                ...original,
                compilerOptions: {
                  ...original.compilerOptions,
                  noUnusedLocals: true,
                },
              }),
            ),
        );
      });
      for (const edited of [goMod, nested]) {
        await verify(
          `plugin edit ${path.relative(plugin, edited)}`,
          async () => {
            await waitForPath(owner, changes, edited, "plugin", () => {
              pollute();
              fs.appendFileSync(edited, "// edited\n");
            });
          },
        );
      }
      await verify("populated new directory", async () => {
        const created = path.join(plugin, "internal", "newpkg");
        const added = path.join(created, "x.go");
        fs.mkdirSync(created);
        fs.copyFileSync(nested, added);
        fs.mkdirSync(path.join(created, "node_modules", "pkg"), {
          recursive: true,
        });
        fs.copyFileSync(
          nested,
          path.join(created, "node_modules", "pkg", "ignored.go"),
        );
        await waitForPath(owner, changes, added, "plugin", () => undefined);
      });
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      await verify("pruned paths and lane classification", async () => {
        const leaked = changes.filter(
          (change) =>
            change.kind === "plugin" &&
            change.path !== undefined &&
            (pruned.some((directory) => within(directory, change.path!)) ||
              change.path!.includes(`${path.sep}node_modules${path.sep}`)),
        );
        assert.deepEqual(leaked, [], JSON.stringify(changes));
        const pluginChanges = changes.filter(
          (change) => change.path !== undefined && within(plugin, change.path),
        );
        assert.notEqual(pluginChanges.length, 0, JSON.stringify(changes));
        assert.ok(
          pluginChanges.every((change) => change.kind === "plugin"),
          JSON.stringify(changes),
        );
        // A watch that may have lost events compares times instead, and takes a
        // manifest written just before it started for a new one.
        const manifest = path.join(physical, "package.json");
        assert.ok(
          changes.every(
            (change) =>
              change.kind === "config" ||
              change.kind === "plugin" ||
              (change.kind === "compiler" && change.path === manifest),
          ),
          JSON.stringify(changes),
        );
      });
    } finally {
      topology.close();
    }
    if (failures.length !== 0)
      throw new AggregateError(
        failures,
        "native plugin watch scenarios failed",
      );
  };

async function waitForPath(
  owner: { check: () => void; turns: number },
  changes: readonly WatchInputChange[],
  file: string,
  kind: WatchInputChange["kind"],
  stimulus: () => void,
): Promise<void> {
  const before = changes.length;
  try {
    await waitFor(
      () => {
        owner.check();
        if (
          changes
            .slice(before)
            .some((change) => change.kind === kind && change.path === file)
        )
          return true;
        stimulus();
        return false;
      },
      `expected ${kind} change for ${file}`,
      owner,
    );
  } catch (cause) {
    throw new Error(`heard ${JSON.stringify(changes.slice(before))}`, {
      cause,
    });
  }
}

function within(root: string, location: string): boolean {
  const relative = path.relative(root, location);
  return (
    relative === "" ||
    (relative !== ".." &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative))
  );
}
