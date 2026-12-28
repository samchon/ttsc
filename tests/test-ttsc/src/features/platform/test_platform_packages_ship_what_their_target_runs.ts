import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies what each published native package carries, on every target, and
 * that the build refuses an input it cannot trust.
 *
 * A wrong Go target, a lost executable or a wrong SDK ships a package that
 * cannot start on a platform where nobody built it (samchon/ttsc#2380). A
 * helper that links the compiler triples the memory of every watch (#2902).
 *
 * 1. Build the package of each target, with the host's own SDK and with the
 *    official archive, and read the commands, files and manifest.
 * 2. Link the compiler into the helper: the package is refused by its module.
 * 3. Damage the archive, its metadata and the SDK: each is refused by name.
 * 4. Offer an approved artifact manifest, then one wrong field at a time.
 *
 * @evidence contracts/testing.md#behavioral-verification The production builder runs over real directories; only the programs it starts and the building machine are answered.
 * @evidence contracts/testing.md#independent-expectations The Go targets, archive names, kept SDK files and executable lists are written out, and the names come from the manifests that ttsc and the graph depend on.
 * @evidence contracts/testing.md#distinguishing-cases Every operating system, architecture and package kind, both SDK sources, both archive kinds, a helper with and without the compiler, a kept and a replaced download, and each refused input.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a test-owned directory; it starts no program and reaches no network.
 */
export function test_platform_packages_ship_what_their_target_runs(): void {
  const require = createRequire(import.meta.url);
  const packages = fileURLToPath(
    new URL("../../../../../packages", import.meta.url),
  );
  const { buildPlatformPackage } = require(
    path.join(packages, "ttsc", "build", "platform-package.cjs"),
  ) as { buildPlatformPackage(cwd: string, system: ISystem): void };
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-platform-"));
  const sdk = path.join(root, "host-sdk");
  const cache = path.join(root, ".cache", "go-sdk", "go1.26.0");
  const archive = Buffer.from("the official archive");

  const build = (props: IBuild): IResult => {
    const cwd = path.join(root, "packages", "target");
    const manifestFile = path.join(cwd, "package.json");
    const stale = path.join(cwd, "bin", "stale");
    fs.rmSync(cwd, { force: true, recursive: true });
    write(stale, "");
    write(
      manifestFile,
      JSON.stringify({
        name: props.name,
        version: "1.2.3",
        artifactManifestSHA256: "stale",
        artifactNoticesSHA256: "stale",
        publishConfig: { access: "public" },
      }),
    );
    const calls: ICall[] = [];
    let error: Error | undefined;
    try {
      buildPlatformPackage(cwd, {
        arch: props.host?.[1] ?? "x64",
        env: { KEPT: "yes", GOOS: "plan9", GOARM: "7", ...props.env },
        platform: props.host?.[0] ?? "linux",
        run: (command, args, options) => {
          calls.push({ args, command, cwd: options.cwd, env: options.env });
          const line = [command, ...args].join(" ");
          if (line === "git rev-parse --short=12 HEAD") {
            if (props.noGit) throw new Error("not a repository");
            return "abcdef123456\n";
          }
          if (line === "git rev-parse HEAD") return "full-commit\n";
          if (line === "go env GOROOT") return `${sdk}\n`;
          if (line === "go env GOVERSION") return "go1.26.0\n";
          if (line.startsWith("go version -m "))
            return [
              `${args[2]}: go1.26.0`,
              "\tpath\tgithub.com/samchon/ttsc/packages/ttsc/cmd/platform",
              "\tmod\tgithub.com/samchon/ttsc/packages/ttsc\t(devel)\t",
              "\tdep\tgolang.org/x/sys\tv0.43.0\th1:sum=",
              ...(props.linked ?? []).map(
                (module) => `\tdep\t${module}\tv0.0.0`,
              ),
              "\tbuild\t-trimpath=true",
              "",
            ].join("\n");
          if (command === "go" && args[0] === "build")
            write(args[args.indexOf("-o") + 1]!, "program");
          else if (command === "go" && args[0] === "run") {
            if (props.unverified) throw new Error("the verifier refused it");
          } else if (command === "curl" && args.includes("-o"))
            write(args[args.indexOf("-o") + 1]!, props.download ?? archive);
          else if (command === "curl")
            return JSON.stringify([
              { files: [], version: "go1.25.0" },
              {
                files: props.unlisted
                  ? []
                  : TARGETS.map(([, , , file]) => ({
                      filename: file,
                      sha256: digest(archive),
                    })),
                version: "go1.26.0",
              },
            ]);
          else if (command === "tar" || command === "unzip")
            writeSdk(
              path.join(options.cwd!, args.at(-1)!, "go"),
              args.at(-1)!.startsWith("windows") ? ".exe" : "",
              props.missing,
            );
          else assert.fail(`unexpected command: ${line}`);
          return "";
        },
      });
    } catch (thrown) {
      error = thrown as Error;
    }
    const bin = path.join(cwd, "bin");
    return {
      bin,
      calls,
      error,
      files: list(bin),
      manifest: JSON.parse(fs.readFileSync(manifestFile, "utf8")),
    };
  };
  const refused = (props: IBuild, reason: RegExp): IResult => {
    const result = build(props);
    assert.match(result.error?.message ?? "nothing was refused", reason);
    assert.equal(result.manifest.artifactManifestSHA256, undefined);
    assert.ok(!result.files.some((f) => f.startsWith("artifacts/")));
    return result;
  };

  // 1. ttsc and the graph depend on exactly the targets below.
  const ledger = new TestFailureLedger();
  writeSdk(sdk, "");
  for (const [owner, prefix] of [
    ["ttsc", "@ttsc/"],
    ["graph", "@ttsc/graph-"],
  ] as const) {
    const names = TARGETS.map(([os, cpu]) => `${prefix}${os}-${cpu}`);
    const { optionalDependencies } = JSON.parse(
      fs.readFileSync(path.join(packages, owner, "package.json"), "utf8"),
    );
    assert.deepEqual(
      Object.keys(optionalDependencies)
        .filter((name) => name.startsWith("@ttsc/"))
        .sort(),
      [...names].sort(),
    );
    for (const [index, [os, cpu, go, file]] of TARGETS.entries())
      ledger.row(names[index]!, () => {
        const name = names[index]!;
        const published = JSON.parse(
          fs.readFileSync(
            path.join(packages, `${owner}-${os}-${cpu}`, "package.json"),
            "utf8",
          ),
        );
        assert.deepEqual(
          [published.name, published.os, published.cpu],
          [name, [os], [cpu]],
        );

        const own = os === "linux" && cpu === "x64";
        const graph = owner === "graph";
        const exe = os === "win32" ? ".exe" : "";
        const commands = graph
          ? ["ttscgraph-7.1"]
          : ["ttsc", "ttscserver", "ttsc-cache", "ttsc-compile"];
        const { bin, calls, error, files, manifest } = build({ name });
        assert.equal(error, undefined);
        const builds = calls.filter(({ args }) => args[0] === "build");
        assert.deepEqual(
          builds.map(({ args }) => args.slice(3)),
          (graph
            ? ["./cmd/ttscgraph"]
            : [
                "./cmd/platform",
                "./cmd/ttscserver",
                "./cmd/ttsc-cache",
                "./cmd/ttsc-compile",
              ]
          ).map((from, at) => [
            "-o",
            path.join(bin, `${commands[at]}${exe}`),
            from,
          ]),
        );
        for (const { args, command, cwd, env } of builds) {
          assert.deepEqual(
            [command, args[1], cwd],
            ["go", "-trimpath", path.join(root, "packages", "ttsc")],
          );
          assert.match(
            args[2]!,
            /^-ldflags=-s -w -X main\.version=1\.2\.3 -X main\.commit=abcdef123456 -X main\.date=\d{4}-\d\d-\d\dT[\d:.]+Z$/,
          );
          assert.deepEqual(
            [env!.KEPT, env!.CGO_ENABLED, env!.GOOS, env!.GOARCH],
            ["yes", "0", ...go],
          );
          if (cpu === "arm") assert.equal(env!.GOARM, "6");
        }

        // Only the helper has to do without the compiler.
        assert.deepEqual(
          calls
            .filter(({ args }) => args[0] === "version")
            .map(({ args, command }) => [command, ...args]),
          graph ? [] : [["go", "version", "-m", path.join(bin, `ttsc${exe}`)]],
        );

        // The graph package takes no SDK, and the host's own needs no download.
        assert.deepEqual(
          calls
            .filter(({ command }) => /^(?:curl|tar|unzip)$/.test(command))
            .map(({ args, command }) => [command, args.at(-1)]),
          graph || own
            ? []
            : [
                ["curl", "https://go.dev/dl/?mode=json&include=all"],
                ["curl", `https://go.dev/dl/${file}`],
                [
                  os === "win32" ? "unzip" : "tar",
                  file.replace(/^go1\.26\.0\.|\.zip$|\.tar\.gz$/g, ""),
                ],
              ],
        );
        const programs = commands.map((command) => command + exe);
        const bundled = graph
          ? []
          : KEPT.map((kept) => `go/${kept.replace("{exe}", exe)}`);
        assert.deepEqual(files, [...programs, ...bundled].sort());

        const executables = [
          ...commands,
          ...(graph
            ? []
            : [
                "go/bin/go",
                "go/bin/gofmt",
                "go/pkg/tool/target/asm",
                "go/pkg/tool/target/compile",
              ]),
        ];
        assert.deepEqual(manifest, {
          name,
          publishConfig: {
            access: "public",
            ...(os === "win32"
              ? {}
              : { executableFiles: executables.map((f) => `./bin/${f}`) }),
          },
          version: "1.2.3",
        });
        if (os !== "win32" && process.platform !== "win32")
          assert.deepEqual(
            files.filter(
              (shipped) =>
                (fs.statSync(path.join(bin, shipped)).mode & 0o111) === 0o111,
            ),
            [...executables].sort(),
          );
      });
  }
  ledger.throwIfFailed("a target's package is wrong");
  // Windows has no unzip; its tar reads the archive. No commit is no failure.
  const windows = build({
    host: ["win32", "arm64"],
    name: "@ttsc/win32-x64",
    noGit: true,
  });
  assert.equal(windows.error, undefined);
  assert.ok(windows.calls.some(({ command }) => command === "tar"));
  assert.ok(!windows.calls.some(({ command }) => command === "unzip"));
  assert.ok(
    windows.calls.some(({ args }) => args[2]?.includes("main.commit=unknown ")),
  );
  for (const name of ["@ttsc/linux-ia32", "@ttsc/freebsd-x64", "ttsc"])
    ledger.row(name, () =>
      assert.deepEqual(
        refused({ name }, /^unsupported platform package /).calls,
        [],
      ),
    );
  ledger.throwIfFailed("an unsupported package was built");

  // 2. Either module of the compiler is one too many.
  for (const module of [
    "github.com/microsoft/typescript-go/shim/ast",
    "github.com/microsoft/TypeScript/tsc",
  ])
    ledger.row(module, () => {
      refused(
        { linked: [module], name: "@ttsc/linux-x64" },
        new RegExp(`^the platform helper links the compiler: ${module}$`),
      );
    });
  ledger.throwIfFailed("a helper that links the compiler was packed");

  // 3. A download is kept while its bytes are right, and never trusted before.
  const remote: IBuild = { name: "@ttsc/linux-arm64" };
  const stored = path.join(cache, "go1.26.0.linux-arm64.tar.gz");
  const downloads = (result: IResult): number =>
    result.calls.filter(({ args }) => args.includes("-o") && args[0] === "-L")
      .length;
  const leftover = path.join(cache, "linux-arm64", "go", "src", "old.go");
  write(leftover, "");
  assert.equal(downloads(build(remote)), 0);
  assert.equal(fs.existsSync(leftover), false);
  fs.writeFileSync(stored, "a cut download");
  assert.equal(downloads(build(remote)), 1);
  fs.rmSync(stored);
  refused(
    { ...remote, download: "another archive" },
    /^checksum mismatch for go1\.26\.0\.linux-arm64\.tar\.gz$/,
  );
  refused(
    { ...remote, unlisted: true },
    /^official Go metadata has no checksum for go1\.26\.0\.linux-arm64\.tar\.gz$/,
  );
  for (const missing of ["bin/go", "src/fmt", "src/encoding/json"])
    ledger.row(`without ${missing}`, () => {
      refused(
        { ...remote, missing },
        new RegExp(`^bundled Go compiler is missing ${missing}$`),
      );
    });
  ledger.throwIfFailed("an incomplete SDK was bundled");

  // 4. The operator's bytes ship only when they describe this very build.
  const files = {
    manifest: path.join(root, "manifest"),
    notices: path.join(root, "notices"),
  };
  const approved = {
    packs: [{ url: "https://host/pack" }],
    release: "1.2.3",
    schema: 1,
    sourceCommit: "full-commit",
    tuple: { cgoEnabled: "0", goarch: "amd64", goos: "linux" },
  };
  const offer = (content: unknown): NodeJS.ProcessEnv => {
    for (const file of Object.values(files))
      fs.rmSync(file, { force: true, recursive: true });
    const text = JSON.stringify(content);
    fs.writeFileSync(files.manifest, text);
    fs.writeFileSync(files.notices, "notices");
    return {
      TTSC_RELEASE_ARTIFACT_MANIFEST: files.manifest,
      TTSC_RELEASE_ARTIFACT_NOTICES: files.notices,
      TTSC_RELEASE_ARTIFACT_NOTICES_SHA256: digest("notices"),
      TTSC_RELEASE_ARTIFACT_SHA256: digest(text),
    };
  };
  const name = "@ttsc/linux-x64";
  const env = offer(approved);
  const shipped = build({ env, name });
  assert.equal(shipped.error, undefined);
  assert.deepEqual(
    ["manifest.json", "THIRD_PARTY_NOTICES.txt"].map((file) =>
      fs.readFileSync(path.join(shipped.bin, "artifacts", file), "utf8"),
    ),
    [JSON.stringify(approved), "notices"],
  );
  assert.deepEqual(
    [
      shipped.manifest.artifactManifestSHA256,
      shipped.manifest.artifactNoticesSHA256,
    ],
    [env.TTSC_RELEASE_ARTIFACT_SHA256, digest("notices")],
  );
  assert.deepEqual(
    shipped.calls.find(({ args }) => args[0] === "run")?.args.slice(1),
    [
      "./cmd/ttsc-cache",
      "-verify",
      "-manifest",
      files.manifest,
      "-manifest-sha256",
      env.TTSC_RELEASE_ARTIFACT_SHA256,
    ],
  );
  const graph = build({ env, name: "@ttsc/graph-linux-x64" });
  assert.deepEqual(graph.files, ["ttscgraph-7.1"]);
  refused({ env, name, unverified: true }, /^the verifier refused it$/);

  for (const key of Object.keys(env))
    for (const value of [undefined, "", "relative"])
      ledger.row(`${key}=${value}`, () => {
        refused(
          { env: { ...env, [key]: value }, name },
          /^release artifacts require absolute manifest and notices paths/,
        );
      });
  ledger.throwIfFailed("an incomplete artifact offer was used");
  refused(
    { env: { ...env, TTSC_RELEASE_ARTIFACT_SHA256: digest("") }, name },
    /^release artifact manifest differs from approved SHA-256$/,
  );
  refused(
    { env: { ...env, TTSC_RELEASE_ARTIFACT_NOTICES_SHA256: digest("") }, name },
    /^artifact notices differ from approved SHA-256$/,
  );
  for (const [kind, limit, reason] of [
    ["manifest", 16 << 20, /^release artifact manifest is not an ordinary/],
    ["notices", 1 << 20, /^artifact notices must be an ordinary bounded/],
  ] as const)
    for (const [state, damage] of [
      ["empty", () => fs.truncateSync(files[kind], 0)],
      ["large", () => fs.truncateSync(files[kind], limit + 1)],
      [
        "directory",
        () => {
          fs.rmSync(files[kind]);
          write(path.join(files[kind], "file"), "");
        },
      ],
    ] as const)
      ledger.row(`${state} ${kind}`, () => {
        const offered = offer(approved);
        damage();
        refused({ env: offered, name }, reason);
      });
  for (const wrong of [
    { schema: 2 },
    { release: "1.2.4" },
    { sourceCommit: "another" },
    { tuple: undefined },
    { tuple: { ...approved.tuple, goos: "darwin" } },
    { tuple: { ...approved.tuple, goarch: "arm64" } },
    { tuple: { ...approved.tuple, cgoEnabled: "1" } },
    { packs: undefined },
    { packs: [] },
    { packs: [...approved.packs, { url: "http://host/pack" }] },
    { packs: [{}] },
  ])
    // The keys name a row whose wrong value is an absent one.
    ledger.row(`${Object.keys(wrong)} ${JSON.stringify(wrong)}`, () => {
      refused(
        { env: offer({ ...approved, ...wrong }), name },
        /^release artifact manifest does not describe this commit/,
      );
    });
  ledger.throwIfFailed("an input the build cannot trust was used");
}

/** Each target: npm's names, Go's names and the official SDK archive. */
const TARGETS = [
  ["linux", "x64", ["linux", "amd64"], "go1.26.0.linux-amd64.tar.gz"],
  ["linux", "arm", ["linux", "arm"], "go1.26.0.linux-armv6l.tar.gz"],
  ["linux", "arm64", ["linux", "arm64"], "go1.26.0.linux-arm64.tar.gz"],
  ["darwin", "x64", ["darwin", "amd64"], "go1.26.0.darwin-amd64.tar.gz"],
  ["darwin", "arm64", ["darwin", "arm64"], "go1.26.0.darwin-arm64.tar.gz"],
  ["win32", "x64", ["windows", "amd64"], "go1.26.0.windows-amd64.zip"],
  ["win32", "arm64", ["windows", "arm64"], "go1.26.0.windows-arm64.zip"],
] as const;

/** The SDK files a package bundles. */
const KEPT = [
  "LICENSE",
  "PATENTS",
  "VERSION",
  "bin/go{exe}",
  "bin/gofmt{exe}",
  "go.env",
  "lib/time/zoneinfo.zip",
  "pkg/include/textflag.h",
  "pkg/tool/target/asm",
  "pkg/tool/target/compile",
  "src/encoding/json/decode.go",
  "src/fmt/print.go",
  "src/go.mod",
  "src/go.sum",
];

/** The SDK files a package leaves behind. */
const DROPPED = [
  ".git/HEAD",
  "README.md",
  "bin/other",
  "lib/wasm/exec.js",
  "pkg/obj/cache",
  "src/cmd/go/main.go",
  "src/fmt/print_test.go",
  "src/fmt/testdata/input.go",
  "src/make.bash",
  "test/run.go",
];

function writeSdk(goroot: string, exe: string, missing?: string): void {
  for (const file of [...KEPT, ...DROPPED].map((f) => f.replace("{exe}", exe)))
    if (missing === undefined || !`${file}/`.startsWith(`${missing}/`))
      write(path.join(goroot, file), file);
}

function write(file: string, content: string | Uint8Array): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, { mode: 0o644 });
}

function digest(content: string | Uint8Array): string {
  return crypto.createHash("sha256").update(content).digest("hex");
}

/** Every file below a directory by its slashed relative path, in order. */
function list(directory: string): string[] {
  return fs
    .readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path
        .relative(directory, path.join(entry.parentPath, entry.name))
        .replaceAll("\\", "/"),
    )
    .sort();
}

/** The building machine, as the production builder takes it. */
interface ISystem {
  arch: string;
  env: NodeJS.ProcessEnv;
  platform: string;
  run(
    command: string,
    args: string[],
    options: { cwd?: string; env?: NodeJS.ProcessEnv },
  ): string;
}

/** One build and the answers that differ from a sound machine. */
interface IBuild {
  name: string;
  download?: string;
  env?: NodeJS.ProcessEnv;
  host?: [platform: string, arch: string];
  linked?: string[];
  missing?: string;
  noGit?: boolean;
  unlisted?: boolean;
  unverified?: boolean;
}

interface ICall {
  args: string[];
  command: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

interface IResult {
  bin: string;
  calls: ICall[];
  error: Error | undefined;
  files: string[];
  manifest: Record<string, unknown>;
}
