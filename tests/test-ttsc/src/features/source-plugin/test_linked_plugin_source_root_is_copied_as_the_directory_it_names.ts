import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { SidecarEnvironment } from "../../../../../packages/ttsc/src/compiler/internal/sharedHost/SidecarEnvironment";
import { NativeSourcePackages } from "../../../../../packages/ttsc/src/plugin/internal/source/NativeSourcePackages";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { SourcePluginAdmission } from "../../../../../packages/ttsc/src/plugin/internal/source/SourcePluginAdmission";
import { SourcePluginWorkspace } from "../../../../../packages/ttsc/src/plugin/internal/source/SourcePluginWorkspace";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a plugin source root reached through a link is copied as the
 * directory it names.
 *
 * Under `node --preserve-symlinks`, a plugin package installed by pnpm is
 * reached through its `node_modules` link, so its Go module root is a link; a
 * replacement directory can be one as well. Copying the root copied the link
 * itself into the scratch directory already made for it and failed with EEXIST,
 * so every package selection of such a plugin failed.
 *
 * 1. Materialize a linked module root and find its files, but not a link below it.
 * 2. Select the package of a linked module root with the real Go toolchain.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the production SourcePluginWorkspace.materialize and NativeSourcePackages.ownPackages on a real directory link (a junction on Windows) with the real Go toolchain and answer store.
 * @evidence contracts/testing.md#independent-expectations The authored go.mod and main.go bytes and `package main` are the oracles; the nested link is authored to be refused by the copy policy.
 * @evidence contracts/testing.md#distinguishing-cases A linked root against the refused link below it, and the copy against a whole selection that also proves the copy against its keyed digest.
 * @evidence contracts/testing.md#execution-ownership A source unit that owns its module, links, scratch and cache below one temporary root; every Go process is joined by the synchronous selection.
 */
export function test_linked_plugin_source_root_is_copied_as_the_directory_it_names(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-linked-source-root-"),
  );
  try {
    const real = path.join(root, "real");
    const elsewhere = path.join(root, "elsewhere");
    fs.mkdirSync(real);
    fs.mkdirSync(elsewhere);
    const manifest = "module example.com/plugin\n\ngo 1.24\n";
    const main = "package main\n\nfunc main() {}\n";
    fs.writeFileSync(path.join(real, "go.mod"), manifest);
    fs.writeFileSync(path.join(real, "main.go"), main);
    fs.writeFileSync(path.join(elsewhere, "other.go"), "package other\n");
    fs.symlinkSync(elsewhere, path.join(real, "nested"), "junction");
    const link = path.join(root, "link");
    fs.symlinkSync(real, link, "junction");
    const past = new Date(Date.now() - 3_600_000);
    for (const name of ["go.mod", "main.go"])
      fs.utimesSync(path.join(real, name), past, past);

    // 1. The copy holds the files the link names, and no link below it.
    const scratch = path.join(root, "scratch");
    SourcePluginWorkspace.materialize(link, scratch);
    assert.deepEqual(fs.readdirSync(scratch).sort(), ["go.mod", "main.go"]);
    assert.equal(
      fs.readFileSync(path.join(scratch, "go.mod"), "utf8"),
      manifest,
    );
    assert.equal(fs.readFileSync(path.join(scratch, "main.go"), "utf8"), main);

    // 2. A selection of the linked module copies, keys and lists it.
    const env = SidecarEnvironment.merge(process.env);
    for (const name of [
      "GOFLAGS",
      "GOTOOLCHAIN",
      SourcePluginAdmission.COMPILER_SOURCE_ENV,
    ])
      SidecarEnvironment.write(env, name, undefined);
    const store = PluginContentIdentities.open({
      projectRoot: root,
      cacheDir: path.join(root, "cache"),
      env,
    });
    assert.ok(store);
    const [selected] = NativeSourcePackages.ownPackages(
      [{ source: link, label: "plugin" }],
      env,
      undefined,
      store,
    );
    assert.equal(selected!.Name, "main");
    assert.deepEqual(selected!.GoFiles, ["main.go"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10 });
  }
}
