import crypto from "node:crypto";

/**
 * What `go mod edit -json` answers for a `go.mod` this package ships, or
 * `undefined` for any other bytes, which Go must read.
 *
 * Every plugin build writes a workspace over the shims, the bridges and the
 * ttsc module, so a launch without recorded answers started Go once for each of
 * those 37 files (samchon/ttsc#2301).
 *
 * A manifest is recognized by its Git blob ID, never by its path: an edited
 * copy is not in the table. `git ls-files -s` lists the IDs, and
 * `test_shipped_go_mod_manifests_need_no_go_tool` prints the row of a manifest
 * that changed.
 *
 * @param bytes The manifest as read from disk.
 * @evidence contracts/common.md#principled-implementation A module path and its replacements are a function of the manifest bytes, so a table keyed by content answers exactly the files it was made from and no other.
 * @evidence contracts/common.md#clear-and-simple-design One lookup over one table of rows; expanding a row builds the same directives Go prints.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Nothing is parsed or guessed: unknown bytes answer undefined and Go reads them.
 * @evidence contracts/common.md#meaningful-documentation Native prose states the cost, the content key and how a row is renewed.
 * @evidence contracts/portability.md#os-neutral-implementation Shipped manifests keep LF on every system; a file whose line ends were converted is unknown and goes to Go.
 * @evidence contracts/performance.md#efficient-algorithms One digest of a file of at most a few kilobytes and one property lookup replace a process start.
 * @evidence contracts/performance.md#reuse-equivalent-work The parse made when the package was written serves every launch.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The table is constant and each result belongs to its caller.
 */
export function shippedGoModSyntax(bytes: Buffer):
  | {
      modulePath: string;
      directives: { Old: { Path: string }; New: { Path: string } }[];
    }
  | undefined {
  const id = crypto
    .createHash("sha1")
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest("hex");
  if (id === TTSC_MODULE)
    return {
      modulePath: "github.com/samchon/ttsc/packages/ttsc",
      directives: [
        ...SHIM_REPLACEMENTS.map((name) =>
          replace(SHIM + name, "./shim/", name),
        ),
        ...Object.values(BRIDGES).map((name) =>
          replace(BRIDGE + name, "./bridge/", name),
        ),
      ],
    };
  if (Object.prototype.hasOwnProperty.call(BRIDGES, id))
    return { modulePath: BRIDGE + BRIDGES[id]!, directives: [] };
  if (!Object.prototype.hasOwnProperty.call(SHIMS, id)) return undefined;
  const [name, ...replaced] = SHIMS[id]!;
  const up = "../".repeat(name.split("/").length + 1);
  return {
    modulePath: SHIM + name,
    directives: replaced.map((other) =>
      replace(BRIDGE + other, `${up}bridge/`, other),
    ),
  };
}

function replace(module: string, directory: string, name: string) {
  return { Old: { Path: module }, New: { Path: directory + name } };
}

const SHIM = "github.com/microsoft/typescript-go/shim/";
const BRIDGE = "github.com/microsoft/TypeScript/tsc/shim/";

/** `packages/ttsc/go.mod`, which replaces these shims, then every bridge. */
const TTSC_MODULE = "a66b2502237171010e9520f5d045dbe0962e437a";
const SHIM_REPLACEMENTS = [
  "ast",
  "astnav",
  "bundled",
  "checker",
  "compiler",
  "core",
  "diagnosticwriter",
  "lsp",
  "parser",
  "printer",
  "scanner",
  "stringutil",
  "tsoptions",
  "tspath",
  "vfs",
  "vfs/cachedvfs",
  "vfs/osvfs",
];

