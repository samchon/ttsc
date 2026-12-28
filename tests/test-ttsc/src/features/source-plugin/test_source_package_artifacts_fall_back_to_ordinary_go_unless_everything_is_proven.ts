import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { SourcePackageArtifacts } from "../../../../../packages/ttsc/src/plugin/internal/source/SourcePackageArtifacts";
import { TestProject } from "../../../../utils/src/TestProject";
import { answerCommands } from "../../internal/answerCommands";

/**
 * Verifies a build takes the publisher's Go cache only when the caller, the
 * manifest, the toolchain, the package graph and the helper all agree, and
 * otherwise compiles with ordinary Go. A cache taken by mistake links foreign
 * objects into a plugin; an error in place of the fallback breaks every build.
 *
 * 1. Prepare the packs of a graph with a standard, a main and a replaced package,
 *    and compare the three commands, the project that Go's output stays outside
 *    of, the environment and the receipt.
 * 2. Change one fact at a time, and require the unchanged environment, the reason
 *    and the commands sent until then.
 * 3. Find the helper and the manifest in an installed platform package of either
 *    system, and refuse a package that names no digest.
 * 4. Read the usage receipt of a finished build, and refuse every malformed one.
 *    Record and seal a publisher build: the exact commands, and every refusal.
 *
 * @evidence contracts/testing.md#behavioral-verification The production selection, usage, recording and sealing run over real files; the answers of the helper and of Go stand in the place of their processes.
 * @evidence contracts/testing.md#independent-expectations The helper's flags and receipts are those its Go program declares, the `go list` template is Go's, and the manifest digest is computed here from the written bytes.
 * @evidence contracts/testing.md#distinguishing-cases Command counts locate refusals. Transfers distinguish request limits and conflicting byte totals. Both receipt kinds cross the shared file and byte limits. Only serving can hold pins.
 * @evidence contracts/testing.md#execution-ownership An in-process unit over one temporary folder; `answerCommands` answers for every program, so none starts.
 */
