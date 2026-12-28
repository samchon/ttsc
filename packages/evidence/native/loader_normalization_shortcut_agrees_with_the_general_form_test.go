package evidence

import (
  "path/filepath"
  "testing"
)

/**
 * Verifies every spelling of a module path normalizes to one identity.
 *
 * `projectPath` is the identity every module candidate and Program source is
 * keyed by, so two spellings that normalize differently become two modules. The
 * shortcut returns a path unchanged when it is already that identity; anything
 * else has to fall through.
 *
 *  1. Take clean, unclean, absolute, outside and separator-mixed spellings.
 *  2. Normalize each through the loader.
 *  3. Compare each with its authored identity.
 *
 * @evidence contracts/testing.md#behavioral-verification typeScriptLoader.projectPath must return the authored identity of nine spellings below, above and at one project root.
 * @evidence contracts/testing.md#independent-expectations Each identity is a literal of its row. A backslash separates folders on Windows alone, so that row states the answer of the platform through filepath.ToSlash.
 * @evidence contracts/testing.md#distinguishing-cases Two clean paths take the shortcut. Dot segments, a backslash, an absolute path and a path outside the root must fall through it, and an empty path stays empty.
 * @evidence contracts/testing.md#execution-ownership TestLoaderNormalizationShortcutAgreesWithTheGeneralForm is a Go unit entry of package evidence. It calls projectPath on strings in the native test process and reads no file.
 */
func TestLoaderNormalizationShortcutAgreesWithTheGeneralForm(t *testing.T) {
  root := newMemoryProject("", nil).root
  loader := newTypeScriptLoaderWithSources(root, nil, nil, evidenceInputReader{})
  for value, want := range map[string]string{
    "src/x.ts":                             "src/x.ts",
    "node_modules/@org/api/lib/index.d.ts": "node_modules/@org/api/lib/index.d.ts",
    "./src/x.ts":                           "src/x.ts",
    "src/../src/x.ts":                      "src/x.ts",
    "src//x.ts":                            "src/x.ts",
    "src\\x.ts":                            filepath.ToSlash("src\\x.ts"),
    filepath.Join(root, "src", "x.ts"):     "src/x.ts",
    "../other/x.ts":                        "../other/x.ts",
    "":                                     "",
  } {
    if got := loader.projectPath(value); got != want {
      t.Errorf("projectPath(%q) = %q, want %q", value, got, want)
    }
  }
}
