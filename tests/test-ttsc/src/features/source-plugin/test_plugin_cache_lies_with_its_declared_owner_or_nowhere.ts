import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { SourceBuildCacheLayout } from "../../../../../packages/ttsc/src/plugin/internal/source/SourceBuildCacheLayout";
import { resolveSourceBuildCachePaths } from "../../../../../packages/ttsc/src/plugin/internal/source/resolveSourceBuildCachePaths";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the plugin cache lies with the workspace that declares itself, and
 * never behind a link or beside an installation it does not belong to.
 *
 * Every package of a workspace shares one cache, so a declaration read wrongly
 * builds each plugin once per package. A linked cache directory lets a clean
 * delete files of somebody else.
 *
 * 1. Place the cache for each form of a workspace declaration. Name the cache and
 *    the Go cache in the options and the environment.
 * 2. Make each level of the default location a link, a file or nothing. On Linux,
 *    give it a path that is no UTF-8 text.
 * 3. Tell a refused place from a failed write, and fail a write.
 * 4. Read the timestamps a cache entry can carry. Mark a cache as chosen, twice
 *    over a folder in the marker's place, and in a cache nobody may write.
 *    Offer linked folders to each owner that writes, and require the target
 *    untouched.
 *
 * @evidence contracts/testing.md#behavioral-verification The production placement, layout check and metadata writer act on real folders, links and files.
 * @evidence contracts/testing.md#independent-expectations The owner of each layout, the refusal of each location and each timestamp are literals.
 * @evidence contracts/testing.md#distinguishing-cases A filled against an empty and a disabled declaration, a nearer against a farther workspace, a dedicated against a shared Go cache, a link to another installation against one to an ordinary folder, a number against text, an empty, a filled and a marked cache, and a linked plugin folder against an ordinary one.
 * @evidence contracts/testing.md#execution-ownership A unit over one private folder that starts nothing. The ttsc-only and the marked layouts belong to the `test_ttsc_cache_paths_*` cases.
 */