export function test_source_package_artifacts_fall_back_to_ordinary_go_unless_everything_is_proven(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc package artifacts-"),
  );
  TestProject.writeFiles(root, {
    helper: "helper",
    go: "go",
    "project/source.ts": "",
  });
  const file = (name: string): string => path.join(root, name);
  const tuple = { goVersion: "go1.27.1", goos: "linux", cgoEnabled: "0" };
  const action = (pack: string, change: object = {}): object => ({
    pack,
    packagePath: "example.com/dep/sub",
    modulePath: "example.com/dep",
    moduleVersion: "v2.0.0",
    moduleRole: "dependency",
    ...change,
  });
  const standard = {
    packagePath: "fmt",
    modulePath: "std",
    moduleVersion: "go1.27.1",
    moduleRole: "standard",
  };
  const manifest = {
    release: "1.2.3",
    tuple,
    packs: [
      { name: "deps", length: 3, decodedBytes: 5 },
      { name: "foreign", length: 4, decodedBytes: 7 },
      { name: "std", length: 8, decodedBytes: 0 },
    ],
    actions: [
      action("std", standard),
      action("deps"),
      action("foreign", { moduleVersion: "v1.0.0" }),
    ],
  };
  const graph = [
    "fmt|std||false",
    "example.com/plugin|example.com/plugin||true",
    "example.com/dep/sub|example.com/dep|v2.0.0|false",
    "",
  ].join("\n");
  const storage = {
    baseBytes: 5,
    overlayBytes: 0,
    stagingBytes: 0,
    pinnedBytes: 0,
    baseFiles: 2,
    overlayFiles: 0,
    stagingFiles: 0,
  };
  const receipt = {
    selectedPacks: ["deps", "std"],
    downloadedPacks: 1,
    requests: 1,
    compressedBytes: 3,
    decodedBytes: 5,
    downloadMillis: 1,
    extractMillis: 1,
    admissionMillis: 1,
    totalMillis: 3,
    storage,
  };

  interface IScene {
    env?: NodeJS.ProcessEnv;
    manifest?: unknown;
    /** The manifest's bytes, or how to put something else in its place. */
    raw?: string | ((location: string) => void);
    artifactRoot?: string;
    installed?: { platform: NodeJS.Platform; manifest: () => string };
    tuple?: answerCommands.IReply;
    list?: answerCommands.IReply;
    prepare?: answerCommands.IReply;
  }
  const cache = file("cache");
  fs.mkdirSync(path.join(cache, "receipts"), { recursive: true });
  let count = 0;
  const prepare = (scene: IScene) => {
    const location = file(`manifest-${++count}.json`);
    let digest = "0".repeat(64);
    if (typeof scene.raw === "function") scene.raw(location);
    else {
      const bytes = scene.raw ?? JSON.stringify(scene.manifest ?? manifest);
      fs.writeFileSync(location, bytes);
      digest = crypto.createHash("sha256").update(bytes).digest("hex");
    }
    const env: NodeJS.ProcessEnv = {
      TTSC_PACKAGE_ARTIFACTS: "1",
      TTSC_PACKAGE_ARTIFACT_HELPER: file("helper"),
      TTSC_PACKAGE_ARTIFACT_MANIFEST: location,
      TTSC_PACKAGE_ARTIFACT_SHA256: digest,
      KEPT: "yes",
      ...scene.env,
    };
    const commands: answerCommands.ICommand[] = [];
    const selection = answerCommands(
      (command) => {
        commands.push(command);
        if (command.args[0] === "-tuple")
          return scene.tuple ?? { stdout: JSON.stringify(tuple) };
        if (command.args[0] === "list") return scene.list ?? { stdout: graph };
        return scene.prepare ?? { stdout: JSON.stringify(receipt) };
      },
      () =>
        SourcePackageArtifacts.prepare({
          artifactRoot: scene.artifactRoot ?? cache,
          cwd: root,
          entry: "./cmd/plugin",
          env,
          goBinary: file("go"),
          pluginName: "packaged",
          projectRoot: file("project"),
          quiet: true,
          ttscVersion: "1.2.3",
          installed: scene.installed,
        }),
    );
    return { commands, digest, env, location, selection };
  };

  const accepted = prepare({});
  assert.equal(accepted.selection.reason, "selected");
  assert.deepEqual(accepted.selection.receipt, receipt);
  assert.deepEqual(
    accepted.commands.map(({ binary, args }) => [binary, ...args]),
    [
      [file("helper"), "-tuple", "-go", file("go")],
      [
        file("go"),
        "list",
        "-trimpath",
        "-buildvcs=false",
        "-deps",
        "-f",
        "{{.ImportPath}}|{{if .Module}}{{.Module.Path}}|{{if .Module.Replace}}{{.Module.Replace.Version}}{{else}}{{.Module.Version}}{{end}}|{{.Module.Main}}{{else}}std||false{{end}}",
        "./cmd/plugin",
      ],
      [
        file("helper"),
        "-root",
        cache,
        "-manifest",
        accepted.location,
        "-manifest-sha256",
        accepted.digest,
        "-prepare",
        "-packs",
        "deps,std",
      ],
    ],
  );
  assert.equal(accepted.commands[1]!.cwd, root);
  // Go runs in the scratch folder, and its output stays outside the project.
  assert.equal(accepted.commands[1]!.options.projectRoot, file("project"));
  for (const { env, options } of accepted.commands) {
    assert.equal(env.KEPT, "yes");
    // A download or a listing on a loaded machine takes the time it needs, and
    // no host start of a watch waits for it, since no pipe is open.
    assert.equal(options.timeout, undefined);
    assert.deepEqual(
      (options.stdio as unknown[]).map((target) => typeof target),
      ["string", "number", "number"],
    );
  }
  const usage = accepted.selection.usageReceiptPath!;
  assert.equal(path.dirname(usage), path.join(cache, "receipts"));
  assert.match(path.basename(usage), /^[0-9a-f]{32}$/);
  // The folder's name holds a space, so Go needs each path in quotes.
  assert.deepEqual(accepted.selection.env, {
    ...accepted.env,
    GOCACHEPROG:
      `'${file("helper")}' -root '${cache}' -manifest '${accepted.location}' ` +
      `-manifest-sha256 ${accepted.digest} -receipt-name ${path.basename(usage)}`,
  });
  assert.match(
    fs.readFileSync(path.join(cache, ".last-used"), "utf8"),
    /^\d+\n$/,
  );
  assert.notEqual(prepare({}).selection.usageReceiptPath, usage);

  const packs = (length: number) =>
    Array.from({ length }, (_, index) => ({
      name: `pack-${index}`,
      length: 3,
      decodedBytes: 5,
    }));
  const changed = (change: object): IScene => ({
    manifest: { ...manifest, ...change },
  });
  const listed = (stdout: string): IScene => ({ list: { stdout } });
  const received = (change: object): IScene => ({
    prepare: { stdout: JSON.stringify({ ...receipt, ...change }) },
  });
  const warm = {
    downloadedPacks: 0,
    requests: 0,
    compressedBytes: 0,
    decodedBytes: 0,
    downloadMillis: 0,
    extractMillis: 0,
    admissionMillis: 0,
  };
  const full = {
    ...storage,
    baseFiles: 1024,
    baseBytes: 2 ** 50,
    overlayFiles: 98_975,
    stagingFiles: 1,
    stagingBytes: 2 ** 40,
  };
  const impossible = [
    { ...full, overlayFiles: 98_976 },
    { ...full, baseBytes: 2 ** 50 + 1 },
    { ...full, stagingBytes: 2 ** 40 + 1 },
    { ...storage, baseFiles: 0 },
    { ...storage, overlayBytes: 1 },
    { ...storage, stagingBytes: 1 },
  ];
  for (const counts of [
    warm,
    { storage: full },
    { downloadedPacks: 1, requests: 2 },
    { requests: 5, compressedBytes: 8, decodedBytes: 0 },
    { downloadedPacks: 2, requests: 10, compressedBytes: 11 },
  ]) {
    const { selection } = prepare(received(counts));
    assert.equal(selection.reason, "selected");
    assert.deepEqual(selection.receipt, { ...receipt, ...counts });
  }
  const rows: [name: string, scene: IScene, reason: string, sent: number][] = [
    [
      "not asked for",
      { env: { TTSC_PACKAGE_ARTIFACTS: "true" } },
      "disabled",
      0,
    ],
    [
      "a cache of the caller",
      { env: { GOCACHEPROG: "own" } },
      "caller-gocacheprog",
      0,
    ],
    [
      "a relative helper",
      { env: { TTSC_PACKAGE_ARTIFACT_HELPER: "helper" } },
      "helper-unavailable",
      0,
    ],
    [
      "a missing helper",
      { env: { TTSC_PACKAGE_ARTIFACT_HELPER: file("none") } },
      "helper-unavailable",
      0,
    ],
    [
      "a folder as helper",
      { env: { TTSC_PACKAGE_ARTIFACT_HELPER: root } },
      "helper-unavailable",
      0,
    ],
    [
      "a relative manifest",
      { env: { TTSC_PACKAGE_ARTIFACT_MANIFEST: "m.json" } },
      "manifest-unavailable",
      0,
    ],
    [
      "a manifest without digest",
      { env: { TTSC_PACKAGE_ARTIFACT_SHA256: undefined } },
      "manifest-unavailable",
      0,
    ],
    [
      "a malformed digest",
      { env: { TTSC_PACKAGE_ARTIFACT_SHA256: "A".repeat(64) } },
      "manifest-unavailable",
      0,
    ],
    [
      "a digest without manifest",
      { env: { TTSC_PACKAGE_ARTIFACT_MANIFEST: undefined } },
      "manifest-unavailable",
      0,
    ],
    ["a missing manifest", { raw: () => undefined }, "manifest-unreadable", 0],
    [
      "a folder as manifest",
      { raw: (location) => fs.mkdirSync(location) },
      "manifest-size",
      0,
    ],
    ["an empty manifest", { raw: "" }, "manifest-size", 0],
    [
      "an oversized manifest",
      {
        raw: (location) => {
          fs.writeFileSync(location, "");
          fs.truncateSync(location, (16 << 20) + 1);
        },
      },
      "manifest-size",
      0,
    ],
    [
      "another manifest",
      { env: { TTSC_PACKAGE_ARTIFACT_SHA256: "1".repeat(64) } },
      "manifest-untrusted",
      0,
    ],
    ["a cut manifest", { raw: "{" }, "manifest-invalid", 0],
    ["a null manifest", { raw: "null" }, "manifest-invalid", 0],
    ["another release", changed({ release: "1.2.4" }), "release-mismatch", 0],
    ["no pack list", changed({ packs: "deps" }), "release-mismatch", 0],
    ["no packs", changed({ packs: [] }), "pack-selection-unsupported", 0],
    [
      "a repeated pack name",
      changed({ packs: [...manifest.packs, { name: "deps" }] }),
      "pack-selection-unsupported",
      0,
    ],
    [
      "too many packs",
      changed({ packs: packs(65) }),
      "pack-selection-unsupported",
      0,
    ],
    [
      "a pack name with a path",
      changed({ packs: [{ name: "../deps" }] }),
      "pack-selection-unsupported",
      0,
    ],
    [
      "a nameless pack",
      changed({ packs: [{}] }),
      "pack-selection-unsupported",
      0,
    ],
    [
      "a null pack",
      changed({ packs: [null] }),
      "pack-selection-unsupported",
      0,
    ],
    [
      "a refused toolchain",
      { tuple: { status: 1 } },
      "go-tuple-unsupported",
      1,
    ],
    [
      "a killed helper",
      { tuple: { signal: "SIGKILL" } },
      "go-tuple-unsupported",
      1,
    ],
    ["a cut tuple", { tuple: { stdout: "{" } }, "go-tuple-invalid", 1],
    [
      "another toolchain",
      {
        tuple: { stdout: JSON.stringify({ ...tuple, goVersion: "go1.27.2" }) },
      },
      "go-tuple-mismatch",
      1,
    ],
    [
      "a tuple without version",
      { ...changed({ tuple: {} }), tuple: { stdout: "{}" } },
      "go-tuple-invalid",
      1,
    ],
    [
      "a refused graph",
      { list: { status: 1, stdout: graph } },
      "package-graph-unavailable",
      2,
    ],
    [
      "a graph line of three fields",
      listed("fmt|std|\n"),
      "package-graph-invalid",
      2,
    ],
    [
      "a graph line without path",
      listed("|std||false\n"),
      "package-graph-invalid",
      2,
    ],
    [
      "a graph line without module",
      listed("fmt|||false\n"),
      "package-graph-invalid",
      2,
    ],
    [
      "a graph line of unknown role",
      listed("fmt|std||maybe\n"),
      "package-graph-invalid",
      2,
    ],
    ["no action list", changed({ actions: {} }), "manifest-invalid", 0],
    ["a null action", changed({ actions: [null] }), "manifest-invalid", 0],
    ...[
      "pack",
      "packagePath",
      "modulePath",
      "moduleVersion",
      "moduleRole",
    ].flatMap((member): typeof rows => [
      [
        `an action without ${member}`,
        changed({ actions: [action("deps", { [member]: undefined })] }),
        "manifest-invalid",
        0,
      ],
      [
        `an action with a numeric ${member}`,
        changed({ actions: [action("deps", { [member]: 1 })] }),
        "manifest-invalid",
        0,
      ],
    ]),
    ["no actions", changed({ actions: [] }), "no-matching-packs", 0],
    ...Object.entries({
      packagePath: "example.com/dep/other",
      modulePath: "example.com/other",
      moduleVersion: "v2.0.1",
      moduleRole: "main",
    }).map(([member, value]): (typeof rows)[number] => [
      `an action of another ${member}`,
      changed({ actions: [action("deps", { [member]: value })] }),
      "no-matching-packs",
      2,
    ]),
    [
      "an action of an unnamed pack",
      changed({ actions: [action("unnamed")] }),
      "manifest-invalid",
      0,
    ],
    [
      "a missing pack mixed with usable packs",
      changed({ actions: [...manifest.actions, action("missing")] }),
      "manifest-invalid",
      0,
    ],
    [
      "nine matching packs",
      changed({
        packs: packs(9),
        actions: packs(9).map(({ name }) => action(name)),
      }),
      "pack-selection-unsupported",
      2,
    ],
    [
      "a failed preparation",
      { prepare: { status: 1 } },
      "preparation-failed",
      3,
    ],
    [
      "a cut receipt",
      { prepare: { stdout: "{" } },
      "preparation-receipt-invalid",
      3,
    ],
    [
      "a null receipt",
      { prepare: { stdout: "null" } },
      "preparation-receipt-invalid",
      3,
    ],
    [
      "a receipt of fewer packs",
      received({ selectedPacks: ["deps"] }),
      "preparation-receipt-invalid",
      3,
    ],
    [
      "a receipt of other packs",
      received({ selectedPacks: ["std", "deps"] }),
      "preparation-receipt-invalid",
      3,
    ],
    [
      "a receipt without packs",
      received({ selectedPacks: "deps,std" }),
      "preparation-receipt-invalid",
      3,
    ],
    [
      "a receipt without storage",
      received({ storage: null }),
      "preparation-receipt-invalid",
      3,
    ],
    ...Object.keys(receipt)
      .filter((member) => member !== "selectedPacks" && member !== "storage")
      .map((member): (typeof rows)[number] => [
        `a receipt with a broken ${member}`,
        received({ [member]: 0.5 }),
        "preparation-receipt-invalid",
        3,
      ]),
    [
      "more downloads than selected packs",
      received({ downloadedPacks: 3, requests: 3 }),
      "preparation-receipt-invalid",
      3,
    ],
    [
      "a download without a request",
      received({ requests: 0 }),
      "preparation-receipt-invalid",
      3,
    ],
    ...(
      [
        ["six requests for one download", { requests: 6 }],
        ["a request without a download", { ...warm, requests: 1 }],
        ["warm archive bytes", { ...warm, compressedBytes: 1 }],
        ["warm body bytes", { ...warm, decodedBytes: 1 }],
        ["warm extraction", { ...warm, extractMillis: 1 }],
        ["overlapping preparation times", { totalMillis: 2 }],
        ["mixed transfer totals", { compressedBytes: 8 }],
        ["an unselected transfer", { compressedBytes: 4, decodedBytes: 7 }],
        ["only one of two transfers", { downloadedPacks: 2, requests: 2 }],
        [
          "preparation cannot hold a pin",
          { storage: { ...storage, pinnedBytes: 1 } },
        ],
      ] as const
    ).map(([name, change]): (typeof rows)[number] => [
      name,
      received(change),
      "preparation-receipt-invalid",
      3,
    ]),
    ...[
      { length: 0, decodedBytes: 1 },
      { length: 1, decodedBytes: -1 },
      { length: "1", decodedBytes: 0 },
      { length: 1, decodedBytes: 1.5 },
      { length: 1, decodedBytes: 4 * 2 ** 30 + 1 },
      { length: 512 * 2 ** 20 + 1, decodedBytes: 0 },
    ].map((pack): (typeof rows)[number] => [
      "invalid transfer sizes",
      changed({
        packs: [{ name: "deps", ...pack }, ...manifest.packs.slice(1)],
      }),
      "manifest-invalid",
      0,
    ]),
    ...[
      { length: 512 * 2 ** 20, decodedBytes: 1 },
      { length: 1, decodedBytes: 4 * 2 ** 30 },
    ].map((pack): (typeof rows)[number] => [
      "oversized selection",
      changed({
        packs: [...manifest.packs.slice(0, 2), { name: "std", ...pack }],
      }),
      "pack-selection-unsupported",
      2,
    ]),
    ...[
      "downloadedPacks",
      "requests",
      "compressedBytes",
      "decodedBytes",
      "downloadMillis",
      "extractMillis",
      "admissionMillis",
      "totalMillis",
    ].map((member): (typeof rows)[number] => [
      `a receipt with a negative ${member}`,
      received({ [member]: -1 }),
      "preparation-receipt-invalid",
      3,
    ]),
    ...impossible.map((invalid): (typeof rows)[number] => [
      "impossible storage totals",
      received({ storage: invalid }),
      "preparation-receipt-invalid",
      3,
    ]),
    ...Object.keys(storage).flatMap((member): typeof rows =>
      [-1, "5"].map((value) => [
        `a receipt with ${value} as ${member}`,
        received({ storage: { ...storage, [member]: value } }),
        "preparation-receipt-invalid",
        3,
      ]),
    ),
    [
      "a path Go cannot quote",
      { artifactRoot: file(`both'"`) },
      "helper-path-unquotable",
      3,
    ],
  ];
  for (const [name, scene, reason, sent] of rows) {
    const { commands, env, selection } = prepare(scene);
    assert.deepEqual(selection, { env, reason }, name);
    assert.equal(selection.env, env, name);
    assert.equal(commands.length, sent, name);
  }

  // The installed platform package names the helper and vouches for its own
  // manifest. The commands show which files were taken.
  const explicit = {
    TTSC_PACKAGE_ARTIFACT_HELPER: undefined,
    TTSC_PACKAGE_ARTIFACT_MANIFEST: undefined,
    TTSC_PACKAGE_ARTIFACT_SHA256: undefined,
  };
  for (const [platform, helper] of [
    ["win32", "ttsc-cache.exe"],
    ["linux", "ttsc-cache"],
  ] as const) {
    const bin = file(`${platform}/bin`);
    const text = JSON.stringify(manifest);
    const digest = crypto.createHash("sha256").update(text).digest("hex");
    const describe = (artifactManifestSHA256: unknown): void =>
      TestProject.writeFiles(root, {
        [`${platform}/package.json`]: JSON.stringify({
          artifactManifestSHA256,
        }),
      });
    const installed = {
      platform,
      manifest: () => file(`${platform}/package.json`),
    };
    const reason = (): string =>
      prepare({ env: explicit, installed }).selection.reason;
    describe(digest);
    TestProject.writeFiles(root, {
      [`${platform}/bin/artifacts/manifest.json`]: text,
    });
    assert.equal(reason(), "helper-unavailable", platform);
    fs.writeFileSync(path.join(bin, helper), "helper");
    const { commands, selection } = prepare({ env: explicit, installed });
    assert.equal(selection.reason, "selected", platform);
    assert.equal(commands[0]!.binary, path.join(bin, helper));
    assert.deepEqual(commands[2]!.args.slice(3, 6), [
      path.join(bin, "artifacts", "manifest.json"),
      "-manifest-sha256",
      digest,
    ]);
    for (const value of [undefined, 1, "", digest.toUpperCase()]) {
      describe(value);
      assert.equal(reason(), "manifest-unavailable", String(value));
    }
    installed.manifest = () => {
      throw new Error("not installed");
    };
    assert.equal(reason(), "helper-unavailable", platform);
  }

  const id = "a".repeat(64);
  const counted = {
    gets: 6,
    baseHits: 3,
    overlayHits: 2,
    misses: 1,
    puts: 1,
    putBytes: 9,
    baseActionIDs: [id, id, id],
    overlayActionIDs: [id, id],
    missActionIDs: [id],
    putActionIDs: [id],
    truncated: false,
    storage,
  };
  const report = (receiptText: string | undefined, quiet = false): string[] => {
    const lines: string[] = [];
    if (receiptText !== undefined) fs.writeFileSync(usage, receiptText);
    SourcePackageArtifacts.reportUsage(
      accepted.selection,
      "packaged",
      quiet,
      (line) => lines.push(line),
    );
    assert.equal(fs.existsSync(usage), false, "a receipt is used once");
    return lines;
  };
  const summary = [
    "ttsc: package artifacts: 3 publisher hits, 2 local hits, 1 misses, 1 puts.\n",
  ];
  const unavailable = ["ttsc: package artifact usage receipt unavailable.\n"];
  for (const operations of [4095, 4096, 4097]) {
    const baseHits = operations - 4;
    const usage = {
      ...counted,
      gets: operations - 1,
      baseHits,
      baseActionIDs: Array.from({ length: baseHits }, () => id),
      putActionIDs: operations === 4097 ? [] : [id],
      truncated: operations === 4097,
    };
    assert.deepEqual(report(JSON.stringify(usage)), [
      `ttsc: package artifacts: ${baseHits} publisher hits, 2 local hits, 1 misses, 1 puts.\n`,
    ]);
    assert.deepEqual(
      report(JSON.stringify({ ...usage, truncated: !usage.truncated })),
      unavailable,
    );
    assert.deepEqual(
      report(JSON.stringify({ ...usage, missActionIDs: [] })),
      unavailable,
    );
  }
  assert.deepEqual(report(JSON.stringify(counted)), summary);
  const withStorage = (value: typeof storage) =>
    report(JSON.stringify({ ...counted, storage: value }));
  assert.deepEqual(withStorage({ ...full, pinnedBytes: 2 ** 50 }), summary);
  for (const invalid of [...impossible, { ...full, pinnedBytes: 2 ** 50 + 1 }])
    assert.deepEqual(withStorage(invalid), unavailable);
  assert.deepEqual(
    report(JSON.stringify({ ...counted, storage: null })),
    summary,
  );
  assert.deepEqual(report(JSON.stringify(counted), true), []);
  assert.deepEqual(report("{", true), []);
  const silent: string[] = [];
  SourcePackageArtifacts.reportUsage(
    { env: {}, reason: "disabled" },
    "packaged",
    false,
    (line) => silent.push(line),
  );
  assert.deepEqual(silent, [], "an ordinary build has no receipt to miss");
  for (const [name, text] of [
    ["missing", undefined],
    ["cut", "{"],
    ["null", "null"],
    ["oversized", JSON.stringify(counted) + " ".repeat(1 << 20)],
    ...Object.entries({
      ...Object.fromEntries(
        ["gets", "baseHits", "overlayHits", "misses", "puts", "putBytes"].map(
          (member) => [member, -1],
        ),
      ),
      gets: 7,
      truncated: "no",
      baseActionIDs: ["short"],
      overlayActionIDs: id,
      missActionIDs: [1],
      putActionIDs: Array.from({ length: 4097 }, () => id),
      storage: 1,
    }).map(([member, value]) => [
      `broken ${member}`,
      JSON.stringify({ ...counted, [member]: value }),
    ]),
    [
      "negative baseHits in a right sum",
      JSON.stringify({ ...counted, baseHits: -1, overlayHits: 6 }),
    ],
    [
      "shifted action category",
      JSON.stringify({ ...counted, baseHits: 2, overlayHits: 3 }),
    ],
    [
      "more bytes than a put can carry",
      JSON.stringify({ ...counted, putBytes: (512 << 20) + 1 }),
    ],
    [
      "too many IDs together",
      JSON.stringify({
        ...counted,
        baseActionIDs: Array.from({ length: 2048 }, () => id),
        missActionIDs: Array.from({ length: 2048 }, () => id),
      }),
    ],
    ...Object.keys(storage).map((member) => [
      `broken storage ${member}`,
      JSON.stringify({ ...counted, storage: { ...storage, [member]: -1 } }),
    ]),
  ] as [string, string | undefined][])
    assert.deepEqual(report(text), unavailable, name);

  const commit = "b".repeat(40);
  const records = file("records");
  const publisher: NodeJS.ProcessEnv = {
    TTSC_PACKAGE_ARTIFACT_HELPER: file("helper"),
    TTSC_PACKAGE_ARTIFACT_RECORD_DIR: records,
    TTSC_PACKAGE_ARTIFACT_SOURCE_COMMIT: commit,
    TTSC_PACKAGE_ARTIFACT_PACK_URL_BASE: "https://example.com/packs",
    TTSC_PACKAGE_ARTIFACT_PACK_NAME: "pack-1",
  };
  const record = (
    key: string,
    change: NodeJS.ProcessEnv = {},
    reply: answerCommands.IReply = { stdout: '{"ImportPath":"fmt"}\n' },
    maximumListingBytes?: number,
  ) => {
    const commands: answerCommands.ICommand[] = [];
    const recording = answerCommands(
      (command) => {
        commands.push(command);
        return reply;
      },
      () =>
        SourcePackageArtifacts.record({
          cwd: root,
          entry: "./cmd/plugin",
          env: { ...publisher, ...change },
          goBinary: file("go"),
          key,
          maximumListingBytes,
          pluginName: "packaged",
          projectRoot: file("project"),
          ttscVersion: "1.2.3",
        }),
    );
    return { commands, recording };
  };
  assert.deepEqual(
    record("none", { TTSC_PACKAGE_ARTIFACT_RECORD_DIR: undefined }),
    { commands: [], recording: null },
  );
  for (const [change, refusal] of [
    [{ TTSC_PACKAGE_ARTIFACT_RECORD_DIR: "records" }, /must be absolute/],
    [{ GOCACHEPROG: "own" }, /unused GOCACHEPROG/],
    [{ TTSC_PACKAGE_ARTIFACT_HELPER: "helper" }, /prebuilt cache helper/],
    [{ TTSC_PACKAGE_ARTIFACT_SOURCE_COMMIT: undefined }, /source commit/],
    [{ TTSC_PACKAGE_ARTIFACT_SOURCE_COMMIT: "b".repeat(41) }, /source commit/],
    [{ TTSC_PACKAGE_ARTIFACT_PACK_URL_BASE: undefined }, /pack URL base/],
    [{ TTSC_PACKAGE_ARTIFACT_PACK_NAME: undefined }, /safe pack name/],
    [{ TTSC_PACKAGE_ARTIFACT_PACK_NAME: "../pack" }, /safe pack name/],
  ] as [NodeJS.ProcessEnv, RegExp][])
    assert.throws(() => record("refused", change), refusal);
  assert.equal(fs.existsSync(records), false, "a refusal records nothing");

  const { commands, recording } = record("key");
  assert.ok(recording);
  const directory = path.dirname(recording.actionGraph);
  assert.equal(path.dirname(directory), records);
  assert.deepEqual(
    commands.map(({ args, binary, cwd }) => ({ args, binary, cwd })),
    [
      {
        args: [
          "list",
          "-trimpath",
          "-buildvcs=false",
          "-deps",
          "-json",
          "./cmd/plugin",
        ],
        binary: file("go"),
        cwd: root,
      },
    ],
  );
  assert.equal(commands[0]!.options.projectRoot, file("project"));
  const packages = path.join(directory, "packages.json");
  assert.equal(fs.readFileSync(packages, "utf8"), '{"ImportPath":"fmt"}\n');
  assert.deepEqual(recording, {
    actionGraph: path.join(directory, "actiongraph.json"),
    env: {
      ...publisher,
      GOCACHEPROG: `'${file("helper")}' -root '${path.join(directory, "overlay")}'`,
    },
    helper: file("helper"),
    outputDir: path.join(directory, "sealed"),
    sealArgs: [
      "-seal",
      ...["-root", path.join(directory, "overlay")],
      ...["-go", file("go")],
      ...["-actiongraph", path.join(directory, "actiongraph.json")],
      ...["-packages", packages],
      ...["-release", "1.2.3"],
      ...["-source-commit", commit],
      ...["-pack-url-base", "https://example.com/packs"],
      ...["-pack-name", "pack-1"],
      ...["-out", path.join(directory, "sealed")],
    ],
  });
  assert.throws(
    () => record("key"),
    /EEXIST.*mkdir/,
    "a record is refused before Go lists anything for it",
  );
  assert.notEqual(
    path.dirname(record("other").recording!.actionGraph),
    directory,
  );
  assert.throws(
    () => record("failed", {}, { status: 1, stderr: "no module\n" }),
    /package receipts failed: no module/,
  );
  assert.throws(
    () => record("unstarted", {}, { error: new Error("spawn ENOENT") }),
    /package receipts failed: spawn ENOENT/,
  );
  assert.ok(record("full", {}, { stdout: "éé" }, 4).recording);
  assert.throws(
    () => record("large", {}, { stdout: "ééx" }, 4),
    /exceed 256 MiB/,
  );

  const seal = (reply: answerCommands.IReply): answerCommands.ICommand[] => {
    const sent: answerCommands.ICommand[] = [];
    answerCommands(
      (command) => {
        sent.push(command);
        return reply;
      },
      () => SourcePackageArtifacts.seal(recording),
    );
    return sent;
  };
  const [sealing] = seal({ stdout: JSON.stringify({ manifestSHA256: id }) });
  assert.deepEqual(
    [sealing!.binary, sealing!.args, sealing!.env],
    [recording.helper, recording.sealArgs, recording.env],
  );
  for (const [reply, refusal] of [
    [{ status: 1, stderr: "no action" }, /sealing failed: no action/],
    [{ signal: "SIGKILL" }, /sealing failed: .*helper was ended by SIGKILL/],
    [{ error: new Error("spawn EACCES") }, /sealing failed: spawn EACCES/],
    [{ stdout: "{" }, /invalid receipt/],
    [{ stdout: "null" }, /invalid manifest digest/],
    [{ stdout: "{}" }, /invalid manifest digest/],
    [{ stdout: `{"manifestSHA256":"${id}0"}` }, /invalid manifest digest/],
    [{ stdout: '{"manifestSHA256":1}' }, /invalid manifest digest/],
  ] as [answerCommands.IReply, RegExp][])
    assert.throws(() => seal(reply), refusal);
}
