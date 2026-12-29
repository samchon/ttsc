package evidence

import (
  "crypto/sha256"
  "reflect"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcore "github.com/microsoft/typescript-go/shim/core"
)

/**
 * Verifies a pass over more inputs than a cache's limit repeats no work.
 *
 * Every Check asks for the inputs of its project in one order. A cache that
 * releases the oldest entry at its limit then releases each one just before its
 * next use, so one input too many costs all of them (#3587).
 *
 *  1. Give each resident cache one input more than its limit.
 *  2. Ask for all of them again in the same order.
 *  3. Require every second answer to be the first one.
 *
 * @evidence contracts/testing.md#behavioral-verification Each row runs one cache of the package over real inputs and compares the second answers with the first ones, or counts the scans.
 * @evidence contracts/testing.md#independent-expectations Nothing moved between the passes, so the second one owes no work, whatever the limit is.
 * @evidence contracts/testing.md#distinguishing-cases The passes repeat one order, which is the order that defeats a queue. One input more than the limit is the smallest set that does.
 * @evidence contracts/testing.md#execution-ownership TestResidentCachesAnswerBeyondTheirLimit is a Go unit entry in the native package. Each row owns its cache, parses authored text and starts no process.
 */
func TestResidentCachesAnswerBeyondTheirLimit(t *testing.T) {
  // twice asks for every input in order, and again, and counts the inputs whose
  // second answer the cache did not hold.
  twice := func(inputs int, ask func(index int) (held bool)) int {
    missed := 0
    for pass := range 2 {
      for index := range inputs {
        if held := ask(index); pass == 1 && !held {
          missed++
        }
      }
    }
    return missed
  }
  // same reports whether an input was answered with one inventory before.
  same := func(answer func(index int) *artifactInventory) func(int) bool {
    seen := map[*artifactInventory]bool{}
    return func(index int) bool {
      inventory := answer(index)
      held := seen[inventory]
      seen[inventory] = true
      return held
    }
  }

  sources := []*shimast.SourceFile{}
  for index := range 3 {
    sources = append(sources, parseTestSourceFile(t, "src/"+decimal(index)+".ts", "export interface IUnit {}\n"))
  }
  address := populationBase{}.addressOf("src/unit.ts")

  markdown := newMarkdownInventoryCacheWithLimit(2)
  disk := newDiskTypeScriptInventoryCacheWithLimit(2)
  projects := newTypeScriptInventoryCacheWithLimit(2)
  scans := newPrismaScanCache(2)
  evaluations := newGraphEvalCacheWithLimit(2)
  documents := newSwaggerCache()
  schemas := newPrismaCache()
  files := newFileRuleCleanCache()
  files.limit = 2
  for _, row := range []struct {
    name   string
    inputs int
    ask    func(index int) bool
  }{
    {"Markdown documents", 3, same(func(index int) *artifactInventory {
      return markdown.scan(address, []byte("## Rule "+decimal(index)+"\n"))
    })},
    {"TypeScript files of the disk", 3, same(func(index int) *artifactInventory {
      path := testSourcePath("src/" + decimal(index) + ".ts")
      return disk.parseAndScan(path, shimcore.ScriptKindTS, string(path), string(path), []byte("export interface IUnit {}\n"))
    })},
    {"projects", 3, same(func(index int) *artifactInventory {
      return projects.scanForProject("/"+decimal(index), address, sources[index])
    })},
    {"Prisma files", 3, func() func(int) bool {
      seen := map[uintptr]bool{}
      return func(index int) bool {
        content := []byte("model A" + decimal(index) + " {\n  id Int @id\n}\n")
        scan := scans.scan("a.prisma", prismaCapturedFile{content: content, digest: sha256.Sum256(content)})
        pointer := reflect.ValueOf(scan.Locations).Pointer()
        held := seen[pointer]
        seen[pointer] = true
        return held
      }
    }()},
    {"graph evaluations", 3, func(index int) bool {
      _, _, held := evaluations.lookup("/"+decimal(index), [32]byte{})
      if !held {
        evaluations.store("/"+decimal(index), [32]byte{}, nil, nil)
      }
      return held
    }},
    {"Swagger documents", swaggerCacheLimit + 1, func(index int) bool {
      _, held := documents.lookup(decimal(index))
      if !held {
        documents.store(decimal(index), swaggerDocumentOutcome{})
      }
      return held
    }},
    {"Prisma schemas", prismaCacheLimit + 1, func(index int) bool {
      _, held := schemas.lookup(decimal(index))
      if !held {
        schemas.store(decimal(index), prismaSetOutcome{})
      }
      return held
    }},
    {"checked files", 3, func(index int) bool {
      held := files.isTodoClean(sources[index])
      if !held {
        files.markTodoClean(sources[index])
      }
      return held
    }},
  } {
    if missed := twice(row.inputs, row.ask); missed != 0 {
      t.Errorf("%s: the second pass repeated the work of %d inputs, want 0", row.name, missed)
    }
  }
}
