import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { PluginCacheRecord } from "../../../../../packages/ttsc/src/plugin/internal/PluginCacheRecord";
import type { IPluginSourceListing } from "../../../../../packages/ttsc/src/plugin/internal/source/IPluginSourceListing";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { pluginSourceDirectoryEvidence } from "../../../../../packages/ttsc/src/plugin/internal/source/pluginSourceDirectoryEvidence";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies `PluginContentIdentities.digest` skips the post-read observation
 * when the pre-read observation was already unseparable or absent, and still
 * brackets separable reads for publication.
 *
 * On a multi-volume layout where a source tree or SDK has no clock reference,
 * `before.separable` is already false before `read()` runs, so no record can be
 * published. Repeating `observe()` after `read()` walked the entire tree a
 * second time only to discard the result.
 *
 * 1. Run `digest` with an unseparable `before` observation and with an `undefined`
 *    `before` observation; assert `observe` runs once, `read` runs once, and
 *    nothing is recorded.
 * 2. Run `digest` with a stable separable observation; assert `observe` runs twice
 *    (before and after `read`), then a second call reuses the record with one
 *    `observe` and zero `read` calls. Delete the record: the store still
 *    answers from its one reading of it, and reads a moved subject anew.
 * 3. Run `digest` with a separable observation whose signature moves during
 *    `read`; assert `observe` runs twice and nothing is recorded.
 * 4. Follow the listing a record hands to its observations, also a damaged one.
 *    Ask for populations that hold the store, and judge authored file and
 *    directory stamps against authored references.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls PluginContentIdentities.digest with a real opened store and counting observe/read callbacks, checking callback counts, returned digests and whether a record is subsequently reused.
 * @evidence contracts/testing.md#independent-expectations Literal digest strings and exact observe/read counts follow the before/after publication contract directly, independent of implementation internals.
 * @evidence contracts/testing.md#distinguishing-cases Unseparable and absent pre-read observations contrast with stable separable publication, warm record reuse and moving-signature refusal; a borrowed against a walked listing, a covering against a pruned store root, and one stamp per row that has not ended. Filesystem-level sourceDirectory and GOROOT observations remain in their own units.
 * @evidence contracts/testing.md#execution-ownership Discovered unit calls PluginContentIdentities.open and digest directly over an owned TestProject temporary cache root; no Go process, compiler or host runs.
 */
