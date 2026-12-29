import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { PluginPackageResolution } from "../../../../../packages/ttsc/src/plugin/internal/load/PluginPackageResolution";
import { FileSystemIterator } from "../../../../utils/src/FileSystemIterator";

/**
 * Verifies plugin export targets select descriptors and preserve refusal codes.
 *
 * A dedicated ttsc target must not fall back to the runtime entry when it is
 * blocked, missing or outside its package. Export arrays can skip an invalid
 * target, while an array of blocked targets remains blocked.
 *
 * 1. Author thirteen export maps and two independent project-local ordinary
 *    packages. Resolve every package through the owning source operation.
 * 2. Compare all selected files and refusal codes with literal contract outcomes.
 * 3. Repeat with scoped packages for each further shape of a map and its targets.
 * 4. Find a dependency's manifest beside the project, above it and behind exports
 *    that hide it.
 *
 * @evidence contracts/testing.md#behavioral-verification Directly calls PluginPackageResolution.resolvePluginRequest for thirteen export maps and checks exact canonical descriptor/default paths or exact refusal codes. Two projects with the same ordinary package name must select their separate authored descriptors, while an absent bare package must fail in both projects. Existing escaping files distinguish target rejection from accidental missing-file rejection; encoded-space selection must choose the decoded filename despite an existing literal-percent distractor. A dedicated condition and wildcard substitution select descriptor files beside throwing runtime files, while absent opt-in selects the default file.
 * @evidence contracts/testing.md#independent-expectations Node package exports defines blocked targets as ERR_PACKAGE_PATH_NOT_EXPORTED, absent selected files as MODULE_NOT_FOUND and escaping targets as ERR_INVALID_PACKAGE_TARGET. Pinned Node v24.18.0 esm/resolve.js resolves target strings as URLs, rejects numeric condition keys and rejects mixed subpath/condition root maps with ERR_INVALID_PACKAGE_CONFIG. The independently authored decoded filename and literal refusal codes do not use this resolver to construct expected values; no reference child is executed.
 * @evidence contracts/testing.md#distinguishing-cases Preserves valid, blocked, missing, escaping, nested blocked, invalid-first fallback and all-blocked array inputs. Encoded-space targets contrast decoded and literal-percent existing files; numeric conditions and mixed top-level maps contrast with valid condition/subpath shapes. Dedicated, patterned and missing-condition populations preserve explicit descriptor selection, substituted prefix selection and ordinary default fallback. Absolute, relative and directory-link requests must select the independently observed native physical file; missing-file fallback preserves its supplied spelling. Runtime entries exist for every row so an inappropriate fallback cannot pass. All export outcomes are collected before comparison. Further rows contrast each root shape, condition order, list outcome, refused segment and pattern rank, and a dual package's own manifest with the nested one beside its entry.
 * @evidence contracts/testing.md#execution-ownership TestExecutor discovers this matching unit feature and Evidence selects its named exported function. The authored source resolver reads call-owned fixture manifests in process, without native builds, descriptor evaluation, product hosts or reference subprocesses; finally removes the temporary tree. Throwing runtime bytes are resolution inputs only: neither their evaluation nor descriptor execution/native transform delivery is certified.
 */
