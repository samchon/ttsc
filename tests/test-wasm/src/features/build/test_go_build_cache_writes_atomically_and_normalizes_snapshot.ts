import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

const { createGoBuildCache, createInputIdentity } = createRequire(
  import.meta.url,
)("../../../../../packages/wasm/build/go-build-cache.cjs") as {
  createGoBuildCache: (options: Record<string, unknown>) => {
    identity: { hash: string; payload: { inputs: { path: string }[] } };
    isCurrent: () => boolean;
    write: () => void;
  };
  createInputIdentity: (options: Record<string, unknown>) => {
    hash: string;
    payload: {
      inputs: { path: string }[];
      toolchain: { goToolDirectorySha256?: string | null };
    };
  };
};

/**
 * Verifies the Go build cache orders input paths by code point, records
 * forward-slash directory snapshot paths, and replaces the cache record without
 * leaking temporary files.
 *
 * 1. Create Go input files whose code-point order (`Z.go` before `a.go`) differs
 *    from English locale collation (`a.go` before `Z.go`).
 * 2. Compute the input identity through the injected `execFileSync` seam and
 *    assert `Z.go` precedes `a.go`.
 * 3. Write a cache record covering a nested artifact directory, assert the
 *    recorded artifact path uses forward slashes (`nested/out.txt`), assert
 *    `isCurrent()` succeeds, and assert a second write leaves no `.tmp` files.
 *
 * @evidence contracts/testing.md#behavioral-verification Drives createInputIdentity and createGoBuildCache over a temporary directory with an injected execFileSync seam, inspecting input order, JSON artifact keys, cache validity and directory cleanliness.
 * @evidence contracts/testing.md#independent-expectations ASCII code points place 0x5A ('Z') before 0x61 ('a'), and portable snapshot paths use '/' separators regardless of host OS.
 * @evidence contracts/testing.md#distinguishing-cases Uppercase Z.go versus lowercase a.go separates code-point ordering from localeCompare; a nested directory artifact separates POSIX slashes from native Windows backslashes.
 * @evidence contracts/testing.md#execution-ownership Runs in-process over a temporary directory cleaned in finally; no real go binary or subprocess starts.
 */
export const test_go_build_cache_writes_atomically_and_normalizes_snapshot =
  (): void => {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), "ttsc-go-build-cache-unit-"),
    );
    try {
      fs.writeFileSync(path.join(root, "Z.go"), "package p\n");
      fs.writeFileSync(path.join(root, "a.go"), "package p\n");
      const artifactDir = path.join(root, "dist", "vendor");
      fs.mkdirSync(path.join(artifactDir, "nested"), { recursive: true });
      fs.writeFileSync(path.join(artifactDir, "nested", "out.txt"), "ok");
      const goroot = path.join(root, "goroot");
      const goToolDir = path.join(goroot, "pkg", "tool");
      fs.mkdirSync(path.join(goroot, "bin"), { recursive: true });
      fs.writeFileSync(
        path.join(
          goroot,
          "bin",
          process.platform === "win32" ? "go.exe" : "go",
        ),
        "go-bin",
      );
      // On Windows, raw path sorting places `aA\y.txt` ('A'=65) before `a\x.txt`
      // ('\'=92), while portable forward-slash sorting places `a/x.txt` ('/'=47)
      // before `aA/y.txt` ('A'=65).
      fs.mkdirSync(path.join(goToolDir, "a"), { recursive: true });
      fs.mkdirSync(path.join(goToolDir, "aA"), { recursive: true });
      fs.writeFileSync(path.join(goToolDir, "a", "x.txt"), "x");
      fs.writeFileSync(path.join(goToolDir, "aA", "y.txt"), "y");
      const cachePath = path.join(root, "dist", ".cache.json");

      const execFileSync = (
        _file: string,
        args: string[],
        options: { stdio: [string, number, string] },
      ): void => {
        const descriptor = options.stdio[1];
        if (args[0] === "env")
          fs.writeFileSync(
            descriptor,
            JSON.stringify({ GOROOT: goroot, GOTOOLDIR: goToolDir }),
          );
        else if (args.includes("-m"))
          fs.writeFileSync(descriptor, '{"Path":"example.test/mod"}');
        else
          fs.writeFileSync(
            descriptor,
            JSON.stringify({ Dir: root, GoFiles: ["a.go", "Z.go"] }),
          );
      };

      const identity = createInputIdentity({
        buildArguments: ["go", "build"],
        cwd: root,
        dependencyPackages: ["./..."],
        environment: {},
        extraFiles: [],
        inputDirectories: [],
        execFileSync,
      });
      const sha256 = (value: string): string =>
        crypto.createHash("sha256").update(value).digest("hex");
      const expectedToolDigest = sha256(
        JSON.stringify([
          { path: "a/x.txt", sha256: sha256("x") },
          { path: "aA/y.txt", sha256: sha256("y") },
        ]),
      );
      assert.equal(
        identity.payload.toolchain.goToolDirectorySha256,
        expectedToolDigest,
        "directoryDigest must sort by normalized forward-slash relative path",
      );
      const paths = identity.payload.inputs.map((entry) => entry.path);
      assert.ok(
        paths.indexOf("Z.go") < paths.indexOf("a.go"),
        `expected code-point order (Z.go before a.go), got: ${paths.join(", ")}`,
      );

      const cache = createGoBuildCache({
        artifactPaths: [artifactDir],
        buildArguments: ["go", "build"],
        cachePath,
        cwd: root,
        dependencyPackages: ["./..."],
        environment: {},
        extraFiles: [],
        inputDirectories: [],
        execFileSync,
      });
      assert.equal(cache.isCurrent(), false);
      cache.write();
      assert.equal(cache.isCurrent(), true);
      cache.write();
      assert.equal(cache.isCurrent(), true);

      const stored = JSON.parse(fs.readFileSync(cachePath, "utf8")) as {
        artifacts: { files?: { path: string }[] }[];
      };
      assert.deepEqual(
        stored.artifacts[0]?.files?.map((file) => file.path),
        ["nested/out.txt"],
      );
      const leftover = fs
        .readdirSync(path.dirname(cachePath))
        .filter((name) => name.endsWith(".tmp"));
      assert.deepEqual(leftover, []);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  };
