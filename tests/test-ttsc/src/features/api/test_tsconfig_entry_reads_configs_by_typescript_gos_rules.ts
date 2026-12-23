import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  isRelativePluginSpecifier,
  parseJsonc,
  resolveTsconfigExtends,
  tsconfigExtendsFileCandidates,
} from "../../../../../packages/ttsc/src/internal/tsconfig";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the `ttsc/tsconfig` entry reads a config the way TypeScript-Go does:
 * its JSONC grammar and its `extends` rule, `getExtendsConfigPath`.
 *
 * Ttsc's project reader and `@ttsc/unplugin` each carried a copy of these rules
 * (samchon/ttsc#1489). They now share this one, so its cases are pinned here: a
 * separator fold inside the resolver rather than at each caller, the spelling a
 * relatively extended config was reached by (samchon/ttsc#1455), the `.json`
 * fallback, a preset selected through `package.json#tsconfig`, and the exact
 * candidates a missing file-path base would appear under.
 *
 * 1. Parse JSONC with a byte-order mark, both comment forms, and trailing commas.
 * 2. Resolve a backslash specifier, a specifier through a directory link, a
 *    specifier missing its `.json`, and a bare preset package.
 * 3. Assert a missing base throws naming its first candidate, while its candidates
 *    are the file and the file with `.json`, and a module specifier has none.
 * 4. Resolve presets by each form of the compiler's package rule and by the forms
 *    only Node decides, and compare what each lookup asked and whether it is
 *    proven (samchon/ttsc#2602).
 * 5. Assert the plugin-path predicate answers relative and bare spellings.
 *
 * @evidence contracts/testing.md#behavioral-verification Parses authored JSONC and resolves real relative, extensionless, linked and package-config fixtures; checks missing candidates and relative versus bare plugin spelling.
 * @evidence contracts/testing.md#independent-expectations Literal parsed data and authored config paths determine expectations; the preset package explicitly declares its tsconfig and missing paths are deliberately absent.
 * @evidence contracts/testing.md#distinguishing-cases BOM/comments/trailing commas, slash variants, extension omission, logical symlink spelling, package entry, missing extension candidates and relative/bare specifiers retain distinct checks; a directory beside and without a file, a preset field that is absent, empty, without `.json`, a directory or missing, exports by name, by pattern, by condition and null, a subdirectory with and without a manifest, a script extension, a path out of the package, typesVersions with and without a field, a file beside the package, a self-reference and a nearer empty directory separate the compiler's rule from Node's entry.
 * @evidence contracts/testing.md#execution-ownership A unit test calling parseJsonc, resolveTsconfigExtends, tsconfigExtendsFileCandidates and isRelativePluginSpecifier directly over small config files, a junction and a fake node_modules preset in a private temp directory; no compiler process or ttsc host.
 */
export const test_tsconfig_entry_reads_configs_by_typescript_gos_rules =
  (): void => {
    assert.deepEqual(
      parseJsonc(
        '﻿{\n  // line\n  "a": [1, 2,], /* block, */ "b": "//not",\n}\n',
      ),
      { a: [1, 2], b: "//not" },
    );

    const root = TestProject.physicalPath(
      TestProject.tmpdir("ttsc-tsconfig-entry-"),
    );
    const tsconfig = path.join(root, "tsconfig.json");
    fs.writeFileSync(tsconfig, "{}", "utf8");
    fs.writeFileSync(path.join(root, "base.json"), "{}", "utf8");

    // The fold is the resolver's own: a POSIX `path.resolve` would otherwise
    // name a file called `.\base.json`.
    assert.equal(
      resolveTsconfigExtends(tsconfig, ".\\base.json"),
      path.join(root, "base.json"),
    );
    assert.equal(
      resolveTsconfigExtends(tsconfig, "./base"),
      path.join(root, "base.json"),
    );

    const physical = path.join(root, "physical");
    fs.mkdirSync(physical);
    fs.writeFileSync(path.join(physical, "linked.json"), "{}", "utf8");
    const link = path.join(root, "link");
    fs.symlinkSync(physical, link, "junction");
    assert.equal(
      resolveTsconfigExtends(tsconfig, "./link/linked.json"),
      path.join(link, "linked.json"),
      "a relatively extended config keeps the spelling it was reached by",
    );

    const preset = path.join(root, "node_modules", "preset");
    fs.mkdirSync(path.join(preset, "configs"), { recursive: true });
    fs.writeFileSync(
      path.join(preset, "package.json"),
      JSON.stringify({ name: "preset", tsconfig: "./configs/base.json" }),
      "utf8",
    );
    fs.writeFileSync(path.join(preset, "configs", "base.json"), "{}", "utf8");
    assert.equal(
      resolveTsconfigExtends(tsconfig, "preset"),
      fs.realpathSync(path.join(preset, "configs", "base.json")),
    );

    assert.throws(
      () => resolveTsconfigExtends(tsconfig, "./missing"),
      new RegExp(
        `extended tsconfig not found: ${path.join(root, "missing").replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}$`,
      ),
    );
    assert.deepEqual(tsconfigExtendsFileCandidates(tsconfig, "./missing"), [
      path.join(root, "missing"),
      path.join(root, "missing.json"),
    ]);
    assert.deepEqual(tsconfigExtendsFileCandidates(tsconfig, "./gone.json"), [
      path.join(root, "gone.json"),
    ]);
    for (const [specifier, stem] of [
      [".", root],
      ["..", path.dirname(root)],
      [path.join(root, "base"), path.join(root, "base")],
    ] as const)
      assert.deepEqual(
        tsconfigExtendsFileCandidates(tsconfig, specifier),
        [stem, `${stem}.json`],
        specifier,
      );
    for (const module of ["preset", ".preset", "@scope/preset", "a/b.json"])
      assert.equal(
        tsconfigExtendsFileCandidates(tsconfig, module),
        undefined,
        module,
      );

    // A directory is never the config, whether or not a file stands beside it.
    assert.throws(
      () => resolveTsconfigExtends(tsconfig, "./physical"),
      /extended tsconfig not found/,
    );
    fs.writeFileSync(path.join(root, "physical.json"), "{}", "utf8");
    const asked: string[] = [];
    assert.equal(
      resolveTsconfigExtends(tsconfig, "./physical", (file) =>
        asked.push(file),
      ),
      path.join(root, "physical.json"),
    );
    assert.deepEqual(asked.splice(0), [
      physical,
      path.join(root, "physical.json"),
    ]);

    TestProject.writeFiles(path.join(root, "node_modules"), {
      "stem/package.json": '{"name":"stem","tsconfig":"configs/base"}',
      "stem/configs/base.json": "{}",
      "exact/package.json": '{"name":"exact","tsconfig":"./settings"}',
      "exact/settings": "{}",
      "exact/settings.json": "{}",
      "@scope/preset/package.json":
        '{"name":"@scope/preset","tsconfig":".\\\\configs\\\\base.json"}',
      "@scope/preset/configs/base.json": "{}",
      "@tsconfig/node20/package.json": '{"name":"@tsconfig/node20"}',
      "@tsconfig/node20/tsconfig.json": "{}",
      "index/package.json": '{"name":"index","main":"entry.json"}',
      "index/entry.json": "{}",
      "index/tsconfig.json": "{}",
      "lost/package.json": '{"name":"lost","tsconfig":"./none.json"}',
      "lost/tsconfig.json": "{}",
      "void/package.json": '{"name":"void","tsconfig":"./configs"}',
      "open/folder/tsconfig.json": "{}",
      "mapped/package.json":
        '{"name":"mapped","exports":{"./*":"./presets/*.json","./*.json":"./exact/*.json","./deep/*":"./deep/*"}}',
      "mapped/presets/strict.json": "{}",
      "mapped/exact/loose.json": "{}",
      "mapped/deep/one.json": "{}",
      "gated/package.json":
        '{"name":"gated","exports":{".":{"require":"./root.json"}}}',
      "gated/root.json": "{}",
      "versions/package.json":
        '{"name":"versions","main":"entry.json","typesVersions":{}}',
      "versions/entry.json": "{}",
      "versions/tsconfig.json": "{}",
      "beside.json": "{}",
      "beside/tsconfig.json": "{}",
      "self/base.json": "{}",
      "../package.json": '{"name":"self","exports":{"./*":"./*"}}',
      "../deep/tsconfig.json": "{}",
      "plain/package.json": '{"name":"plain","main":"entry.json"}',
      "plain/entry.json": "{}",
      "blank/package.json":
        '{"name":"blank","main":"entry.json","tsconfig":""}',
      "blank/entry.json": "{}",
      "sealed/package.json":
        '{"name":"sealed","tsconfig":"unread.json","exports":{".":"./root.json","./strict.json":"./strict.json"}}',
      "sealed/root.json": "{}",
      "sealed/strict.json": "{}",
      "gone/package.json": '{"name":"gone","tsconfig":"./configs"}',
      "gone/configs/tsconfig.json": "{}",
      "nulled/package.json":
        '{"name":"nulled","tsconfig":"base","exports":null}',
      "nulled/base.json": "{}",
      "typed/package.json":
        '{"name":"typed","tsconfig":"./conf","typesVersions":{}}',
      "typed/conf.json": "{}",
      "typed/conf/tsconfig.json": "{}",
      "@scope/typed/package.json":
        '{"name":"@scope/typed","tsconfig":".\\\\conf.json","typesVersions":{}}',
      "@scope/typed/conf.json": "{}",
      "stem/config.js.json": "{}",
      "stem/upper.JSON.json": "{}",
      "open/nested/package.json": '{"main":"entry.json"}',
      "open/nested/entry.json": "{}",
      "open/nested/tsconfig.json": "{}",
      "named.json/package.json": '{"name":"named.json","main":"entry.json"}',
      "named.json/entry.json": "{}",
      "named.json/tsconfig.json": "{}",
      // Nearer packages that decide nothing, before farther ones that would.
      "../deep/node_modules/index/package.json":
        '{"name":"index","main":"entry.json","typesVersions":{}}',
      "../deep/node_modules/index/entry.json": "{}",
      "../deep/node_modules/lost/package.json":
        '{"name":"lost","main":"entry.json"}',
      "../deep/node_modules/lost/entry.json": "{}",
    });
    const modules = path.join(root, "node_modules");
    const scope = path.join(root, "package.json");
    for (const [proven, specifier, selected, ...before] of [
      // The compiler's rule, by files alone.
      [
        true,
        "stem",
        "stem/configs/base.json",
        "stem.json",
        "stem/package.json",
      ],
      // A name without `.json` never means the file without it.
      [
        true,
        "exact",
        "exact/settings.json",
        "exact.json",
        "exact/package.json",
      ],
      [
        true,
        "@scope/preset",
        "@scope/preset/configs/base.json",
        "@scope/preset.json",
        "@scope/preset/package.json",
      ],
      [
        true,
        "@scope\\preset\\configs\\base.json",
        "@scope/preset/configs/base.json",
        "@scope/preset/configs/base.json/package.json",
        "@scope/preset/package.json",
      ],
      [
        true,
        "gone",
        "gone/configs/tsconfig.json",
        "gone.json",
        "gone/package.json",
        "gone/configs.json",
      ],
      [
        true,
        "lost",
        "lost/tsconfig.json",
        "lost.json",
        "lost/package.json",
        "lost/none.json",
        "lost/none.json.json",
        "lost/none.json/tsconfig.json",
      ],
      [
        true,
        "@tsconfig/node20",
        "@tsconfig/node20/tsconfig.json",
        "@tsconfig/node20.json",
        "@tsconfig/node20/package.json",
      ],
      // An entry point is no config while a `tsconfig.json` lies there.
      [
        true,
        "index",
        "index/tsconfig.json",
        "index.json",
        "index/package.json",
      ],
      [
        true,
        "open/folder",
        "open/folder/tsconfig.json",
        "open/folder/package.json",
        "open/package.json",
        "open/folder.json",
      ],
      // `exports` hides the field, and the longest pattern wins.
      [
        true,
        "sealed",
        "sealed/root.json",
        "sealed.json",
        "sealed/package.json",
      ],
      [
        true,
        "mapped/strict",
        "mapped/presets/strict.json",
        "mapped/strict/package.json",
        "mapped/package.json",
      ],
      [
        true,
        "mapped/deep/one.json",
        "mapped/deep/one.json",
        "mapped/deep/one.json/package.json",
        "mapped/package.json",
      ],
      [
        true,
        "mapped/loose.json",
        "mapped/exact/loose.json",
        "mapped/loose.json/package.json",
        "mapped/package.json",
      ],
      // Without a value, `exports` hides nothing.
      [
        true,
        "nulled",
        "nulled/base.json",
        "nulled.json",
        "nulled/package.json",
      ],
      // What only Node can decide, reported as unproven.
      [false, "typed", "typed/conf.json", "typed/package.json", "typed/conf"],
      [
        false,
        "@scope/typed",
        "@scope/typed/conf.json",
        "@scope/typed/package.json",
      ],
      [false, "stem/config.js", "stem/config.js.json"],
      [false, "stem/upper.JSON", "stem/upper.JSON.json"],
      [false, "stem/../index", "index/entry.json"],
      [false, "open/nested", "open/nested/entry.json"],
      [false, "plain", "plain/entry.json", "plain/package.json"],
      [false, "blank", "blank/entry.json", "blank/package.json"],
      [false, "versions", "versions/entry.json", "versions/package.json"],
      [false, "sealed/strict", "sealed/strict.json"],
      [false, "gated", "gated/root.json"],
      [false, "beside", "beside.json"],
      [false, "named.json", "named.json/entry.json", "named.json/package.json"],
      [false, "self/base.json", "../base.json"],
    ] as const) {
      let unproven = 0;
      assert.equal(
        resolveTsconfigExtends(
          tsconfig,
          specifier,
          (file) => asked.push(file),
          () => unproven++,
        ),
        path.join(modules, selected),
        specifier,
      );
      assert.equal(unproven, proven ? 0 : 1, specifier);
      assert.deepEqual(
        asked
          .splice(0)
          .filter((file) => file.startsWith(root + path.sep) && file !== scope),
        [...before, selected].map((file) => path.join(modules, file)),
        `${specifier}: what was asked`,
      );
    }
    // Each nearer place that could take the name is an input, as is the
    // package around the config.
    const kinds: [string, string | undefined][] = [];
    resolveTsconfigExtends(
      path.join(root, "deep", "tsconfig.json"),
      "stem",
      (file, kind) => kinds.push([file, kind]),
    );
    assert.deepEqual(
      kinds.map(([file, kind]) => [
        path.relative(root, file).replaceAll(path.sep, "/"),
        kind,
      ]),
      [
        ["deep/package.json", "absent"],
        ["package.json", "scope"],
        ["deep/node_modules/stem.json", "absent"],
        ["deep/node_modules/stem/package.json", "absent"],
        ["deep/node_modules/stem/tsconfig.json", "absent"],
        ["node_modules/stem.json", "absent"],
        ["node_modules/stem/package.json", "read"],
        ["node_modules/stem/configs/base.json", "read"],
      ],
    );
    for (const name of ["index", "lost"])
      assert.equal(
        resolveTsconfigExtends(path.join(root, "deep", "tsconfig.json"), name),
        path.join(root, "deep", "node_modules", name, "entry.json"),
        `${name}: a nearer package Node decides`,
      );
    // Packages do not lie in a `node_modules` of `node_modules` itself.
    kinds.length = 0;
    resolveTsconfigExtends(
      path.join(modules, "stem", "configs", "base.json"),
      "exact",
      (file, kind) => kinds.push([file, kind]),
    );
    assert.equal(
      kinds.at(-1)![0],
      path.join(modules, "exact", "settings.json"),
    );
    assert.deepEqual(
      kinds.filter(([file]) =>
        file.startsWith(path.join(modules, "node_modules")),
      ),
      [],
    );
    assert.throws(() => resolveTsconfigExtends(tsconfig, "void"), {
      message: `ttsc: extended tsconfig not found: ${path.join(modules, "void", "configs")}`,
    });
    assert.throws(
      () => resolveTsconfigExtends(tsconfig, "absent"),
      /Cannot find module 'absent\.json'/,
    );

    for (const relative of ["./plugin", "../plugin", ".\\plugin", ".", ".."])
      assert.equal(isRelativePluginSpecifier(relative), true, relative);
    for (const bare of ["typia/lib/transform", "@scope/plugin", "plugin"])
      assert.equal(isRelativePluginSpecifier(bare), false, bare);
  };
