package evidence

import (
  "encoding/json"
  "errors"
  "io"
  "io/fs"
  "os"
  "os/exec"
  "path"
  "path/filepath"
  "slices"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  "github.com/samchon/ttsc/packages/lint/rule"
)

// schemaReads counts the schema files a Check reads through its host, and the
// listings of their directory.
type schemaReads struct {
  rule.ProjectInputReader
  count    int
  listings int
}

func (inputs *schemaReads) ReadDir(name string) ([]os.DirEntry, error) {
  if filepath.Base(name) == "prisma" {
    inputs.listings++
  }
  return inputs.ProjectInputReader.ReadDir(name)
}

func (inputs *schemaReads) WalkDir(name string, visit fs.WalkDirFunc) error {
  return rule.WalkProjectInputs(inputs, name, visit)
}

func (inputs *schemaReads) ReadFile(name string) ([]byte, error) {
  if strings.HasSuffix(name, ".prisma") {
    inputs.count++
  }
  return inputs.ProjectInputReader.ReadFile(name)
}

/**
 * Verifies one Check composes one Prisma schema, whichever of its populations
 * are claims and whichever are references (#2453).
 *
 * The claims used to be parsed without the files a reference adds. That cost a
 * second process and refused a relation to a model of those files.
 *
 * 1. Supply a parser that refuses `Sale` without the file of `Seller`.
 * 2. Check claims and references over parts of that schema.
 * 3. Count processes, listings, reads and scans, then edit a source and a schema file.
 *
 * @evidence contracts/testing.md#behavioral-verification graphRule.Check runs over temporary files with a supplied process. Every step compares its findings, the processes it asked, the listings of the schema directory, the schema files it read and the files it scanned.
 * @evidence contracts/testing.md#independent-expectations The files of a Prisma schema share one namespace, so a valid schema needs one process however it is divided. Its directory is listed once and each file read once per Check, and each text is scanned once. All counts and messages are literals.
 * @evidence contracts/testing.md#distinguishing-cases A claim on one file beside a reference on all of them is compared with a claim that turns out inactive, once beside an active reference and once with a reference of its own that is refused or holds a misplaced tag. A failed loader is asked once. A syntax error outside the claim is the only finding and costs one process, because the text of the claim shows its model, while a withdrawn model, a claim of columns and a claim without a model still ask the parser. A reference of an inactive claim starts nothing, and a finding follows a file that was renamed or that moved while it was parsed.
 * @evidence contracts/testing.md#execution-ownership TestPrismaSchemaIsComposedOncePerCheck is a Go unit entry in the native test process. The parser is a function, so no process starts.
 */
