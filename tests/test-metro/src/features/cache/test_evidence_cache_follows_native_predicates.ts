import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import type { MetroCacheStore } from "../../../../../packages/metro/src/core/MetroCacheStore";
import { wrapCacheStores } from "../../../../../packages/metro/src/core/cacheStores";
import {
  WORKER_TRANSFORM_EVIDENCE_KEY,
  buildTransformEvidence,
} from "../../../../../packages/metro/src/core/transformEvidence";
import type { TtscWatchInput } from "../../../../../packages/unplugin/src/api";
import { pathIdentityKey } from "../../../../../packages/unplugin/src/core/transform/filesystem/pathIdentityKey";
import { TestProject } from "../../../../utils/src/TestProject";
import { FactPackFixture } from "../../internal/FactPackFixture";

/**
 * Verifies a stored result is reused only while each native read of its plugin
 * still answers the same, and that its record holds no environment value.
 *
 * A native plugin reads files that no import names. Only the evidence of a
 * result knows them, so a kind that is lost there serves a stale module.
 *
 * 1. Store one result per native kind, one that read a directory in two ways, and
 *    one that read an environment variable.
 * 2. Change a member, the bytes, the absence and the entry kind in turn. Require a
 *    miss of the results that read it and a hit of all others, then restore
 *    it.
 * 3. Open the entries in a new store, and search them for the value of the
 *    variable.
 * 4. Store a result whose predicates are no list, and require a miss.
 *
 * @evidence contracts/testing.md#behavioral-verification The real stores encode, pack and validate each result over real files.
 * @evidence contracts/testing.md#independent-expectations Digests are computed here from the documented framing of each kind and authored bytes, never taken from the code that captures them. Which results miss follows from the path each one names.
 * @evidence contracts/testing.md#distinguishing-cases The four kinds, two kinds of one path, created against missing, an entry that becomes a directory, a changed file against its entry kind, restoration, and a second store.
 * @evidence contracts/testing.md#execution-ownership One in-process unit owns its files and memory store. No compiler, Go build or Metro process starts.
 */
export async function test_evidence_cache_follows_native_predicates(): Promise<void> {
  const root = fs.realpathSync.native(TestProject.tmpdir("metro-native-"));
  const directory = path.join(root, "directory");
  const file = path.join(root, "raw");
  const optional = path.join(root, "optional");
  const entry = path.join(root, "entry");
  TestProject.writeFiles(root, {
    "directory/member": "member",
    entry: "entry",
    raw: "original",
  });
  const sha = (text: string): string =>
    createHash("sha256").update(text).digest("hex");
  const input = (
    target: string,
    predicates: Record<string, string>,
  ): TtscWatchInput => {
    const exists = fs.existsSync(target);
    return {
      file: target,
      evidence: {
        identity: pathIdentityKey(target),
        missing: !exists,
        state: {
          codec: "predicates",
          observation: {
            nativePredicates: Object.entries(predicates).map(
              ([kind, framed]) => ({
                digest: sha(framed),
                identityStable: true,
                kind: kind as "directory" | "entry" | "file" | "optional-file",
                realpath: exists ? target : null,
                scope: "cache" as const,
                version: 1 as const,
              }),
            ),
          },
        },
      },
    };
  };
  const results: Record<string, TtscWatchInput[]> = {
    directory: [input(directory, { directory: "member\0file\0" })],
    entry: [input(entry, { entry: "file\0" })],
    file: [input(file, { file: "original" })],
    fileEntry: [input(file, { entry: "file\0" })],
    optional: [input(optional, { "optional-file": "missing\0" })],
    union: [
      input(directory, { directory: "member\0file\0", entry: "directory\0" }),
    ],
    variable: [],
  };
  const secret = "a-value-that-no-record-may-hold";
  const variables = { TTSC_METRO_SECRET: secret };
  const raw = FactPackFixture.createMemoryStore();
  const open = (): MetroCacheStore =>
    (
      wrapCacheStores(
        [raw],
        root,
        undefined,
        undefined,
        variables,
      ) as MetroCacheStore[]
    )[0]!;
  const store = open();
  for (const [name, inputs] of Object.entries(results))
    await store.set(Buffer.from(name), {
      [WORKER_TRANSFORM_EVIDENCE_KEY]: buildTransformEvidence(
        inputs,
        name === "variable" ? variables : undefined,
      ),
    });
  const hits = async (from: MetroCacheStore): Promise<string[]> => {
    const names: string[] = [];
    for (const name of Object.keys(results))
      if ((await from.get(Buffer.from(name))) !== null) names.push(name);
    return names;
  };
  const all = Object.keys(results);
  assert.deepEqual(await hits(store), all);

  const added = path.join(directory, "new-member");
  for (const { change, missed, name, restore } of [
    {
      name: "a directory gains a member",
      change: () => fs.writeFileSync(added, "member"),
      missed: ["directory", "union"],
      restore: () => fs.rmSync(added),
    },
    {
      name: "a file has other bytes",
      change: () => fs.writeFileSync(file, "changed!"),
      missed: ["file"],
      restore: () => fs.writeFileSync(file, "original"),
    },
    {
      name: "an optional file appears",
      change: () => fs.writeFileSync(optional, "present"),
      missed: ["optional"],
      restore: () => fs.rmSync(optional),
    },
    {
      name: "a file becomes a directory",
      change: () => {
        fs.rmSync(entry);
        fs.mkdirSync(entry);
      },
      missed: ["entry"],
      restore: () => {
        fs.rmdirSync(entry);
        fs.writeFileSync(entry, "entry");
      },
    },
  ]) {
    change();
    assert.deepEqual(
      await hits(store),
      all.filter((result) => !missed.includes(result)),
      name,
    );
    restore();
    assert.deepEqual(await hits(store), all, `${name}, and is restored`);
  }

  assert.deepEqual(await hits(open()), all, "a later start reads the entries");
  assert.equal(
    [...raw.entries.values()].some((text) => text.includes(secret)),
    false,
    "a record names a variable and holds only a digest of its value",
  );

  const damaged = Buffer.from("damaged");
  const [intact] = results.file!;
  await store.set(damaged, {
    [WORKER_TRANSFORM_EVIDENCE_KEY]: buildTransformEvidence(
      [
        {
          file,
          evidence: {
            ...intact!.evidence!,
            state: {
              codec: "predicates",
              observation: { nativePredicates: {} },
            },
          },
        } as unknown as TtscWatchInput,
      ],
      undefined,
    ),
  });
  assert.equal(await store.get(damaged), null, "a comparison that fails");
}
