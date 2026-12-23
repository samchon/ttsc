import assert from "node:assert/strict";
import path from "node:path";

import { createHostPathIdentityContext } from "../../../../../packages/unplugin/src/core/transform/filesystem/createHostPathIdentityContext";
import { pathIdentityKey } from "../../../../../packages/unplugin/src/core/transform/filesystem/pathIdentityKey";
import { MISSING_INPUT_STATE } from "../../../../../packages/unplugin/src/core/transform/validation/MISSING_INPUT_STATE";
import type { TtscWatchInput } from "../../../../../packages/unplugin/src/core/transform/watch/TtscWatchInput";
import { createSignalProject } from "../../internal/createSignalProject";
import { openSignalHost } from "../../internal/openSignalHost";

/**
 * Verifies the routing config of a folder runs no delivered module when it joins
 * the inputs with the first module of that folder.
 *
 * Which project a file belongs to is asked folder by folder, while a build
 * runs. Taken for a change, each new folder would run every module delivered so
 * far, and the next build all of them again.
 *
 * 1. Let the config of another folder join between two deliveries of one build:
 *    assert that no delivered module runs again.
 * 2. Take a generation that lacks the config: assert that every module it routed
 *    runs.
 *
 * @evidence contracts/testing.md#behavioral-verification The real bridge and signal files run over a temporary project. Every assertion reads the files a host would watch.
 * @evidence contracts/testing.md#independent-expectations A config that joins routed no module delivered before it, and one that is lost is no longer watched for those it routed.
 * @evidence contracts/testing.md#distinguishing-cases The same input joins and leaves. How two input lists are compared is the case of `test_differing_watch_inputs_name_what_moved`.
 * @evidence contracts/testing.md#execution-ownership One in-process unit with scripted timers; no process, bundler or native watch opens.
 */
export async function test_watch_bridge_runs_no_module_for_a_routing_config_that_joins(): Promise<void> {
  const project = createSignalProject();
  const host = openSignalHost(project, { modules: true, passes: true });
  const nearer = path.join(project.root, "src", "tsconfig.json");
  const config: TtscWatchInput = {
    evidence: {
      identity: pathIdentityKey(nearer, createHostPathIdentityContext()),
      missing: true,
      state: { codec: "host", hash: MISSING_INPUT_STATE },
      unavailable: "missing",
    },
    file: nearer,
    routes: true,
  };
  try {
    // 1. The config joins.
    host.begin();
    const { affected, inputs } = host.compile();
    const routed = {
      affected: (file: string, changed: ReadonlySet<string>): boolean =>
        changed.has(nearer) || affected(file, changed),
      inputs: [...inputs, config],
    };
    host.deliver("a.ts");
    project.moved();
    host.compile(routed);
    for (const name of ["b.ts", "c.ts"] as const) host.deliver(name);
    host.bridge.compiled(() => true);
    assert.deepEqual(project.moved(), [], "it routed no earlier module");
    assert.deepEqual(host.overdue(), [], "so no second build is due");

    // 2. A generation that lost it no longer watches it for the others.
    host.begin();
    host.deliver("a.ts");
    assert.deepEqual(project.moved(), ["b.ts", "c.ts"]);
  } finally {
    await host.bridge.close();
  }
}