export function test_plugincontentidentities_skips_post_read_observe_when_unseparable(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-content-identities-unseparable-"),
  );
  const cache = path.join(root, "cache");
  const subject = path.join(root, "subject");
  const store = PluginContentIdentities.open({
    projectRoot: root,
    cacheDir: cache,
    env: {},
  });
  assert.ok(store, "a cache root outside the subject opens a store");

  const failures: unknown[] = [];
  const verify = (name: string, run: () => void): void => {
    try {
      run();
    } catch (cause) {
      failures.push(new Error(name, { cause }));
    }
  };

  verify("unseparable pre-read skips post-read observe", () => {
    let observes = 0;
    let reads = 0;
    const result = PluginContentIdentities.digest(
      store,
      "unseparable-kind",
      subject,
      () => {
        observes += 1;
        return { separable: false, signature: "sig-unseparable" };
      },
      () => {
        reads += 1;
        return "digest-unseparable";
      },
    );
    assert.equal(result, "digest-unseparable");
    assert.equal(reads, 1);
    assert.equal(
      observes,
      1,
      "an unseparable before observation cannot publish, so after observe must not run",
    );
  });

  verify("absent pre-read skips post-read observe", () => {
    let observes = 0;
    let reads = 0;
    const result = PluginContentIdentities.digest(
      store,
      "absent-kind",
      subject,
      () => {
        observes += 1;
        return undefined;
      },
      () => {
        reads += 1;
        return "digest-absent";
      },
    );
    assert.equal(result, "digest-absent");
    assert.equal(reads, 1);
    assert.equal(
      observes,
      1,
      "an absent before observation cannot publish, so after observe must not run",
    );
  });

  verify(
    "stable separable read brackets observe and reuses on next call",
    () => {
      let observes = 0;
      let reads = 0;
      const first = PluginContentIdentities.digest(
        store,
        "separable-kind",
        subject,
        () => {
          observes += 1;
          return { separable: true, signature: "sig-stable" };
        },
        () => {
          reads += 1;
          return "digest-stable";
        },
      );
      assert.equal(first, "digest-stable");
      assert.equal(reads, 1);
      assert.equal(
        observes,
        2,
        "a separable miss must observe before and after read to publish",
      );

      observes = 0;
      reads = 0;
      const second = PluginContentIdentities.digest(
        store,
        "separable-kind",
        subject,
        () => {
          observes += 1;
          return { separable: true, signature: "sig-stable" };
        },
        () => {
          reads += 1;
          return "digest-unexpected";
        },
      );
      assert.equal(second, "digest-stable");
      assert.equal(observes, 1);
      assert.equal(reads, 0);

      // The store read that record once (samchon/ttsc#2525), so losing the file
      // changes nothing until the subject itself moves.
      fs.rmSync(
        PluginContentIdentities.recordLocation(
          store,
          "separable-kind",
          subject,
        ),
      );
      const ask = (signature: string, separable = true): string =>
        PluginContentIdentities.digest(
          store,
          "separable-kind",
          subject,
          () => {
            observes += 1;
            return { separable, signature };
          },
          () => `digest-of-${signature}`,
        );
      observes = 0;
      assert.equal(ask("sig-stable"), "digest-stable");
      assert.equal(observes, 1);
      assert.equal(ask("sig-stable", false), "digest-of-sig-stable");
      assert.equal(ask("sig-other"), "digest-of-sig-other");
      // Another process may have recorded what this one sees next.
      assert.equal(ask("sig-other"), "digest-of-sig-other");
      assert.equal(ask("sig-stable"), "digest-of-sig-stable");
    },
  );

  verify(
    "separable read whose signature moves still brackets and refuses publication",
    () => {
      let observes = 0;
      let reads = 0;
      const first = PluginContentIdentities.digest(
        store,
        "moving-kind",
        subject,
        () => {
          observes += 1;
          return {
            separable: true,
            signature: observes === 1 ? "sig-before" : "sig-after",
          };
        },
        () => {
          reads += 1;
          return "digest-moving-1";
        },
      );
      assert.equal(first, "digest-moving-1");
      assert.equal(reads, 1);
      assert.equal(observes, 2);

      reads = 0;
      const second = PluginContentIdentities.digest(
        store,
        "moving-kind",
        subject,
        () => ({ separable: true, signature: "sig-after" }),
        () => {
          reads += 1;
          return "digest-moving-2";
        },
      );
      assert.equal(second, "digest-moving-2");
      assert.equal(reads, 1, "a moving read must not have published a record");
    },
  );

  verify("a listing from disk supplies only one side of a publication", () => {
    const listing = (file: string): IPluginSourceListing => ({
      directories: [["", "stamp"]],
      files: [file],
    });
    /** The listing each observation of one request was handed. */
    const ask = (signature: string, walked?: IPluginSourceListing) => {
      const handed: (string | undefined)[] = [];
      const value = PluginContentIdentities.digest(
        store,
        "listed-kind",
        subject,
        (_, held) => {
          handed.push(held?.files[0]);
          return { listing: walked ?? held, separable: true, signature };
        },
        () => `digest-of-${signature}`,
      );
      assert.equal(value, `digest-of-${signature}`);
      return handed;
    };
    assert.deepEqual(ask("one", listing("first")), [undefined, "first"]);
    assert.deepEqual(ask("one"), ["first"], "a hit replays the record");
    assert.deepEqual(ask("two"), ["first", undefined], "a miss walks again");
    assert.deepEqual(ask("two", listing("second")), [undefined]);
    assert.deepEqual(ask("two"), ["second"], "a hit keeps the walked listing");
    assert.deepEqual(ask("three", listing("third")), ["second", "third"]);
    const file = PluginContentIdentities.recordLocation(
      store,
      "listed-kind",
      subject,
    );
    const whole = PluginCacheRecord.read(file) as object;
    for (const other of [
      { subject: path.join(root, "other") },
      { kind: "another-kind" },
      { version: store.version + "-other" },
    ]) {
      fs.writeFileSync(
        file,
        PluginCacheRecord.encode(file, { ...whole, ...other }),
      );
      assert.deepEqual(
        ask("three"),
        [undefined, undefined],
        "another population must not supply a listing",
      );
    }
    for (const damaged of [
      7,
      { directories: [["", 1]], files: [] },
      { directories: [["", "stamp", ""]], files: [] },
      { directories: [["", "stamp"]], files: [1] },
      { directories: [["", "stamp"]] },
    ]) {
      fs.writeFileSync(
        file,
        PluginCacheRecord.encode(file, { ...whole, listing: damaged }),
      );
      assert.deepEqual(
        ask("three"),
        [undefined, undefined],
        JSON.stringify(damaged),
      );
    }
  });

  verify("a population that holds the store is never recorded", () => {
    /** The observations two requests for one subject made. */
    const observations = (
      records: PluginContentIdentities.Store,
      population: string,
    ): number => {
      let observes = 0;
      for (const value of ["first", "second"])
        PluginContentIdentities.digest(
          records,
          "covering-kind",
          population,
          () => {
            observes += 1;
            return { separable: true, signature: "sig-stable" };
          },
          () => value,
        );
      return observes;
    };
    assert.equal(observations(store, root), 0);
    assert.equal(observations(store, subject), 3);
    // The walk prunes this directory, so writing there changes no population.
    const pruned = PluginContentIdentities.open({
      projectRoot: root,
      cacheDir: path.join(root, "node_modules", "cache"),
      env: {},
    });
    assert.ok(pruned);
    assert.equal(observations(pruned, root), 3);

    assert.equal(PluginContentIdentities.outside(undefined, []), undefined);
    assert.equal(PluginContentIdentities.outside(store, []), store);
    assert.equal(PluginContentIdentities.outside(store, [subject]), store);
    assert.equal(
      PluginContentIdentities.outside(store, [subject, root]),
      undefined,
    );
    assert.equal(PluginContentIdentities.outside(pruned, [root]), pruned);
  });

  verify("a file is separable only when both of its ticks ended", () => {
    const observed = (mtimeNs: bigint, ctimeNs: bigint, file = true) =>
      PluginContentIdentities.statObservation(new Map([[1n, 100n]]), {
        ctimeNs,
        dev: 1n,
        ino: 2n,
        isFile: () => file,
        mode: 3n,
        mtimeNs,
        size: 4n,
      } as fs.BigIntStats);
    assert.deepEqual(observed(98n, 99n), {
      separable: true,
      signature: "1:2:3:4:98:99",
    });
    assert.equal(observed(98n, 100n)?.separable, false);
    assert.equal(observed(100n, 99n)?.separable, false);
    assert.equal(observed(98n, 99n, false), undefined);
  });

  verify("a directory witnesses its entries only where its stamps do", () => {
    const stats = (change: object = {}): fs.BigIntStats =>
      ({
        ctimeNs: 99n,
        dev: 1n,
        ino: 2n,
        isDirectory: () => true,
        isSymbolicLink: () => false,
        mode: 3n,
        mtimeNs: 98n,
        nlink: 4n,
        ...change,
      }) as fs.BigIntStats;
    const link = { isDirectory: () => false, isSymbolicLink: () => true };
    const file = { isDirectory: () => false };
    const refused = (): never => {
      throw new Error("unreadable");
    };
    const evidence = (
      entry: object | undefined,
      target: object | undefined,
      listings: ReadonlySet<bigint> = new Set([1n]),
    ) =>
      pluginSourceDirectoryEvidence(
        subject,
        new Map([
          [1n, 100n],
          [5n, 100n],
        ]),
        listings,
        {
          lstat: () => (entry === undefined ? refused() : stats(entry)),
          statBigInt: () => (target === undefined ? refused() : stats(target)),
        },
      );
    const own = "1:2:3:4:98:99";
    assert.equal(evidence({}, undefined), own, "no link, no second reading");
    assert.equal(evidence(link, { ino: 7n }), `${own}>1:7:3:4:98:99`);
    for (const [name, value] of [
      ["no device moves its directories", evidence({}, undefined, new Set())],
      ["this device does not", evidence({ dev: 5n }, undefined)],
      ["it has no reference", evidence({ dev: 6n }, undefined, new Set([6n]))],
      ["its modification tick runs", evidence({ mtimeNs: 100n }, undefined)],
      ["its change tick runs", evidence({ ctimeNs: 100n }, undefined)],
      ["it is a file", evidence(file, undefined)],
      ["it cannot be read", evidence(undefined, undefined)],
      ["its target is a file", evidence(link, file)],
      ["its target's tick runs", evidence(link, { ctimeNs: 100n })],
      ["its target is elsewhere", evidence(link, { dev: 5n })],
      ["its target cannot be read", evidence(link, undefined)],
    ] as const)
      assert.equal(value, undefined, name);
  });

  if (failures.length !== 0)
    throw new AggregateError(
      failures,
      "PluginContentIdentities.digest observation bracketing failed",
    );
}
