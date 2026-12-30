import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { resolveGoCompiler } from "../../../../../packages/ttsc/src/plugin/internal/source/resolveGoCompiler";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies ttsc finds its Go compiler in the order its documentation gives, and
 * runs no file outside that order.
 *
 * An installed ttsc that cannot find its platform package once ran a file of
 * `node_modules/native` or `node_modules/ttsc-<platform>-<arch>`, which are
 * unrelated packages (samchon/ttsc#3810).
 *
 * 1. Lay out ttsc with every place a compiler can lie in, and a package named
 *    `native`. Leave out the first place of each earlier row.
 * 2. Install ttsc beside a package that has the name of the checkout's folder.
 * 3. Link the platform package to the folder of the checkout, which has no
 *    released version. Only an installed package names its manifest.
 * 4. On Linux, link the platform package to a path that is no text: the search
 *    tells it and goes on to the next place.
 *
 * @evidence contracts/testing.md#behavioral-verification resolveGoCompiler searches real folders and links below the file it is given as its own.
 * @evidence contracts/testing.md#independent-expectations The order is the list "Go Toolchain Resolution" of the architecture page.
 * @evidence contracts/testing.md#distinguishing-cases Each place is found only where the earlier ones are absent, and `native` is never found. The folder of the checkout is found beside a checkout and not beside an installed ttsc. A linked checkout stands beside an installed package, and an unreadable name beside a missing package.
 * @evidence contracts/testing.md#execution-ownership One unit that passes its variables in and starts nothing. Node keeps the path of a package it found, so each row has a folder of its own.
 */
export function test_go_compiler_is_found_in_the_documented_order(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-go-order-"));
  const name = `${process.platform}-${process.arch}`;
  const executable = process.platform === "win32" ? "go.exe" : "go";
  const installed = `node_modules/@ttsc/${name}`;
  const checkout = `packages/ttsc-${name}`;
  const sdk = "home/go-sdk/go";
  const layout = (label: string, ...places: string[]) =>
    install("packages", label, ...places);
  const install = (parent: string, label: string, ...places: string[]) => {
    const at = (...parts: string[]): string => path.join(root, label, ...parts);
    const own = at(
      parent,
      "ttsc/lib/plugin/internal/source/resolveGoCompiler.js",
    );
    fs.mkdirSync(path.dirname(own), { recursive: true });
    fs.mkdirSync(at("node_modules/@ttsc"), { recursive: true });
    for (const place of [
      ...places,
      "native/go",
      "node_modules/native/go",
      "packages/native/go",
    ]) {
      fs.mkdirSync(at(place, "bin"), { recursive: true });
      fs.writeFileSync(at(place, "bin", executable), "authored go");
    }
    return {
      at,
      go: (place: string): string => at(place, "bin", executable),
      search: (
        env: NodeJS.ProcessEnv = { HOME: at("home") },
        notice?: (text: string) => void,
      ) => resolveGoCompiler(env, own, notice),
    };
  };

  // 1. Every place, in the order of the documentation.
  const all = layout("all", `${installed}/bin/go`, `${checkout}/bin/go`, sdk);
  assert.deepEqual(all.search({ TTSC_GO_BINARY: "chosen" }), {
    binary: "chosen",
    bundled: false,
  });
  for (const env of [{}, { TTSC_GO_BINARY: "" }])
    assert.deepEqual(all.search({ HOME: all.at("home"), ...env }), {
      binary: all.go(`${installed}/bin/go`),
      bundled: true,
      packageManifest: all.at(installed, "package.json"),
    });
  const built = layout("built", `${checkout}/bin/go`, sdk);
  assert.deepEqual(built.search(), {
    binary: built.go(`${checkout}/bin/go`),
    bundled: true,
  });
  const unpacked = layout("unpacked", sdk);
  for (const variable of ["HOME", "USERPROFILE"])
    assert.deepEqual(
      unpacked.search({ [variable]: unpacked.at("home") }),
      { binary: unpacked.go(sdk), bundled: false },
      variable,
    );
  assert.deepEqual(layout("none").search(), { binary: "go", bundled: false });

  // 2. A stranger beside an installed ttsc.
  const stranger = install(
    "node_modules",
    "stranger",
    `node_modules/ttsc-${name}/bin/go`,
  );
  assert.deepEqual(stranger.search(), { binary: "go", bundled: false });

  // 3. A workspace links the package of its own checkout.
  const linked = layout("linked", `${checkout}/bin/go`, sdk);
  fs.symlinkSync(
    linked.at(checkout),
    linked.at(installed),
    process.platform === "win32" ? "junction" : "dir",
  );
  assert.deepEqual(linked.search(), {
    binary: linked.go(`${checkout}/bin/go`),
    bundled: true,
  });

  // 4. Only Linux keeps a name that is no text.
  if (process.platform !== "linux") return;
  const lossy = layout("lossy", `${checkout}/bin/go`, sdk);
  const raw = Buffer.from(`${root}/raw-\xff`, "latin1");
  const below = (suffix: string): Buffer =>
    Buffer.concat([raw, Buffer.from(suffix)]);
  fs.mkdirSync(below("/bin/go/bin"), { recursive: true });
  fs.writeFileSync(below("/bin/go/bin/go"), "authored go");
  fs.symlinkSync(raw, lossy.at(installed));
  const lines: string[] = [];
  assert.deepEqual(
    lossy.search(undefined, (line) => void lines.push(line)),
    {
      binary: lossy.go(`${checkout}/bin/go`),
      bundled: true,
    },
  );
  assert.match(lines.join(""), /^ttsc: skipped package @ttsc\/.*\n$/);
  // The cleanup of the folder spells its names as text.
  fs.unlinkSync(below("/bin/go/bin/go"));
  for (const suffix of ["/bin/go/bin", "/bin/go", "/bin", ""])
    fs.rmdirSync(below(suffix));
}