export function test_plugin_cache_lies_with_its_declared_owner_or_nowhere(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-cache-placement-"),
  );
  const ledger = new TestFailureLedger();
  const check = (name: string, run: (directory: string) => void): void =>
    ledger.row(name, () => {
      const directory = path.join(root, name.replace(/\W+/g, "-"));
      fs.mkdirSync(directory);
      run(directory);
    });
  const cacheOf = (owner: string): string =>
    path.join(owner, "node_modules", ".cache", "ttsc");
  const link = (target: string, at: string): void =>
    fs.symlinkSync(
      target,
      at,
      process.platform === "win32" ? "junction" : "dir",
    );

  // 1. Who owns the cache of `p/a`.
  const filled = { workspaces: ["p/*"] };
  for (const [name, top, middle, owner] of [
    ["a list", filled, undefined, "."],
    [
      "a list of packages",
      { workspaces: { packages: ["p/*"] } },
      undefined,
      ".",
    ],
    ["an empty list", { workspaces: [] }, undefined, "p/a"],
    ["an empty object", { workspaces: {} }, undefined, "p/a"],
    [
      "an empty list of packages",
      { workspaces: { packages: [] } },
      undefined,
      "p/a",
    ],
    ["a disabled list", { workspaces: false }, undefined, "p/a"],
    ["no list", { workspaces: null }, undefined, "p/a"],
    ["a nearer workspace", filled, filled, "p"],
    ["a nearer package", filled, {}, "."],
  ] as [string, object, object | undefined, string][])
    check(name, (directory) => {
      TestProject.writeFiles(directory, {
        "p/a/package.json": "{}",
        "package.json": JSON.stringify(top),
        ...(middle === undefined
          ? {}
          : { "p/package.json": JSON.stringify(middle) }),
      });
      assert.equal(
        resolveSourceBuildCachePaths(
          path.join(directory, "p", "a"),
          undefined,
          {},
        ).root,
        cacheOf(path.join(directory, owner)),
      );
    });
  check("pnpm", (directory) => {
    TestProject.writeFiles(directory, {
      "p/a/package.json": "{}",
      "pnpm-workspace.yaml": "",
    });
    assert.equal(
      resolveSourceBuildCachePaths(
        path.join(directory, "p", "a"),
        undefined,
        {},
      ).root,
      cacheOf(directory),
    );
  });
  check("two folders that hold only a cache", (directory) => {
    TestProject.writeFiles(directory, {
      "node_modules/.cache/ttsc/plugins/key": "",
      "package.json": "{}",
      "y/node_modules/.cache/ttsc/plugins/key": "",
    });
    assert.equal(
      resolveSourceBuildCachePaths(path.join(directory, "y"), undefined, {})
        .root,
      cacheOf(directory),
    );
  });

  // Without a workspace: the nearest installation, or the package itself.
  const legacy = "node_modules/.cache/ttsc/plugins/key";
  for (const [name, files, owner] of [
    [
      "an installation in an installation",
      {
        "node_modules/x/index.js": "",
        "p/a/node_modules/x/index.js": "",
        "p/a/package.json": "{}",
        "package.json": "{}",
      },
      "p/a",
    ],
    [
      "a cache above the package",
      { [legacy]: "", "p/a/package.json": "{}" },
      "p/a",
    ],
    [
      "a linked installation that holds only a cache",
      {
        [legacy]: "",
        [`other/${legacy}`]: "",
        "p/a/index.js": "",
        "package.json": "{}",
      },
      "other",
    ],
  ] as [string, Record<string, string>, string][])
    check(name, (directory) => {
      TestProject.writeFiles(directory, files);
      if (owner === "other")
        link(
          path.join(directory, "other", "node_modules"),
          path.join(directory, "p", "a", "node_modules"),
        );
      assert.equal(
        resolveSourceBuildCachePaths(
          path.join(directory, "p", "a"),
          undefined,
          {},
        ).root,
        cacheOf(path.join(directory, owner)),
      );
    });

  // Named places.
  check("named", (directory) => {
    fs.writeFileSync(path.join(directory, "package.json"), "{}");
    const at = (...names: string[]) => path.join(directory, ...names);
    for (const [cacheDir, env, expected, goRoot, goSource] of [
      [
        undefined,
        {},
        cacheOf(directory),
        path.join(cacheOf(directory), "go-build"),
        "ttsc-cache",
      ],
      [
        undefined,
        { TTSC_CACHE_DIR: "kept" },
        at("kept"),
        at("kept", "go-build"),
        "ttsc-cache",
      ],
      [
        "option",
        { TTSC_CACHE_DIR: "kept" },
        at("option"),
        at("option", "go-build"),
        "ttsc-cache",
      ],
      // Go itself judges a relative GOCACHE.
      ["option", { GOCACHE: "go" }, at("option"), "go", "GOCACHE"],
      [
        "option",
        { GOCACHE: "go", TTSC_GO_CACHE_DIR: "own" },
        at("option"),
        at("own"),
        "TTSC_GO_CACHE_DIR",
      ],
    ] as const)
      assert.deepEqual(resolveSourceBuildCachePaths(directory, cacheDir, env), {
        goBuildRoot: goRoot,
        goBuildRootSource: goSource,
        pluginRoot: path.join(expected, "plugins"),
        root: expected,
      });
  });

  // 2. The default location.
  const unsafe = { code: "TTSC_UNSAFE_NODE_MODULES_CACHE" };
  for (const [name, prepare, expected] of [
    ["nothing installed", () => undefined, "app"],
    ["an installation", (at) => fs.mkdirSync(at("app/node_modules")), "app"],
    [
      "another installation",
      (at) => {
        fs.mkdirSync(at("other/node_modules"), { recursive: true });
        link(at("other/node_modules"), at("app/node_modules"));
      },
      "other",
    ],
    [
      "a folder of another name",
      (at) => {
        fs.mkdirSync(at("other"));
        link(at("other"), at("app/node_modules"));
      },
    ],
    [
      "a link to nowhere",
      (at) => link(at("gone/node_modules"), at("app/node_modules")),
    ],
    ["a file", (at) => fs.writeFileSync(at("app/node_modules"), "")],
    [
      "a linked cache parent",
      (at) => {
        fs.mkdirSync(at("app/node_modules"));
        fs.mkdirSync(at("other"));
        link(at("other"), at("app/node_modules/.cache"));
      },
    ],
    [
      "a linked cache",
      (at) => {
        fs.mkdirSync(at("app/node_modules/.cache"), { recursive: true });
        fs.mkdirSync(at("other"));
        link(at("other"), at("app/node_modules/.cache/ttsc"));
      },
    ],
    [
      "a cache that is a file",
      (at) => {
        fs.mkdirSync(at("app/node_modules/.cache"), { recursive: true });
        fs.writeFileSync(at("app/node_modules/.cache/ttsc"), "");
      },
    ],
  ] as [string, (at: (name: string) => string) => unknown, string?][])
    check(name, (directory) => {
      const at = (file: string) => path.join(directory, ...file.split("/"));
      fs.mkdirSync(at("app"));
      prepare(at);
      const place = () =>
        SourceBuildCacheLayout.defaultWorkspaceCachePath(cacheOf(at("app")));
      if (expected === undefined) assert.throws(place, unsafe);
      else assert.equal(place(), cacheOf(at(expected)));
    });
  // Windows needs a privilege to create such a link.
  if (process.platform !== "win32")
    check("an installation that names itself", (directory) => {
      fs.symlinkSync("node_modules", path.join(directory, "node_modules"));
      assert.throws(
        () =>
          SourceBuildCacheLayout.defaultWorkspaceCachePath(cacheOf(directory)),
        { code: "ELOOP" },
        "an error of the file system is not a refused place",
      );
    });
  // Only Linux stores a name that is no text. Its lossy decoding is the name of
  // another folder, which gets no cache either.
  if (process.platform === "linux")
    check("a path without a UTF-8 spelling", (directory) => {
      const raw = Buffer.concat([
        Buffer.from(`${directory}/native-`),
        Buffer.from([0xff]),
      ]);
      const lookalike = path.join(directory, "native-\ufffd");
      const alias = path.join(directory, "alias");
      fs.mkdirSync(raw);
      try {
        fs.mkdirSync(lookalike);
        fs.symlinkSync(raw, alias);
        for (const place of [
          SourceBuildCacheLayout.defaultWorkspaceCachePath,
          SourceBuildCacheLayout.canonicalPluginCacheRoot,
        ])
          assert.throws(
            () => place(cacheOf(alias)),
            /cache path has no UTF-8 spelling/,
            place.name,
          );
        assert.deepEqual(fs.readdirSync(raw), []);
        assert.deepEqual(fs.readdirSync(lookalike), []);
      } finally {
        fs.rmdirSync(raw);
      }
    });
  for (const other of ["cache/ttsc", "node_modules/.cache/other"])
    assert.throws(
      () =>
        SourceBuildCacheLayout.defaultWorkspaceCachePath(
          path.join(root, ...other.split("/")),
        ),
      /invalid default workspace cache layout/,
    );

  // 3. A refusal and a failure.
  for (const [code, refused] of [
    ["EACCES", true],
    ["EPERM", true],
    ["EROFS", true],
    [unsafe.code, true],
    ["ENOSPC", false],
    [undefined, false],
  ] as const)
    assert.equal(
      SourceBuildCacheLayout.refusesDefaultPath({ code }),
      refused,
      code,
    );
  assert.equal(SourceBuildCacheLayout.refusesDefaultPath(null), false);
  check("metadata", (directory) => {
    const entry = path.join(directory, "entry");
    fs.writeFileSync(entry, "old");
    fs.linkSync(entry, path.join(directory, "alias"));
    SourceBuildCacheLayout.replaceCacheMetadataFile(entry, "new");
    assert.equal(fs.readFileSync(entry, "utf8"), "new");
    assert.equal(
      fs.readFileSync(path.join(directory, "alias"), "utf8"),
      "old",
      "another name of the old file keeps it",
    );
    const occupied = path.join(directory, "occupied");
    TestProject.writeFiles(occupied, { file: "" });
    assert.throws(() =>
      SourceBuildCacheLayout.replaceCacheMetadataFile(occupied, "new"),
    );
    assert.deepEqual(fs.readdirSync(directory).sort(), [
      "alias",
      "entry",
      "occupied",
    ]);
  });

  // 4. When an entry was used.
  check("timestamps", (directory) => {
    const file = path.join(directory, "stamp");
    assert.equal(SourceBuildCacheLayout.readTimestamp(file), null);
    for (const [text, expected] of [
      [" 12.5\n", 12.5],
      ["0", 0],
      ["", 1_000_000],
      [" \n", 1_000_000],
      ["soon", 1_000_000],
      ["Infinity", 1_000_000],
    ] as const) {
      fs.writeFileSync(file, text);
      fs.utimesSync(file, 1_000, 1_000);
      assert.equal(
        SourceBuildCacheLayout.readTimestamp(file),
        expected,
        JSON.stringify(text),
      );
    }
  });

  // What writes to a place checks it first.
  check("marker", (directory) => {
    const cache = cacheOf(directory);
    const mark = () =>
      SourceBuildCacheLayout.markDefaultWorkspaceCacheRoot(cache);
    const chosen = () =>
      SourceBuildCacheLayout.isEmptyOrMarkedDefaultWorkspaceCacheRoot(cache);
    fs.mkdirSync(cache, { recursive: true });
    assert.equal(chosen(), true, "empty");
    fs.writeFileSync(path.join(cache, "payload"), "");
    assert.equal(chosen(), false, "filled");
    // Two first writers can race to publish the marker.
    for (const turn of ["first", "second"]) {
      assert.equal(mark(), cache, turn);
      assert.equal(chosen(), true, turn);
    }
    const marker = path.join(cache, ".workspace-root");
    fs.rmSync(marker);
    fs.mkdirSync(marker);
    assert.equal(chosen(), false, "a folder is no marker");
    assert.throws(mark, /unsafe workspace cache marker/);
    // Root may write into every folder, and Windows ignores the mode.
    if (process.platform !== "win32" && process.getuid?.() !== 0) {
      fs.rmdirSync(marker);
      fs.chmodSync(cache, 0o500);
      try {
        assert.throws(mark, { code: "EACCES" });
      } finally {
        fs.chmodSync(cache, 0o700);
      }
    }
  });
  check("linked places", (directory) => {
    const outside = path.join(directory, "outside");
    const plugins = path.join(directory, "plugins");
    TestProject.writeFiles(directory, {
      "outside/keep.txt": "keep\n",
      "package.json": "{}",
    });
    fs.mkdirSync(path.join(directory, "node_modules"));
    link(outside, path.join(directory, "node_modules", ".cache"));
    link(outside, plugins);
    assert.throws(
      () => resolveSourceBuildCachePaths(directory, undefined, {}),
      unsafe,
    );
    assert.throws(
      () =>
        SourceBuildCacheLayout.markDefaultWorkspaceCacheRoot(
          cacheOf(directory),
        ),
      unsafe,
    );
    const pin = () => SourceBuildCacheLayout.canonicalPluginCacheRoot(plugins);
    assert.throws(pin, /unsafe plugin cache root/);
    assert.deepEqual(fs.readdirSync(outside), ["keep.txt"]);
    assert.equal(
      fs.readFileSync(path.join(outside, "keep.txt"), "utf8"),
      "keep\n",
    );
    fs.unlinkSync(plugins);
    assert.equal(pin(), plugins, "an ordinary folder is created");
  });
  ledger.throwIfFailed("Cache placement");
}