func TestPrismaSchemaIsComposedOncePerCheck(t *testing.T) {
  const (
    sale   = "/// @evidence docs/a.md#a Stored here.\nmodel Sale {\n  id Int @id\n  seller Seller\n}\n"
    seller = "model Seller {\n  id Int @id\n}\n"
    broken = "model Seller {\n"
    lost   = "// @evidence docs/a.md#a Lost.\n"
    empty  = "enum Kind {\n  A\n}\n"
    kept   = "model Kept {\n  id Int @id\n}\n"
    run    = "/**\n * @evidence prisma:Sale Reads it.\n * @evidence prisma:Seller Reads it.\n */\nexport function run(): void {}\n"

    reader   = `{"type":"typescript","files":["src/*.ts"],"symbol":"function","reference":{"type":"prisma","files":["prisma/s*.prisma"],"symbol":"model"}}`
    document = `"reference":{"type":"markdown","files":["docs/*.md"],"symbol":"h2"}`
  )
  claim := func(file, reference string) string {
    return `{"type":"prisma","files":["prisma/` + file + `.prisma"],"symbol":"model",` + reference + `}`
  }
  misplaced := func(file string, line int) string {
    return "Evidence tag at prisma/" + file + ".prisma:" + decimal(line) + " sits in a '//' line comment, which Prisma discards rather than attaching to the declaration below it. Write the citation on a '///' or '/* */' documentation comment directly above the model, column, or relation it grounds."
  }
  type step struct {
    name     string
    edit     func(g *residentGraph)
    work     [3]int
    findings []string
  }
  for _, c := range []struct {
    name   string
    claims []string
    files  map[string]string
    fails  bool
    // moves is what seller.prisma holds once the parser runs.
    moves string
    steps []step
  }{
    {name: "a claim on a part of the referenced schema", claims: []string{claim("sale", document), reader}, steps: []step{
      {name: "first", work: [3]int{1, 2, 2}},
      {name: "again", work: [3]int{0, 2, 0}},
      {name: "another source", edit: func(g *residentGraph) { g.source("src/run.ts", run+"const later = 1;\n") }, work: [3]int{0, 2, 0}},
      {name: "one schema file", edit: func(g *residentGraph) { g.write("prisma/seller.prisma", "\n"+seller) }, work: [3]int{1, 2, 1}},
    }},
    {name: "an inactive claim beside a reference", claims: []string{claim("empty", document), reader},
      files: map[string]string{"prisma/empty.prisma": empty}, steps: []step{
        {name: "first", work: [3]int{1, 3, 3}},
      }},
    {name: "an inactive claim whose reference is refused", claims: []string{claim("empty", `"reference":{"type":"prisma","files":["prisma/sale.prisma"],"symbol":"model"}`)},
      files: map[string]string{"prisma/empty.prisma": empty}, steps: []step{
        {name: "first", work: [3]int{2, 2, 1}},
        {name: "again", work: [3]int{0, 2, 0}},
      }},
    {name: "a withdrawn model whose reference is refused", claims: []string{claim("empty", `"reference":{"type":"prisma","files":["prisma/sale.prisma"],"symbol":"model"}`)},
      files: map[string]string{"prisma/empty.prisma": "/// @internal\n" + kept}, steps: []step{
        {name: "first", work: [3]int{2, 2, 1}},
      }},
    {name: "a claim of columns whose reference is refused", claims: []string{strings.Replace(claim("empty", `"reference":{"type":"prisma","files":["prisma/sale.prisma"],"symbol":"model"}`), `"model"`, `"column"`, 1)},
      files: map[string]string{"prisma/empty.prisma": kept}, steps: []step{
        {name: "first", work: [3]int{2, 2, 1}},
      }},
    {name: "an inactive claim whose reference holds a misplaced tag", claims: []string{claim("empty", `"reference":{"type":"prisma","files":["prisma/seller.prisma"],"symbol":"model"}`)},
      files: map[string]string{"prisma/empty.prisma": empty, "prisma/seller.prisma": lost + seller}, steps: []step{
        {name: "first", work: [3]int{1, 2, 2}},
      }},
    {name: "a loader that fails", claims: []string{claim("sale", document), reader}, fails: true, steps: []step{
      {name: "first", work: [3]int{1, 2, 0}, findings: []string{
        "Evidence graph could not run its Prisma schema loader: exit status 1. Prisma references require Node.js and a resolvable @prisma/prisma-schema-wasm.",
      }},
    }},
    {name: "a syntax error outside the claim", claims: []string{claim("sale", document), reader},
      files: map[string]string{"prisma/seller.prisma": broken}, steps: []step{
        {name: "first", work: [3]int{1, 2, 1}, findings: []string{
          "Evidence graph could not parse the configured Prisma schema: Unexpected token. Fix the schema so Prisma can read it.",
        }},
      }},
    {name: "a reference of a claim that selects nothing", claims: []string{strings.Replace(reader, "src/", "none/", 1)}, steps: []step{
      {name: "first"},
    }},
    {name: "a renamed schema file", claims: []string{reader}, files: map[string]string{"prisma/seller.prisma": lost + seller}, steps: []step{
      {name: "first", work: [3]int{1, 2, 2}, findings: []string{misplaced("seller", 1)}},
      {name: "renamed", edit: func(g *residentGraph) {
        g.remove("prisma/seller.prisma")
        g.write("prisma/shop.prisma", lost+seller)
      }, work: [3]int{1, 2, 1}, findings: []string{misplaced("shop", 1)}},
    }},
    {name: "a schema file that moves while it is parsed", claims: []string{reader}, files: map[string]string{"prisma/seller.prisma": lost + seller},
      moves: "\n" + lost + seller, steps: []step{
        {name: "first", work: [3]int{1, 4, 2}, findings: []string{misplaced("seller", 2)}},
      }},
  } {
    t.Run(c.name, func(t *testing.T) {
      previousSchemas, previousScans := prismaSchemas, prismaScans
      prismaSchemas, prismaScans = newPrismaCache(), newPrismaScanCache(0)
      t.Cleanup(func() { prismaSchemas, prismaScans = previousSchemas, previousScans })
      reads := &schemaReads{ProjectInputReader: rule.NewProjectInputTrace(nil)}
      g := &residentGraph{t: t, root: linkedPopulationWorkspace(t), sources: map[string]*shimast.SourceFile{}, host: reads}
      g.options = json.RawMessage(`{"claims":[` + strings.Join(c.claims, ",") + `]}`)
      g.write("docs/a.md", "## A\n")
      g.write("prisma/sale.prisma", sale)
      g.write("prisma/seller.prisma", seller)
      g.source("src/run.ts", run)
      for relative, content := range c.files {
        g.write(relative, content)
      }
      processes := 0
      g.bridge = evidenceBridgeEdge{lookPath: noProcess.lookPath, run: func(command *exec.Cmd) error {
        processes++
        if c.fails {
          return errors.New("exit status 1")
        }
        var request prismaNormalizationRequest
        if err := json.NewDecoder(command.Stdin).Decode(&request); err != nil {
          return err
        }
        if c.moves != "" {
          g.write("prisma/seller.prisma", c.moves)
        }
        files := request.Sets[0].Files
        digest := prismaContentDigest(g.root, files)
        models, names, problem := []prismaModel{}, map[string]bool{}, ""
        for _, file := range files {
          if name := map[string]string{"sale.prisma": "Sale", "seller.prisma": "Seller", "shop.prisma": "Seller"}[path.Base(file)]; name != "" {
            models = append(models, prismaModel{Name: name})
            names[name] = true
          }
        }
        if names["Sale"] && !names["Seller"] {
          problem = "Seller is not a type"
        }
        if names["Seller"] && c.files["prisma/seller.prisma"] == broken {
          problem = "Unexpected token"
        }
        result := prismaNormalizationResult{}
        if problem != "" {
          result.Problems = []prismaSetProblem{{ID: prismaSetID, Digest: digest, Message: problem}}
        } else {
          result.Documents = []prismaSetInventory{{ID: prismaSetID, Digest: digest, Models: models}}
        }
        answer, err := json.Marshal(result)
        if err != nil {
          return err
        }
        _, err = io.WriteString(command.Stdout, string(answer))
        return err
      }}
      for _, step := range c.steps {
        if step.edit != nil {
          step.edit(g)
        }
        reads.count, reads.listings, processes = 0, 0, 0
        scans := prismaScans.scans.Load()
        reporter, _ := g.check()
        if !slices.Equal(reporter.messages, step.findings) {
          t.Errorf("%s: findings %q, want %q", step.name, reporter.messages, step.findings)
        }
        if work := [3]int{processes, reads.count, int(prismaScans.scans.Load() - scans)}; work != step.work {
          t.Errorf("%s: processes, reads and scans are %v, want %v", step.name, work, step.work)
        }
        if want := min(1, step.work[1]); reads.listings != want {
          t.Errorf("%s: the schema directory was listed %d times, want %d", step.name, reads.listings, want)
        }
      }
    })
  }
}
