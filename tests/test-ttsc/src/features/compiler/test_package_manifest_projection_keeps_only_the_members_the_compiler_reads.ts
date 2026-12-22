import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { packageManifestProjection } from "../../../../../packages/ttsc/src/internal/compilerInput";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that a manifest's projection changes with every member the compiler
 * line reads and with nothing else, and that text the compiler might decode
 * differently has none.
 *
 * A runtime build was proven by the whole text of every `package.json` the
 * compiler read, so editing `scripts` rebuilt a whole project. The projection
 * then kept the members either line reads for both, so editing `typescript`,
 * which only 7.1 reads, rebuilt a 7.0 project.
 *
 * 1. Project a manifest under 7.0, then the same manifest with members the
 *    compiler never reads edited, added, reordered or reformatted, with a
 *    byte-order mark, and with `typescript` edited.
 * 2. Edit, duplicate, re-case or escape-spell each member the compiler reads;
 *    under 7.1 `typescript` is one of them, and the two lines never project
 *    alike.
 * 3. Project text that is not a JSON object, not valid UTF-8, UTF-16, escapes a
 *    surrogate or nests past the compiler decoder's limit.
 *
 * @evidence contracts/testing.md#behavioral-verification The maintained projection runs on authored manifest bytes.
 * @evidence contracts/testing.md#independent-expectations The fields that must matter are the top-level members the pinned TypeScript-Go decoders read, recorded in `package-manifest-members.json`, to which the Go unit `TestPackageManifestMembersMatchTheDecoder` holds the linked compiler; every other member is expected not to matter.
 * @evidence contracts/testing.md#distinguishing-cases Unread members, each read member, a member only one line reads, duplicate, case and escape spellings, and every fallback shape separate a per-line syntactic projection from a union, semantic or whole-text one.
 * @evidence contracts/testing.md#execution-ownership A source unit that reads one recorded list and starts nothing.
 */
export function test_package_manifest_projection_keeps_only_the_members_the_compiler_reads(): void {
  const project = (text: string | Buffer, line: "7.1" = "7.1") =>
    packageManifestProjection(
      typeof text === "string" ? Buffer.from(text, "utf8") : text,
      line,
    );
  const base = {
    name: "app",
    version: "1.0.0",
    description: "an app",
    type: "commonjs",
    main: "lib/index.js",
    types: "lib/index.d.ts",
    exports: { ".": "./lib/index.js" },
    scripts: { build: "tsc" },
  };
  const { scripts, description, ...read } = base;
  const original = project(JSON.stringify(base, null, 2));
  assert.ok(original !== undefined);

  // Members the compiler never reads.
  for (const [label, text] of [
    [
      "scripts edited",
      JSON.stringify({ ...base, scripts: { build: "ttsc" } }, null, 2),
    ],
    [
      "member added",
      JSON.stringify({ ...base, private: true, keywords: ["x"] }, null, 2),
    ],
    [
      "unread members reordered",
      JSON.stringify({ scripts, description, ...read }, null, 2),
    ],
    // Only the top level separates members with commas here.
    [
      "reformatted between members",
      JSON.stringify(base, null, 2).replace(/,\n/g, " ,\n\n\t"),
    ],
    ["byte-order mark", "﻿" + JSON.stringify(base, null, 2)],
  ] as const)
    assert.equal(project(text), original, label);

  assert.match(original, /^7\.1:/);
  assert.equal(
    project(JSON.stringify({ ...base, scripts: { build: "ttsc" } }), "7.1"),
    project(JSON.stringify(base), "7.1"),
    "scripts edited under 7.1",
  );
  assert.notEqual(
    project(
      JSON.stringify({ ...base, typescript: { contentMapper: "./mapper.js" } }),
      "7.1",
    ),
    project(JSON.stringify(base), "7.1"),
    "typescript edited under 7.1",
  );

  // Members the compiler reads, and those it reads only inside another.
  const { nested, read: fields } = JSON.parse(
    fs.readFileSync(
      path.join(
        TestProject.WORKSPACE_ROOT,
        "packages/ttsc/test/fixtures/unit/package-manifest-members.json",
      ),
      "utf8",
    ),
  ) as { nested: string[]; read: string[] };
  assert.ok(fields.includes("exports") && nested.length !== 0);
  for (const field of nested)
    assert.equal(
      project(JSON.stringify({ ...base, [field]: { changed: field } }, null, 2)),
      original,
      field,
    );
  const seen = new Set([original]);
  for (const field of fields) {
    const edited = project(
      JSON.stringify({ ...base, [field]: { changed: field } }, null, 2),
    );
    assert.ok(edited !== undefined && !seen.has(edited), field);
    seen.add(edited);
  }
  const spelled = JSON.stringify(base, null, 2).slice(0, -2);
  for (const [label, text] of [
    ["duplicate read member", `${spelled},\n  "type": "module"\n}`],
    ["re-cased read member", `${spelled},\n  "Exports": "./other.js"\n}`],
    ["escaped read member", `${spelled},\n  "\\u0065xports": "./other.js"\n}`],
    [
      "read member reformatted",
      JSON.stringify({ ...base, exports: { ".": "./lib/index.js" } }).replace(
        '{".":',
        '{ ".":',
      ),
    ],
  ] as const) {
    const edited = project(text);
    assert.ok(edited !== undefined && edited !== original, label);
  }

  // Text the compiler might decode differently has no projection.
  for (const [label, bytes] of [
    ["array", Buffer.from("[]")],
    ["not JSON", Buffer.from('{"name": "app",}')],
    ["comment", Buffer.from('{"name": "app" /* x */}')],
    ["invalid UTF-8", Buffer.from([0x7b, 0x22, 0xff, 0x22, 0x3a, 0x31, 0x7d])],
    ["UTF-16", Buffer.from("﻿{}", "utf16le")],
    ["surrogate escape", Buffer.from('{"description": "\\ud800"}')],
    [
      "nested past the decoder limit",
      Buffer.from(`{"x": ${"[".repeat(1001)}${"]".repeat(1001)}}`),
    ],
  ] as const)
    assert.equal(project(bytes), undefined, label);
}
