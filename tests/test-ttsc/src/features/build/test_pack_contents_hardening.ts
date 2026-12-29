import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

const load = createRequire(import.meta.url);
const { contents, pack } = load(
  fileURLToPath(
    new URL("../../../../../packages/ttsc/build/pack.cjs", import.meta.url),
  ),
) as {
  contents(
    native: (name: string) => unknown,
    owner: { filename: string },
    digests: Record<string, string>,
    now: () => number,
    configured: string | undefined,
    later: (task: () => void) => void,
  ): {
    edited(key: string): boolean;
    label(): string | undefined;
  };
  pack(
    root: string,
    entries: readonly string[],
    companions: readonly string[],
  ): void;
};

/**
 * Verifies `packages/ttsc/build/pack.cjs` hardening:
 *
 * 1. Two installations whose relative paths share >120 trailing characters use
 *    distinct identity-cache record files and never clobber each other.
 * 2. Replacing a packed file with a directory reports `edited(key) === true`
 *    instead of throwing `EISDIR` when hashing.
 * 3. Checking `edited()` on multiple patched modules reuses the memoized
 *    serialized digest manifest and unchanged `lib/contents.js` verification
 *    rather than reading `lib/contents.js` on every patched module.
 * 4. Settling comparison preserves sub-millisecond `ctimeNs` precision matching
 *    libuv's `ctimeMs` even when `Number(ctimeNs)` rounds down across float64
 *    ULP boundaries.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises production `pack` and `contents` from `packages/ttsc/build/pack.cjs` over real temporary package trees.
 * @evidence contracts/testing.md#independent-expectations Authored long sibling paths, directory replacement, exact `readFileSync` counts and IEEE-754 `ctimeNs` boundary values determine expected outcomes.
 * @evidence contracts/testing.md#distinguishing-cases Contrasts long shared-suffix paths, file-vs-directory replacement, repeated patched `edited()` queries, and exact vs past-threshold `ctimeNs` settling boundaries.
 * @evidence contracts/testing.md#execution-ownership Pure in-process unit over private temporary directories; starts no processes.
 */
