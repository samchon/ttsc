package linthost

import (
  "path/filepath"
  "strings"
  "sync/atomic"
  "testing"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

// TestFixCascadeUpdatesOneProgram verifies ttsc fix updates one Program from
// the files a pass wrote and reuses lint results the edit cannot reach.
//
//  1. Rewrite NEED to DONE in a.ts while b.ts imports it and c.ts does not.
//  2. Require the refresh to parse one file. The cache-scoped rule runs only
//     on a.ts in the second pass, the type-scoped rule also runs on b.ts, and
//     the unscoped rule runs on all three again.
//  3. Require a.ts to read DONE and b.ts and c.ts to keep their original text.
//
// @evidence contracts/testing.md#behavioral-verification Runs the fix command and reads the cascade refresh counts plus per-rule visit counters.
// @evidence contracts/testing.md#independent-expectations The authored DONE replacement and the import between a.ts and b.ts decide which files a second pass may lint.
// @evidence contracts/testing.md#distinguishing-cases One written file, its importer, and an unrelated file distinguish parse reuse, type-affect, and unscoped rules.
// @evidence contracts/testing.md#execution-ownership Calls the in-process fix command. No product binary is started.
func TestFixCascadeUpdatesOneProgram(t *testing.T) {
  runAlone(t)
  t.Setenv("TTSC_LINT_DISABLE_CONFIG_CACHE", "")
  t.Setenv(pluginConfigDirEnv, "")
  const (
    rewrite = "cascade-update/rewrite"
    cached  = "cascade-update/cached"
    typed   = "cascade-update/typed"
    open    = "cascade-update/open"
  )
  var cachedVisits, typedVisits, openVisits atomic.Int64
  installProjectResultFileRuleTestDouble(t, projectResultFileRuleTestDouble{
    name:  rewrite,
    scope: publicrule.FileCacheAST,
    check: func(ctx *publicrule.Context) {
      text := ctx.File.Text()
      at := strings.Index(text, "NEED")
      if at < 0 {
        return
      }
      ctx.ReportRangeFix(at, at+4, "rewrite", publicrule.TextEdit{Pos: at, End: at + 4, Text: "DONE"})
    },
  })
  installProjectResultFileRuleTestDouble(t, projectResultFileRuleTestDouble{
    name:  cached,
    scope: publicrule.FileCacheAST,
    check: func(*publicrule.Context) { cachedVisits.Add(1) },
  })
  installProjectResultFileRuleTestDouble(t, projectResultFileRuleTestDouble{
    name:             typed,
    scope:            publicrule.FileCacheTypes,
    needsTypeChecker: true,
    check:            func(*publicrule.Context) { typedVisits.Add(1) },
  })
  installProjectResultFileRuleTestDouble(t, projectResultFileRuleTestDouble{
    name:  open,
    check: func(*publicrule.Context) { openVisits.Add(1) },
  })

  root := writeCascadeProject(t, map[string]string{
    "a.ts": "export const marker = \"NEED\";\n",
    "b.ts": "import { marker } from \"./a\";\nexport const used = marker;\n",
    "c.ts": "export const alone = 1;\n",
  })
  seedLintRules(t, root, map[string]string{
    rewrite: "error",
    cached:  "error",
    typed:   "error",
    open:    "error",
  })
  passes := []cascadePass{}
  previous := cascadeObserved
  cascadeObserved = &passes
  t.Cleanup(func() { cascadeObserved = previous })

  code, stdout, stderr := runCommand(t, []string{"fix", "--cwd", root, "--plugins-json", lintManifest(t)})
  if code != 0 {
    t.Fatalf("fix code=%d stdout=%q stderr=%q", code, stdout, stderr)
  }
  if len(passes) != 1 || passes[0].Parsed != 1 {
    t.Fatalf("refreshes = %+v, want one pass that parsed 1 file", passes)
  }
  // Pass 1 walks all three files. Pass 2 walks a.ts for the cache-scoped rule,
  // a.ts and its importer b.ts for the type-scoped rule, and every file for
  // the unscoped rule.
  if cachedVisits.Load() != 4 || typedVisits.Load() != 5 || openVisits.Load() != 6 {
    t.Fatalf("visits cached=%d typed=%d open=%d, want 4, 5, 6", cachedVisits.Load(), typedVisits.Load(), openVisits.Load())
  }
  assertFileText(t, filepath.Join(root, "src", "a.ts"), "export const marker = \"DONE\";\n")
  assertFileText(t, filepath.Join(root, "src", "b.ts"), "import { marker } from \"./a\";\nexport const used = marker;\n")
  assertFileText(t, filepath.Join(root, "src", "c.ts"), "export const alone = 1;\n")
}

func writeCascadeProject(t *testing.T, files map[string]string) string {
  t.Helper()
  root := t.TempDir()
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{
  "compilerOptions": {"skipDefaultLibCheck": true, "target": "ES2022", "module": "commonjs", "strict": true, "rootDir": "src", "outDir": "dist"},
  "include": ["src"]
}
`)
  for name, text := range files {
    writeFile(t, filepath.Join(root, "src", name), text)
  }
  return root
}
