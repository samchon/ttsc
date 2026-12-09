import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { packageManifestProjection } from "../../../../../packages/ttsc/src/internal/compilerInput";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a manifest's projection under each compiler line changes with every
 * top-level member that line's pinned manifest decoder reads, and with no
 * member only the other line reads.
 *
 * The projection keeps a fixed list of members, and its unit test restates the
 * same list, so a compiler whose decoder reads one more member was proven by a
 * projection that ignored it: an edit of that member served a stale build. Its
 * repair kept the union for both lines, so an edit of a member only 7.1 reads
 * rebuilt a 7.0 project.
 *
 * 1. Read the version each compiler target pins from its Go module file, and the
 *    source of that version's `internal/packagejson` through the Go module
 *    cache.
 * 2. Collect the top-level member names its `Parse` decodes: the tagged fields of
 *    the value it decodes into, through every embedded struct.
 * 3. Under that target's line, editing each such member changes the projection,
 *    while a member only a nested decoder value declares, or only the other
 *    line's decoder reads, does not.
 *
 * @evidence contracts/testing.md#behavioral-verification The maintained projection runs on manifests that edit each member the pinned TypeScript-Go sources decode.
 * @evidence contracts/testing.md#independent-expectations The member names are read from the compiler sources each target pins, never from a restated list.
 * @evidence contracts/testing.md#distinguishing-cases Both compiler targets are read; the 7.1 decoder reads a member the 7.0 one does not, which must matter under 7.1 and not under 7.0, and nested member names stand apart from top-level ones.
 * @evidence contracts/testing.md#execution-ownership The Go toolchain resolves the pinned module sources from an owned temporary directory outside any Go workspace; the test writes nothing else.
 */
export function test_package_manifest_projection_covers_every_member_the_pinned_decoders_read(): void {
  const project = (manifest: object, line: "7.0" | "7.1"): string | undefined =>
    packageManifestProjection(
      Buffer.from(JSON.stringify(manifest, null, 2)),
      line,
    );
  const base = {
    name: "app",
    version: "1.0.0",
    description: "an app",
    scripts: { build: "tsc" },
  };
  const targets = [
    ["7.0", "shim/ast/go.mod", "github.com/microsoft/typescript-go"],
    [
      "7.1",
      "targets/7.1/bridge/ast/go.mod",
      "github.com/microsoft/TypeScript/tsc",
    ],
  ] as const;
  const decoded = targets.map(([line, goMod, module]) => {
    const sources = decoderSources(goMod, module);
    return { line, module, sources, read: topLevelMembers(sources) };
  });
  for (const { line, module, sources, read } of decoded) {
    const original = project(base, line);
    assert.ok(original !== undefined);
    assert.ok(read.includes("exports"), `${module} decodes exports`);
    for (const member of read)
      assert.notEqual(
        project({ ...base, [member]: { edited: member } }, line),
        original,
        `${module} reads ${member}`,
      );
    // What only the other line's decoder reads is no member of this one.
    const others = decoded
      .filter((other) => other.line !== line)
      .flatMap((other) => other.read);
    for (const member of [
      ...nestedOnlyMembers(sources, read),
      ...others.filter(
        (name) =>
          !read.some((member) => member.toLowerCase() === name.toLowerCase()),
      ),
    ])
      assert.equal(
        project({ ...base, [member]: { edited: member } }, line),
        original,
        `${module} never reads a top-level ${member}`,
      );
  }
}

/** The non-test Go sources of the pinned module's `internal/packagejson`. */
function decoderSources(goMod: string, module: string): string {
  const pins = fs.readFileSync(
    path.join(TestProject.WORKSPACE_ROOT, "packages", "ttsc", goMod),
    "utf8",
  );
  const version = new RegExp(
    `${module.replace(/[.\\/]/g, "\\$&")}\\s+(v\\S+)`,
  ).exec(pins)?.[1];
  assert.ok(version !== undefined, `${goMod} pins ${module}`);
  const outside = TestProject.tmpdir("ttsc-decoder-source-");
  const downloaded = spawnSync(
    "go",
    ["mod", "download", "-json", `${module}@${version}`],
    {
      cwd: outside,
      encoding: "utf8",
      env: { ...process.env, GOWORK: "off", GOFLAGS: "" },
      windowsHide: true,
    },
  );
  assert.equal(downloaded.status, 0, downloaded.stderr);
  const directory = path.join(
    (JSON.parse(downloaded.stdout) as { Dir: string }).Dir,
    "internal",
    "packagejson",
  );
  return fs
    .readdirSync(directory)
    .filter((name) => name.endsWith(".go") && !name.endsWith("_test.go"))
    .map((name) => fs.readFileSync(path.join(directory, name), "utf8"))
    .join("\n");
}

/**
 * The member names `Parse` decodes at the top level: the fields of the value it
 * decodes into, an inline struct or a named one, through embedded structs.
 */
function topLevelMembers(sources: string): string[] {
  const parse = /func Parse\([^)]*\)[^{]*\{([\s\S]*?)\n\}/.exec(sources)?.[1];
  assert.ok(parse !== undefined, "the decoder declares Parse");
  const inline = /var \w+ struct \{([\s\S]*?)\n\t\}/.exec(parse)?.[1];
  const named = /var \w+ (\w+)\n/.exec(parse)?.[1];
  assert.ok(inline !== undefined || named !== undefined, parse);
  return membersOf(sources, inline ?? structBody(sources, named!));
}

/** The member names a struct body declares, through embedded structs. */
function membersOf(sources: string, body: string): string[] {
  return body
    .split("\n")
    .map((line) => line.replace(/\/\/.*$/, "").trim())
    .filter((line) => line !== "")
    .flatMap((line) => {
      if (/^\w+$/.test(line))
        return membersOf(sources, structBody(sources, line));
      const tag = /`json:"([^",]*)/.exec(line)?.[1];
      if (tag === "-") return [];
      return [tag !== undefined && tag !== "" ? tag : line.split(/\s+/)[0]!];
    });
}

/** The body of the named struct type the sources declare. */
function structBody(sources: string, name: string): string {
  const body = new RegExp(`type ${name} struct \\{([\\s\\S]*?)\\n\\}`).exec(
    sources,
  )?.[1];
  assert.ok(body !== undefined, `the decoder declares ${name}`);
  return body;
}

/** Member names a decoder struct declares that `Parse` never reads at the top. */
function nestedOnlyMembers(sources: string, read: string[]): string[] {
  const all = [...sources.matchAll(/`json:"([^",]+)/g)]
    .map((match) => match[1]!)
    .filter((name) => name !== "-");
  return [...new Set(all)].filter(
    (name) =>
      !read.some((member) => member.toLowerCase() === name.toLowerCase()),
  );
}