export async function test_plugin_export_targets_preserve_selection_and_rejection(): Promise<void> {
  const lexicalRoot = fs.mkdtempSync(
    path.join(os.tmpdir(), "ttsc-plugin-export-targets-"),
  );
  const root = fs.realpathSync.native(lexicalRoot);
  try {
    await FileSystemIterator.write(root, {
      "package.json": "{}",
      "node_modules/outside.cjs": "",
    });
    const cases: Record<string, unknown> = {
      valid: { ttsc: "./descriptor.cjs", default: "./runtime.cjs" },
      blocked: { ttsc: null, default: "./runtime.cjs" },
      missing: { ttsc: "./missing.cjs", default: "./runtime.cjs" },
      escaping: { ttsc: "./../outside.cjs", default: "./runtime.cjs" },
      nested: { node: { ttsc: null, default: "./runtime.cjs" } },
      fallback: { ttsc: ["./../outside.cjs", "./descriptor.cjs"] },
      emptied: { ttsc: [null, null], default: "./runtime.cjs" },
      encoded: { ttsc: "./descriptor%20space.cjs", default: "./runtime.cjs" },
      numeric: { "0": "./runtime.cjs", ttsc: "./descriptor.cjs" },
      mixed: { ".": { ttsc: "./descriptor.cjs" }, default: "./runtime.cjs" },
      barrel: { ttsc: "./descriptor.cjs", default: "./runtime.cjs" },
      pattern: {
        "./plugins/*.js": {
          ttsc: "./descriptors/*.cjs",
          default: "./runtime/*.cjs",
        },
      },
      ordinary: "./runtime.cjs",
    };
    for (const [name, target] of Object.entries(cases)) {
      const directory = path.join(root, "node_modules", `pkg-${name}`);
      await FileSystemIterator.write(directory, {
        "package.json": JSON.stringify({
          name: `pkg-${name}`,
          exports:
            name === "mixed" || name === "pattern" ? target : { ".": target },
        }),
        "descriptor.cjs":
          name === "barrel" ? 'module.exports = { name: "descriptor" };\n' : "",
        "runtime.cjs":
          name === "barrel" || name === "ordinary"
            ? 'throw new Error("TTSC_TEST_RUNTIME_BARREL_LOADED");\n'
            : "",
        ...(name === "pattern"
          ? {
              "descriptors/prefix.cjs":
                'module.exports = { name: "pattern-descriptor" };\n',
              "runtime/prefix.cjs":
                'throw new Error("TTSC_TEST_PATTERN_RUNTIME_LOADED");\n',
            }
          : {}),
        ...(name === "encoded"
          ? {
              "descriptor space.cjs": "decoded",
              "descriptor%20space.cjs": "literal percent distractor",
            }
          : {}),
      });
    }
    const descriptor = path.join(root, "node_modules/pkg-valid/descriptor.cjs");
    const physicalDescriptor = fs.realpathSync.native(descriptor);
    assert.equal(
      PluginPackageResolution.resolvePluginRequest(
        path.join(lexicalRoot, "node_modules/pkg-valid/descriptor.cjs"),
        lexicalRoot,
      ),
      physicalDescriptor,
    );
    assert.equal(
      PluginPackageResolution.resolvePluginRequest(
        "./node_modules/pkg-valid/descriptor.cjs",
        lexicalRoot,
      ),
      physicalDescriptor,
    );
    const alias = path.join(root, "descriptor-directory-alias");
    fs.symlinkSync(
      path.dirname(descriptor),
      alias,
      process.platform === "win32" ? "junction" : "dir",
    );
    assert.equal(
      PluginPackageResolution.resolvePluginRequest(
        path.join(alias, "descriptor.cjs"),
        lexicalRoot,
      ),
      physicalDescriptor,
    );
    const missing = path.join(lexicalRoot, "missing-descriptor.cjs");
    assert.equal(
      PluginPackageResolution.resolvePluginRequest(missing, root),
      missing,
    );
    for (const project of ["first-project", "second-project"]) {
      const projectRoot = path.join(root, project);
      await FileSystemIterator.write(projectRoot, {
        "package.json": "{}",
        "node_modules/local-plugin/package.json": JSON.stringify({
          name: "local-plugin",
          main: "descriptor.cjs",
        }),
        "node_modules/local-plugin/descriptor.cjs": project,
      });
      assert.equal(
        PluginPackageResolution.resolvePluginRequest(
          "local-plugin",
          projectRoot,
        ),
        path.join(projectRoot, "node_modules/local-plugin/descriptor.cjs"),
        "ordinary packages resolve from each consuming project's authority",
      );
      assert.throws(
        () =>
          PluginPackageResolution.resolvePluginRequest(
            "absent-plugin",
            projectRoot,
          ),
        { code: "MODULE_NOT_FOUND" },
      );
    }
    const outcomes = Object.fromEntries(
      Object.keys(cases).map((name) => {
        try {
          const request =
            name === "pattern"
              ? "pkg-pattern/plugins/prefix.js"
              : `pkg-${name}`;
          return [
            name,
            `file:${PluginPackageResolution.resolvePluginRequest(request, root)}`,
          ];
        } catch (error) {
          return [name, `error:${String((error as { code?: unknown }).code)}`];
        }
      }),
    );
    assert.deepEqual(outcomes, {
      valid: `file:${path.join(root, "node_modules", "pkg-valid", "descriptor.cjs")}`,
      blocked: "error:ERR_PACKAGE_PATH_NOT_EXPORTED",
      missing: "error:MODULE_NOT_FOUND",
      escaping: "error:ERR_INVALID_PACKAGE_TARGET",
      nested: "error:ERR_PACKAGE_PATH_NOT_EXPORTED",
      fallback: `file:${path.join(root, "node_modules", "pkg-fallback", "descriptor.cjs")}`,
      emptied: "error:ERR_PACKAGE_PATH_NOT_EXPORTED",
      encoded: `file:${path.join(root, "node_modules", "pkg-encoded", "descriptor space.cjs")}`,
      numeric: "error:ERR_INVALID_PACKAGE_CONFIG",
      mixed: "error:ERR_INVALID_PACKAGE_CONFIG",
      barrel: `file:${path.join(root, "node_modules", "pkg-barrel", "descriptor.cjs")}`,
      pattern: `file:${path.join(root, "node_modules", "pkg-pattern", "descriptors", "prefix.cjs")}`,
      ordinary: `file:${path.join(root, "node_modules", "pkg-ordinary", "runtime.cjs")}`,
    });

    const descriptorOnly = { ttsc: "./descriptor.cjs" };
    const hidden = "ERR_PACKAGE_PATH_NOT_EXPORTED";
    const invalid = "ERR_INVALID_PACKAGE_TARGET";
    // The longer of two keys with one prefix stands first, the shortest between.
    const patterns = {
      "./plugins/*.js": { ttsc: "./exact/*.cjs" },
      "./*": { ttsc: "./runtime.cjs" },
      "./plugins/*": { ttsc: "./plugins/*.cjs" },
      "./plugins/named": descriptorOnly,
    };
    const shapes: readonly [
      name: string,
      exports: unknown,
      expected: string,
      subpath?: string,
    ][] = [
      ["conditions alone", descriptorOnly, "descriptor.cjs"],
      ["conditions below the root", descriptorOnly, hidden, "/descriptor"],
      ["a list alone", [descriptorOnly], "descriptor.cjs"],
      ["no exports", undefined, "runtime.cjs"],
      ["null exports", null, "runtime.cjs"],
      [
        "package order",
        { ".": { default: "./runtime.cjs", ...descriptorOnly } },
        "runtime.cjs",
      ],
      [
        "a condition of others",
        { ".": { browser: "./runtime.cjs", ...descriptorOnly } },
        "descriptor.cjs",
      ],
      [
        "no matching branch before the default",
        { ".": { ttsc: { import: "./a.cjs" }, node: "./runtime.cjs" } },
        "runtime.cjs",
      ],
      [
        "no matching branch at all",
        { ".": { ttsc: { import: "./descriptor.cjs" } } },
        hidden,
      ],
      ["an empty list", { ".": { ttsc: [] } }, hidden],
      ["blocked after invalid", { ".": { ttsc: ["bare", null] } }, hidden],
      ["invalid after blocked", { ".": { ttsc: [null, "bare"] } }, invalid],
      [
        "an unmatched entry of a list",
        { ".": { ttsc: [{ import: "./runtime.cjs" }, "./descriptor.cjs"] } },
        "descriptor.cjs",
      ],
      ["a number", { ".": { ttsc: 1 } }, invalid],
      ["no leading dot", { ".": { ttsc: "descriptor.cjs" } }, invalid],
      [
        "a dependency's file",
        { ".": { ttsc: "./node_modules/a.cjs" } },
        invalid,
      ],
      [
        "an encoded dependency's file",
        { ".": { ttsc: "./%6eode_modules/a.cjs" } },
        invalid,
      ],
      [
        "an encoded parent",
        { ".": { ttsc: "./exact/%2E%2e/descriptor.cjs" } },
        invalid,
      ],
      ["a folder", { ".": { ttsc: "./exact" } }, "MODULE_NOT_FOUND"],
      ["the longer key", patterns, "exact/a.cjs", "/plugins/a.js"],
      ["the longer prefix", patterns, "plugins/a.cjs", "/plugins/a"],
      ["the shortest prefix", patterns, "runtime.cjs", "/other/a"],
      ["the named subpath", patterns, "descriptor.cjs", "/plugins/named"],
      [
        "the longer prefix of the shorter key",
        {
          "./*.longsuffix": { ttsc: "./runtime.cjs" },
          "./plugins/*": { ttsc: "./plugins/a.cjs" },
        },
        "plugins/a.cjs",
        "/plugins/a.longsuffix",
      ],
      // One "x" cannot be the prefix and the suffix at once.
      [
        "a request below its pattern",
        { "./x*x": descriptorOnly },
        hidden,
        "/x",
      ],
      [
        "a parent the URL parser reveals",
        { ".": { ttsc: "./.\t./outside.cjs" } },
        invalid,
      ],
      // Only an invalid target gives way to the next entry of a list.
      [
        "an encoded separator before a valid entry",
        { ".": { ttsc: ["./exact%2Fa.cjs", "./descriptor.cjs"] } },
        "ERR_INVALID_FILE_URL_PATH",
      ],
      ["two stars", { "./*/*": descriptorOnly }, hidden, "/plugins/a"],
      [
        "a pattern through every branch",
        { "./p/*": { ttsc: [null, { require: "./plugins/*.cjs" }] } },
        "plugins/a.cjs",
        "/p/a",
      ],
    ];
    const selected: Record<string, string> = {};
    for (const [index, [name, map, , subpath = ""]] of shapes.entries()) {
      // A scoped name spans two segments before its subpath.
      const directory = path.join(root, "node_modules", "@shape", `s${index}`);
      await FileSystemIterator.write(directory, {
        "package.json": JSON.stringify({ main: "runtime.cjs", exports: map }),
        "descriptor.cjs": "",
        "runtime.cjs": "",
        "exact/a.cjs": "",
        "plugins/a.cjs": "",
        "node_modules/a.cjs": "",
      });
      try {
        selected[name] = path
          .relative(
            directory,
            PluginPackageResolution.resolvePluginRequest(
              `@shape/s${index}${subpath}`,
              root,
            ),
          )
          .replaceAll(path.sep, "/");
      } catch (error) {
        selected[name] = String((error as { code?: unknown }).code);
      }
    }
    assert.deepEqual(
      selected,
      Object.fromEntries(shapes.map(([name, , expected]) => [name, expected])),
    );

    // The manifest of a dependency, wherever its entry and exports lie.
    const app = path.join(root, "apps", "app");
    await FileSystemIterator.write(root, {
      "apps/app/package.json": "{}",
      "apps/app/node_modules/direct/package.json": "{}",
      // A folder without a package does not end the search.
      "apps/app/node_modules/@scope/dual/notes.txt": "",
      "node_modules/direct/package.json": "{}",
      "node_modules/hoisted/package.json": "{}",
      "node_modules/@scope/dual/package.json": JSON.stringify({
        exports: { ".": "./dist/cjs/index.cjs" },
      }),
      "node_modules/@scope/dual/dist/cjs/package.json": "{}",
      "node_modules/@scope/dual/dist/cjs/index.cjs": "",
      "node_modules/broken/package.json": JSON.stringify({
        exports: { ".": "./absent.cjs" },
      }),
    });
    for (const [name, expected] of [
      ["direct", path.join(app, "node_modules/direct/package.json")],
      ["hoisted", path.join(root, "node_modules/hoisted/package.json")],
      ["@scope/dual", path.join(root, "node_modules/@scope/dual/package.json")],
      ["broken", undefined],
      ["absent", undefined],
    ] as const)
      assert.equal(
        PluginPackageResolution.resolveDependencyPackageJson(name, app),
        expected,
        name,
      );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
