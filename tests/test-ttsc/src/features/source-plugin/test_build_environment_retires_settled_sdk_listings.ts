import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import type { Worker } from "node:worker_threads";

import { PluginBuildEnvironmentReadings } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentReadings";
import { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentWitness";
import { TestProject } from "../../../../utils/src/TestProject";
import { nextFilesystemTick } from "../../../../utils/src/internal/nextFilesystemTick";
import { AuthoredGoTool } from "../../internal/AuthoredGoTool";

/**
 * Verifies a resident plugin stops listing settled SDK folders (#3400).
 *
 * 1. Publish a folder stamp and a worker listing of the same folder.
 * 2. Count the native queries needed by both readings after publication.
 * 3. Repeat without proof of directory changes and on a shared clock tick.
 * 4. Check synchronous promotion and refuse a stale worker listing.
 *
 * @evidence contracts/testing.md#behavioral-verification Real SDK entries reach the process cache through an authored worker and the synchronous Go reader. The batch validator counts its native queries.
 * @evidence contracts/testing.md#independent-expectations One shared stamp needs one query. A listing and a separate stamp need two. Only the device clock evidence and worker responses are supplied.
 * @evidence contracts/testing.md#distinguishing-cases Covers settled, same-tick and unproved directories, unchanged warm reads and a new entry hidden by matching metadata. The directory stamp unit covers persistence.
 * @evidence contracts/testing.md#execution-ownership One discovered unit uses a temporary SDK and answers worker messages and Go commands in process.
 */
export async function test_build_environment_retires_settled_sdk_listings(): Promise<void> {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-listings-"));
  const go = new AuthoredGoTool(path.join(root, "sdk"));
  const folder = path.join(go.sdk, "src", "runtime");
  const scope = {
    cwd: () => root,
    env: { GOENV: "off", GOTOOLCHAIN: "local", TTSC_GO_BINARY: go.binary },
  };
  const { dev, ctimeNs } = fs.statSync(folder, { bigint: true });
  const references = new Map([[dev, nextFilesystemTick(root)]]);
  const listings = new Set([dev]);
  const settled = { references, listings };
  const stamp = () => {
    const record = new Map<string, string>();
    PluginBuildEnvironmentWitness.add(record, folder);
    return record;
  };
  const capture = () => {
    const record = new Map<string, string>();
    PluginBuildEnvironmentWitness.sdkEntries(folder, record);
    return record;
  };
  const { cached, cachedAll, prepare, read } = PluginBuildEnvironmentReadings;
  let probes = 0;
  let reply: PluginBuildEnvironmentReadings.Reading;
  const worker = Object.assign(new EventEmitter(), {
    ref() {},
    unref() {},
    postMessage(): void {
      worker.emit("message", reply);
    },
  });
  const publish = (
    name: string,
    witness: Map<string, string>,
    evidence = settled,
  ) => {
    reply = { environment: name, witness };
    return prepare(
      name,
      true,
      undefined,
      scope,
      () => worker as unknown as Worker,
      () => {
        ++probes;
        return evidence;
      },
    );
  };
  const queries = (names: string[]) => {
    const before = PluginBuildEnvironmentWitness.observations();
    const values = cachedAll(names, scope);
    for (const name of names) assert.ok(values.get(name));
    return PluginBuildEnvironmentWitness.observations() - before;
  };
  try {
    await publish("stamp", stamp());
    await publish("settled", capture());
    for (let i = 0; i < 2; i++)
      assert.equal(
        queries(["stamp", "settled"]),
        1,
        "warm proof enumerated a settled SDK directory",
      );
    assert.equal(probes, 1, "warm checks minted a new probe");
    await publish("unproved", capture(), {
      references,
      listings: new Set(),
    });
    await publish("open", capture(), {
      references: new Map([[dev, ctimeNs]]),
      listings,
    });
    for (const name of ["unproved", "open"])
      assert.equal(queries(["stamp", name]), 2);

    const sync = go.run(() =>
      read(root, true, undefined, scope, () => {
        ++probes;
        return settled;
      }),
    );
    assert.equal(cached(root, scope), sync);
    assert.equal(queries([root, "stamp"]), queries([root]));
    assert.equal(probes, 4, "files and folders need only one shared clock");

    const stale = capture();
    fs.writeFileSync(path.join(folder, "added.go"), "package runtime\n");
    assert.equal(cached("settled", scope), undefined);
    // Preserve the old names but align the stamp to represent a coarse clock.
    const current = stamp().get(folder)!;
    for (const [key, signature] of stale)
      stale.set(key, current + signature.slice(signature.indexOf("\0")));
    await assert.rejects(
      publish("stale", stale, {
        references: new Map([[dev, nextFilesystemTick(root)]]),
        listings,
      }),
      /could not be qualified/,
    );
    assert.equal(cached("stale", scope), undefined);
  } finally {
    worker.emit("exit", 0);
  }
}
