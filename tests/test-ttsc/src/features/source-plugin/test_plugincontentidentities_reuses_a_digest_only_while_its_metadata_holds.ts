import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { PluginCacheRecord } from "../../../../../packages/ttsc/src/plugin/internal/PluginCacheRecord";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { pluginSourceDigest } from "../../../../../packages/ttsc/src/plugin/internal/source/pluginSourceDigest";
import { TestProject } from "../../../../utils/src/TestProject";
import { nextFilesystemTick } from "../../../../utils/src/internal/nextFilesystemTick";

/**
 * Verifies a recorded source digest stands for the bytes only while their
 * metadata holds and every stamp is separable from a freshly minted reference.
 *
 * Every launch is a new process, so the record store is what spares a warm load
 * from reading every plugin source byte (#1722). A record that outlived an edit
 * would key a binary on stale sources, so each way content can change must
 * reread. A checksummed record with an authored digest distinguishes reuse from
 * a fresh reading.
 *
 * 1. Record a module's digest, corrupt it, and reopen the store as a new process
 *    would; unchanged separable metadata must return the record. Rewrite
 *    identical bytes, edit, add, rename and remove files; each must read the
 *    content again and match an independent digest.
 * 2. Give a file a stamp the reference cannot separate; the record must be neither
 *    trusted nor rewritten. The change stamp counts too, since a copy keeps the
 *    modification stamp of its source (samchon/ttsc#2917).
 * 3. Hand the store a second reference for another device; it must ask for it only
 *    when a proof needs one, once per store, and keep its own reference.
 *
 * @evidence contracts/testing.md#behavioral-verification PluginContentIdentities.open, sourceDirectory and separable run against a real module directory and a real cache root; the observable result is the returned digest, the record file on disk and the requests for a second reference.
 * @evidence contracts/testing.md#independent-expectations Direct pluginSourceDigest calls are the oracle for fresh readings and the corrupted literal for a reused record. Authored devices and stamps of the second reference decide which proofs separate.
 * @evidence contracts/testing.md#distinguishing-cases Unchanged separable metadata reuses; identical-byte rewrite, content edit, addition, rename and deletion reread; an unseparable stamp neither reuses nor records, and a reference between an old modification and a new change separates nothing; opening and same-device proofs ask for no second reference, while cross-device proofs, listings and an explicit request each ask once per store. Where those references are minted belongs to test_each_device_without_a_reference_mints_one. Executable and GOROOT records share digest and are covered by their own units and the E2E warm-load budget.
 * @evidence contracts/testing.md#execution-ownership The unit calls the source operations over a copied package fixture and passes the second reference in; no filesystem operation is replaced and nothing starts.
 */