/** `packages/ttsc/bridge/<name>/go.mod`, which replaces nothing. */
const BRIDGES: Record<string, string> = {
  "4b4972c707494e4c07f3b1ffb0a6fe29c0eb0d07": "ast",
  "4de4f13ae2f7db672a026233796e12ad82332cdc": "astnav",
  "90905b21851b3a60b9473544656350fa1067e639": "bundled",
  cc92d05179c1a58041c834b0fdeecae72eecdfdb: "checker",
  ef727630739bea2d1eaf0ce6e58e9600d7d90f63: "compiler",
  d4128d0459a26ed445ded78ee9288ad98ff788b9: "core",
  "439a0726b7bd4f59746a5b454cb2df5816f8a340": "diagnosticwriter",
  e656b2be2c26b03bbf6c63601e8779b5e40f0f6b: "lsp",
  "62e1f2109db344e1b574f3f8f2538065a2a87d89": "parser",
  "1532822e30bbd3319d1346bee7d63f93d1a8b4e0": "printer",
  "012ca895bd7d4c6ed80e156d3d6131713e34ed83": "scanner",
  e42b0067ae8183a3a2c4c302a119026dd2c0631a: "stringutil",
  a343cb5a9ae1e31666e79f55b54a44101bab5190: "transformers",
  "6069ffea8a6986fa4b4ebb75da338de08a61708d": "tsoptions",
  "10c8c56d3e14b1426e8b2790517a1fce3667f290": "tspath",
  "79acd5197642963cea80e265d66c9805ffa34dfb": "vfs",
  "8c502d7278620ec159a930eb65f0830a0039faba": "vfs/cachedvfs",
  c297ce7fc7720aa0c2c9c47f69e85a7e417c0e78: "vfs/osvfs",
};

/** `packages/ttsc/shim/<name>/go.mod`, then the bridges it replaces, in order. */
const SHIMS: Record<string, [name: string, ...replaced: string[]]> = {
  c0b95c43bf8dd2f10af308f7d04731f62fc86461: ["ast", "ast", "tspath", "core"],
  "9eee9a8d79e71fe3edaee4ed2774d37e01c3f37c": ["astnav", "ast", "astnav"],
  b332c399057a1c77ad483d7586c4f9cafa3c2157: [
    "bundled",
    "bundled",
    "tspath",
    "vfs",
  ],
  "32c16617163779791c589f0e2dc2e3d21fe5c0c9": [
    "checker",
    "ast",
    "checker",
    "printer",
  ],
  a6059cd99d53a0ccec6503782ac54fb7487bc6e3: [
    "compiler",
    "ast",
    "compiler",
    "core",
    "printer",
    "transformers",
    "tspath",
    "vfs",
    "tsoptions",
  ],
  a5eea55bc70d836419ac31e3fcb06b4f034632b0: ["core", "core", "tspath"],
  "448e299b6a6bb72369950dc4c545952b2ba66de3": [
    "diagnosticwriter",
    "ast",
    "diagnosticwriter",
  ],
  "4779d3d65d470e8426dec8ae6a912d5ebcd799a0": ["lsp", "lsp"],
  "249b122f4030ed4715724c082c126a097e2a3191": [
    "parser",
    "ast",
    "core",
    "parser",
  ],
  "65391e9495c7f2bcacc2d4687a05290db6407432": [
    "printer",
    "ast",
    "core",
    "printer",
  ],
  "3a1f8171c53684e69d511055816040f99202c387": [
    "scanner",
    "ast",
    "core",
    "scanner",
  ],
  fb7818e8d554feb39ecca9625c4c3d1dc73f78f6: ["stringutil", "stringutil"],
  "57e05611f14752f63f1d51d5b4b3e99db7c32128": [
    "transformers",
    "transformers",
    "ast",
    "printer",
  ],
  "4421bc9a15fd94e66cabf9adae960abb4dc48a0d": [
    "tsoptions",
    "ast",
    "core",
    "tsoptions",
    "tspath",
    "vfs",
  ],
  "9bbf03b27759958d894809d71ddbfcb99949ffb1": ["tspath", "tspath"],
  "1dd57a6d75a59c1a29171ffe09ff67d88b9b686f": ["vfs", "tspath", "vfs"],
  ff53daa80f08b4119df91cca5b9f7caaacd86752: [
    "vfs/cachedvfs",
    "vfs",
    "vfs/cachedvfs",
  ],
  e202b4c243d0a6d076583e4d5129c7540ab14ba2: [
    "vfs/osvfs",
    "vfs",
    "vfs/osvfs",
    "tspath",
  ],
};
