import assert from "node:assert/strict";
import path from "node:path";

/** Compare the loaded Program's paths with the authored Vite alias settings. */
export function assertViteProgramPaths(
  root: string,
  paths: Record<string, string[]> | null,
): void {
  assert.ok(paths, "the actual Program must report its compiler paths");
  // The exact key set rejects an extra generated key, and the find-only
  // trailing slash keeps its independently specified grammar: no `@trail`,
  // `@trail/` or `@trail/*` key.
  assert.deepEqual(Object.keys(paths).sort(), [
    "@data",
    "@trail//*",
    "@typed",
    "@typed/*",
  ]);
  const slash = (value: string) => value.replace(/\\/g, "/");
  assert.deepEqual(paths["@data"], [slash(path.join(root, "src/data.json"))]);
  assert.deepEqual(paths["@typed"], [
    slash(path.join(root, "src/type-population")),
    slash(path.resolve("/src/type-population")),
  ]);
  assert.deepEqual(paths["@typed/*"], [
    slash(path.join(root, "src/type-population/*")),
    slash(path.resolve("/src/type-population/*")),
  ]);
  assert.deepEqual(paths["@trail//*"], [
    slash(path.join(root, "src/type-population/*")),
  ]);
}