export function test_plugincontentidentities_reuses_a_digest_only_while_its_metadata_holds(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-content-identities-"),
  );
  const module = path.join(root, "plugin");
  const cache = path.join(root, "cache");
  TestProject.copyDirectory(
    path.join(
      TestProject.WORKSPACE_ROOT,
      "packages",
      "ttsc",
      "test",
      "fixtures",
      "unit",
      "plugincontentidentities_reuses_a_digest_only_while_its_metadata_holds",
      "inputs-1",
    ),
    root,
  );
  for (const parts of [["main.go"], ["internal", "mark", "mark.go"]]) {
    const file = path.join(module, ...parts);
    fs.renameSync(`${file}.txt`, file);
  }
  const settle = (): void => {
    const past = new Date(Date.now() - 3_600_000);
    for (const file of listFiles(module)) fs.utimesSync(file, past, past);
    nextFilesystemTick();
  };
  const open = (
    temporary?: typeof PluginContentIdentities.temporaryReference,
  ): PluginContentIdentities.Store => {
    const store = PluginContentIdentities.open(
      { projectRoot: root, cacheDir: cache, env: {} },
      temporary,
    );
    assert.ok(store, "a cache outside the sources opens a store");
    return store;
  };
  const record = (): string => {
    const directory = path.join(cache, "identities");
    const entries = fs
      .readdirSync(directory)
      .filter((name) => name.endsWith(".json"));
    assert.equal(entries.length, 1, "one directory, one record");
    return path.join(directory, entries[0]!);
  };
  // The corrupted value can already be in place: a reused record is never
  // rewritten, so the step after a reuse finds the previous corruption.
  const corrupted = "0".repeat(64);
  assert.notEqual(pluginSourceDigest(module), corrupted);
  const corrupt = (): string => {
    const file = record();
    const entry = PluginCacheRecord.read(file) as { digest: string };
    entry.digest = corrupted;
    fs.writeFileSync(file, PluginCacheRecord.encode(file, entry));
    return corrupted;
  };
  const failures: unknown[] = [];
  const verify = (name: string, run: () => void): void => {
    try {
      run();
    } catch (cause) {
      failures.push(new Error(name, { cause }));
    }
  };

  settle();
  verify("a cold reading records the content digest", () => {
    assert.equal(
      PluginContentIdentities.sourceDirectory(open(), module),
      pluginSourceDigest(module),
    );
    assert.ok(fs.existsSync(record()));
  });
  verify("unchanged separable metadata returns the record", () => {
    const corrupted = corrupt();
    assert.equal(
      PluginContentIdentities.sourceDirectory(open(), module),
      corrupted,
    );
  });

  const main = path.join(module, "main.go");
  const mark = path.join(module, "internal", "mark", "mark.go");
  const added = path.join(module, "internal", "mark", "added.go");
  const renamed = path.join(module, "internal", "mark", "renamed.go");
  for (const [name, mutate] of [
    [
      "identical bytes rewritten",
      () => fs.writeFileSync(main, fs.readFileSync(main)),
    ],
    [
      "content edited",
      () => fs.writeFileSync(mark, 'package mark\n\nconst Marker = "bravo"\n'),
    ],
    ["file added", () => fs.writeFileSync(added, "package mark\n")],
    ["file renamed", () => fs.renameSync(added, renamed)],
    ["file removed", () => fs.unlinkSync(renamed)],
  ] as const) {
    verify(name, () => {
      corrupt();
      mutate();
      settle();
      assert.equal(
        PluginContentIdentities.sourceDirectory(open(), module),
        pluginSourceDigest(module),
        `${name} must read the content again`,
      );
    });
  }

  verify("an unseparable stamp is neither trusted nor recorded", () => {
    corrupt();
    const future = new Date(Date.now() + 3_600_000);
    fs.utimesSync(mark, future, future);
    const before = fs.readFileSync(record(), "utf8");
    assert.equal(
      PluginContentIdentities.sourceDirectory(open(), module),
      pluginSourceDigest(module),
    );
    assert.equal(fs.readFileSync(record(), "utf8"), before);
  });
  verify("an old modification stamp does not hide a write of this tick", () => {
    settle();
    const { ctimeNs, dev, mtimeNs } = fs.lstatSync(main, { bigint: true });
    assert.ok(mtimeNs < ctimeNs);
    for (const [minted, separable] of [
      [mtimeNs + 1n, false],
      [ctimeNs, false],
      [ctimeNs + 1n, true],
    ] as const)
      assert.equal(
        PluginContentIdentities.sourceEvidence(new Map([[dev, minted]]))(main)
          ?.separable,
        separable,
        `reference ${minted - ctimeNs} after the change`,
      );
  });

  const device = fs.lstatSync(cache, { bigint: true }).dev;
  verify("a second reference is asked for once and only when needed", () => {
    const foreign = device + 1n;
    const stats = (dev: bigint, stamp: bigint): fs.BigIntStats =>
      ({ dev, mtimeNs: stamp, ctimeNs: stamp }) as fs.BigIntStats;
    /** A store whose second reference is authored, and the requests for it. */
    const observed = () => {
      const requests: [string, bigint[]][] = [];
      const store = open((projectRoot, owned) => {
        requests.push([projectRoot, [...owned.keys()]]);
        return {
          references: new Map([
            [device, 1n],
            [foreign, 100n],
          ]),
          listings: new Set([foreign]),
        };
      });
      return { requests, store };
    };
    const once: [string, bigint[]][] = [[root, [device]]];

    const lazy = observed();
    const own = lazy.store.references.get(device);
    assert.ok(own !== undefined && own > 1n, "the cache root has a reference");
    PluginContentIdentities.sourceDirectory(lazy.store, module);
    lazy.store.listings.has(device);
    assert.deepEqual(
      lazy.requests,
      [],
      "the cache's own device needs no other",
    );
    for (const [dev, stamp, separable] of [
      [foreign, 99n, true],
      [foreign, 100n, false],
      [device + 2n, 0n, false],
    ] as const)
      assert.equal(
        PluginContentIdentities.separable(
          lazy.store.references,
          stats(dev, stamp),
        ),
        separable,
        `device +${dev - device}, stamp ${stamp}`,
      );
    assert.equal(lazy.store.listings.has(foreign), true);
    assert.deepEqual(lazy.requests, once);
    assert.equal(
      lazy.store.references.get(device),
      own,
      "the second reference never replaces the store's own",
    );

    const listed = observed();
    assert.equal(listed.store.listings.has(foreign), true);
    assert.deepEqual(listed.requests, once);

    const forced = observed();
    PluginContentIdentities.ensureTemporaryReference(forced.store);
    PluginContentIdentities.ensureTemporaryReference(forced.store);
    assert.equal(forced.store.references.has(foreign), true);
    assert.deepEqual(forced.requests, once);
  });

  if (failures.length !== 0)
    throw new AggregateError(failures, "content identity matrix failed");
}

function listFiles(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const location = path.join(directory, entry.name);
    return entry.isDirectory() ? listFiles(location) : [location];
  });
}
