import assert from "node:assert/strict";
import path from "node:path";

/**
 * Compare the loaded Program's paths with the authored Vite alias settings and
 * the paths the project's own tsconfig declares under other keys.
 */
export function assertViteProgramPaths(
  root: string,
  paths: Record<string, string[]> | null,
  declared: Record<string, string[]> = {},
): void {
  assert.ok(paths, "the actual Program must report its compiler paths");
  // The exact key set rejects an extra generated key, and the find-only
  // trailing slash keeps its independently specified grammar: no `@trail`,
  // `@trail/` or `@trail/*` key. Vite matches a string find as the whole
  // specifier or a `/`-separated prefix, so even the file alias `@data` owns
  // `@data/*`. An alias key replaces a tsconfig key it shares; tsconfig keys
  // no alias names stay.
  assert.deepEqual(
    Object.keys(paths).sort(),
    [
      "@data",
      "@data/*",
      "@trail//*",
      "@typed",
      "@typed/*",
      ...Object.keys(declared),
    ].sort(),
  );
  for (const [key, targets] of Object.entries(declared))
    assert.deepEqual(paths[key], targets, key);
  const slash = (value: string) => value.replace(/\\/g, "/");
  assert.deepEqual(paths["@data"], [slash(path.join(root, "src/data.json"))]);
  assert.deepEqual(paths["@data/*"], [
    slash(path.join(root, "src/data.json/*")),
  ]);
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