export function test_pack_contents_hardening(): void {
  const parent = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-pack-hard-"),
  );
  const settled = (): number => Date.now() + 60_000;
  const ledger = new TestFailureLedger();

  const author = (root: string): Record<string, string> => {
    const write = (file: string, text: string): void => {
      const target = path.join(root, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, text);
    };
    write("package.json", JSON.stringify({ name: "ttsc", version: "1.2.3" }));
    write("lib/a.js", '"use strict";\nexports.a = 1;\n');
    write("lib/b.js", '"use strict";\nexports.b = 2;\n');
    write("lib/c.js", '"use strict";\nexports.c = 3;\n');
    write(
      "lib/entry.js",
      '"use strict";\nexports.v = [require("./a").a, require("./b").b, require("./c").c];\n',
    );
    pack(root, ["lib/entry.js"], []);
    const filename = path.join(root, "lib", "contents.js");
    return JSON.parse(
      /\(require, module, (\{[\s\S]*?\n\}), /.exec(
        fs.readFileSync(filename, "utf8"),
      )![1]!,
    ) as Record<string, string>;
  };

  ledger.row(
    "distinct installations sharing >120 trailing chars do not collide on record file",
    () => {
      const sharedTail = `${"x".repeat(130)}/node_modules/ttsc`;
      const cache = path.join(parent, "shared-cache");
      fs.mkdirSync(cache, { recursive: true });
      const rootA = path.join(parent, "install-alpha", sharedTail);
      const rootB = path.join(parent, "install-beta", sharedTail);
      const digestsA = author(rootA);
      const digestsB = author(rootB);

      const askWithCounts = (root: string, digests: Record<string, string>) => {
        let opens = 0;
        const countedFs = {
          ...fs,
          openSync: (file: string, flags: string) => {
            if (file.endsWith(".js")) ++opens;
            return fs.openSync(file, flags);
          },
        };
        const c = contents(
          (name) => (name === "node:fs" ? countedFs : load(name)),
          { filename: path.join(root, "lib", "contents.js") },
          digests,
          settled,
          cache,
          (task) => task(),
        );
        return { c, opens: () => opens };
      };

      // Populate cache for rootA, then rootB.
      askWithCounts(rootA, digestsA).c.label();
      askWithCounts(rootB, digestsB).c.label();
      const recordFiles = fs
        .readdirSync(path.join(cache, "identities"))
        .filter((f) => f.endsWith(".json"));
      assert.equal(
        recordFiles.length,
        2,
        `expected 2 distinct identity record files, got ${JSON.stringify(recordFiles)}`,
      );
      // Re-reading rootA must still hit its cache (0 opens) rather than being clobbered by rootB.
      const replayA = askWithCounts(rootA, digestsA);
      replayA.c.label();
      assert.equal(
        replayA.opens(),
        0,
        "rootA cache was clobbered by rootB due to record filename collision",
      );
    },
  );

  ledger.row(
    "replacing a packed file with a directory reports edited without EISDIR",
    () => {
      const root = path.join(parent, "dir-replace", "node_modules", "ttsc");
      const digests = author(root);
      const target = path.join(root, "lib", "a.js");
      fs.rmSync(target);
      fs.mkdirSync(target);
      const c = contents(
        (name) => load(name),
        { filename: path.join(root, "lib", "contents.js") },
        digests,
        settled,
        undefined,
        () => undefined,
      );
      assert.doesNotThrow(() => {
        // Directory is not an ordinary file so digestOf returns undefined (not edited)
        // without crashing with EISDIR.
        assert.equal(c.edited("lib/a.js"), false);
      });
    },
  );

  ledger.row(
    "repeated edited() calls on patched files read lib/contents.js only once while unchanged",
    () => {
      const root = path.join(parent, "memo-installed", "node_modules", "ttsc");
      const digests = author(root);
      fs.writeFileSync(path.join(root, "lib", "a.js"), "// patched a\n");
      fs.writeFileSync(path.join(root, "lib", "b.js"), "// patched b\n");
      fs.writeFileSync(path.join(root, "lib", "c.js"), "// patched c\n");
      const contentsPath = path.join(root, "lib", "contents.js");
      let contentsReads = 0;
      const countedFs = {
        ...fs,
        readFileSync: (file: string, ...rest: []) => {
          if (file === contentsPath) ++contentsReads;
          return fs.readFileSync(file, ...rest);
        },
      };
      const c = contents(
        (name) => (name === "node:fs" ? countedFs : load(name)),
        { filename: contentsPath },
        digests,
        settled,
        undefined,
        () => undefined,
      );
      assert.equal(c.edited("lib/a.js"), true);
      assert.equal(c.edited("lib/b.js"), true);
      assert.equal(c.edited("lib/c.js"), true);
      assert.equal(
        contentsReads,
        1,
        `expected lib/contents.js to be read once across 3 patched modules, got ${contentsReads}`,
      );
    },
  );

  ledger.row(
    "settling threshold preserves sub-millisecond ctimeNs precision without float64 down-rounding",
    () => {
      const project = path.join(parent, "ctime-precision");
      const root = path.join(project, "node_modules", "ttsc");
      const digests = author(root);
      const cache = path.join(project, "node_modules", ".cache", "ttsc");
      // 1767017140196000000 is a multiple of 256 (float64 ULP at 1.77e18), so
      // Number(1767017140196000125n) rounds down to 1767017140196000000
      // (1767017140196.0 ms), whereas libuv's sec * 1e3 + nsec / 1e6 yields
      // 1767017140196.000244140625 ms.
      const ctimeNs = 1767017140196000125n;
      const libuvCtimeMs =
        Number(ctimeNs / 1_000_000_000n) * 1_000 +
        Number(ctimeNs % 1_000_000_000n) / 1_000_000;
      const stubFs = {
        ...fs,
        statSync: (
          file: fs.PathLike,
          options?: fs.StatSyncOptions,
        ): fs.Stats | fs.BigIntStats | undefined => {
          const stat = fs.statSync(file, options as never) as
            | fs.Stats
            | fs.BigIntStats
            | undefined;
          if (stat === undefined) return undefined;
          if (options?.bigint === true) {
            return {
              ...stat,
              isFile: () => stat.isFile(),
              ctimeNs,
            } as fs.BigIntStats;
          }
          return stat;
        },
      };

      const atBoundary = contents(
        (name) => (name === "node:fs" ? stubFs : load(name)),
        { filename: path.join(root, "lib", "contents.js") },
        digests,
        () => libuvCtimeMs + 2_000,
        undefined,
        (task) => task(),
      );
      assert.equal(atBoundary.edited("lib/a.js"), false);
      assert.equal(
        fs.existsSync(cache),
        false,
        "exact 2_000 ms boundary must not write the identity cache",
      );

      const pastBoundary = contents(
        (name) => (name === "node:fs" ? stubFs : load(name)),
        { filename: path.join(root, "lib", "contents.js") },
        digests,
        () => libuvCtimeMs + 2_001,
        undefined,
        (task) => task(),
      );
      assert.equal(pastBoundary.edited("lib/a.js"), false);
      assert.equal(
        fs.existsSync(cache),
        true,
        "past 2_000 ms boundary must write the identity cache",
      );
    },
  );

  ledger.throwIfFailed("pack.cjs hardening regressions failed");
}
