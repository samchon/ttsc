import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ITtscCompilerTransformation } from "ttsc";

import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { transformFilesystem } from "../../../../../packages/unplugin/src/core/transform/cache/transformFilesystem";
import { normalizeGraphInputObservation } from "../../../../../packages/unplugin/src/core/transform/envelope/normalizeGraphInputObservation";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { createHostPathIdentityContext } from "../../../../../packages/unplugin/src/core/transform/filesystem/createHostPathIdentityContext";
import { nativeInputPredicateMatches } from "../../../../../packages/unplugin/src/core/transform/inputs/nativeInputPredicateMatches";
import { nativeInputPredicatesHold } from "../../../../../packages/unplugin/src/core/transform/validation/nativeInputPredicatesHold";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

type Predicate = NonNullable<
  ITtscCompilerTransformation.IInputObservation["nativePredicates"]
>[number];

/**
 * Verifies the witness of a native plugin's input holds for the bytes, the
 * kind or the listing that it recorded, and for nothing that cannot be read.
 *
 * A native plugin reads its config by itself, so this witness alone tells when
 * a generation is out of date. A witness that holds without a look keeps an old
 * output in force.
 *
 * 1. Replay a file, an entry, a folder, an optional file and a folder with a link,
 *    as recorded and after an edit of each.
 * 2. Replay each with an unstable identity, and read one of an unknown version.
 * 3. Replay a listing through views without link targets or raw names.
 * 4. Ask the gate of a kept generation before, during and after an edit.
 *
 * @evidence contracts/testing.md#behavioral-verification nativeInputPredicateMatches and nativeInputPredicatesHold run over real files through the view that a cache creates.
 * @evidence contracts/testing.md#independent-expectations Each digest is the SHA-256 of the bytes that the protocol documents: the raw file with its byte order mark, the kind of an entry, or the sorted names with their kinds.
 * @evidence contracts/testing.md#distinguishing-cases Content against kind, a present against an absent optional file, a new name, a deleted link, a supplied against a missing reader, and an unstable or unknown witness.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary folder with a directory link. No plugin and no compiler run; the record of a refusal is owned by test_a_refused_directory_replay_is_traced_without_another_look.
 */
export function test_a_native_predicate_holds_only_for_the_bytes_it_recorded(): void {
  const body = Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]),
    Buffer.from("{}"),
  ]);
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "config.json": body.toString("utf8"),
      "members/a": "a",
      "members/z/.keep": "",
    }),
  );
  const config = path.join(root, "config.json");
  const members = path.join(root, "members");
  const links = path.join(root, "links");
  const optional = path.join(root, "optional.json");
  const target = path.join(members, "z");
  const link = () =>
    fs.symlinkSync(
      target,
      path.join(links, "alias"),
      process.platform === "win32" ? "junction" : "dir",
    );
  fs.mkdirSync(links);
  link();
  const witness = (
    kind: Predicate["kind"],
    recorded: string | Buffer,
    realpath: string | null,
    scope: Predicate["scope"] = "watch",
  ): Predicate => ({
    digest: createHash("sha256").update(recorded).digest("hex"),
    identityStable: true,
    kind,
    realpath,
    scope,
    version: 1,
  });
  const file = witness("file", body, config);
  const entry = witness("entry", "file\0", config, "cache");
  const folder = witness(
    "directory",
    "a\0file\0\0z\0directory\0",
    members,
  );
  const linked = witness("directory", `alias\0symlink\0${target}`, links);
  const absent = witness("optional-file", "missing\0", null, "cache");

  const view = transformFilesystem(createTtscTransformCache());
  const identities = createHostPathIdentityContext(
    DEFAULT_FILESYSTEM_OPERATIONS,
  );
  const holds = (location: string, predicate: Predicate, through = view) =>
    nativeInputPredicateMatches(location, predicate, through, identities);
  const ledger = new TestFailureLedger();

  for (const [name, location, predicate, edit, restore, afterwards] of [
    [
      "a file",
      config,
      file,
      () => fs.writeFileSync(config, "changed"),
      () => fs.writeFileSync(config, body),
      false,
    ],
    [
      "the kind of an entry, whatever its content is",
      config,
      entry,
      () => fs.writeFileSync(config, "changed"),
      () => fs.writeFileSync(config, body),
      true,
    ],
    [
      "a folder",
      members,
      folder,
      () => fs.writeFileSync(path.join(members, "new"), "new"),
      () => fs.rmSync(path.join(members, "new")),
      false,
    ],
    [
      "a folder with a link",
      links,
      linked,
      () => fs.unlinkSync(path.join(links, "alias")),
      link,
      false,
    ],
    [
      "an optional file that is absent",
      optional,
      absent,
      () => fs.writeFileSync(optional, "present"),
      () => fs.rmSync(optional),
      false,
    ],
  ] as const)
    ledger.row(name, () => {
      assert.equal(holds(location, predicate), true, "as recorded");
      assert.equal(
        holds(location, { ...predicate, identityStable: false }),
        false,
        "its identity moved while it was read",
      );
      assert.equal(
        normalizeGraphInputObservation(
          { nativePredicates: [{ ...predicate, version: 2 }] },
          process.platform,
        ),
        undefined,
        "another version has other rules",
      );
      edit();
      try {
        assert.equal(holds(location, predicate), afterwards, "after an edit");
      } finally {
        restore();
      }
      assert.equal(holds(location, predicate), true, "as it was again");
    });

  ledger.row("the readers that a cache was given", () => {
    let targets = 0;
    let listings = 0;
    const supplied = transformFilesystem(
      createTtscTransformCache({
        readlink: (location) => {
          targets++;
          return fs.readlinkSync(location, { encoding: "buffer" });
        },
        readdirRaw: (location) => {
          listings++;
          return fs.readdirSync(location, {
            encoding: "buffer",
            withFileTypes: true,
          });
        },
      }),
    );
    assert.equal(holds(links, linked, supplied), true);
    assert.ok(targets > 0, "the link is read through them");
    assert.equal(
      listings > 0,
      process.platform !== "win32",
      "names are bytes on POSIX, and text on Windows",
    );
  });
  ledger.row("a view that cannot read a link", () =>
    assert.equal(
      holds(
        links,
        linked,
        transformFilesystem(createTtscTransformCache({ readlink: undefined })),
      ),
      false,
    ),
  );
  ledger.row("a view that cannot list names as bytes", () =>
    assert.equal(
      holds(
        members,
        folder,
        transformFilesystem(
          createTtscTransformCache({ readdirRaw: undefined }),
        ),
      ),
      process.platform === "win32",
    ),
  );

  ledger.row("the gate of a kept generation", () => {
    const observation = normalizeGraphInputObservation(
      { nativePredicates: [file] },
      process.platform,
    );
    assert.ok(observation);
    // The gate reads the root and the result alone, so the rest is left out.
    const cached = {
      inputHashes: {},
      projectRoot: root,
      result: {
        type: "success",
        typescript: {},
        graph: {
          configs: [],
          edges: {},
          globals: [],
          inputObservations: { "config.json": observation },
        },
      },
      tsconfig: path.join(root, "tsconfig.json"),
    } as unknown as TtscCachedProjectTransform;
    assert.equal(nativeInputPredicatesHold(cached), true);
    fs.writeFileSync(config, "changed");
    assert.equal(nativeInputPredicatesHold(cached), false);
    fs.writeFileSync(config, body);
    assert.equal(nativeInputPredicatesHold(cached), true);
  });
  ledger.throwIfFailed("the witness of a native input");
}
