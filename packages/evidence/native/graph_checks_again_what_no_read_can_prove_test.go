package evidence

import (
  "encoding/json"
  "errors"
  "os"
  "os/exec"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  "github.com/samchon/ttsc/packages/lint/rule"
)

// withdrawingInputs counts how often a rule withdraws the proof of its host.
type withdrawingInputs struct {
  rule.ProjectInputReader
  withdrawals int
}

func (inputs *withdrawingInputs) Unavailable() { inputs.withdrawals++ }

/**
 * Verifies a finished graph is kept only when its recorded reads can prove it,
 * for every answer that comes from outside those reads.
 *
 * Nothing in the project moves between the two Checks of a row. A loader that
 * failed, a remote document and one schema file under two names can all answer
 * differently next time, and no file shows it.
 *
 * 1. Write one claim with one reference and let a supplied process answer.
 * 2. Check twice, and ask after each Check whether its state may stand.
 * 3. Count the processes, and the withdrawals of the host's own proof.
 *
 * @evidence contracts/testing.md#behavioral-verification graphRule.Check runs over temporary files with a supplied bridge, and ReuseProjectState answers for its state without a change. A Check that asked a process also withdraws the completeness of the host.
 * @evidence contracts/testing.md#independent-expectations Each row states from its own answer whether both states may stand, and how many processes two Checks need.
 * @evidence contracts/testing.md#distinguishing-cases A parsed or rejected single schema stands beside a rejected set, a set whose file has two names, a failed loader, a foreign set identity and a digest of other bytes. A local document stands from the second Check, a remote one never does, and a host without physical paths keeps nothing.
 * @evidence contracts/testing.md#execution-ownership TestGraphChecksAgainWhatNoReadCanProve is a Go unit entry in the native test process. The process is a function, and the second name of a file is a hard link in t.TempDir.
 */
func TestGraphChecksAgainWhatNoReadCanProve(t *testing.T) {
  const (
    prisma = `{"type":"prisma","files":["prisma/*.prisma"],"symbol":"model"}`
    remote = "https://example.com/openapi.json"
    model  = "model A {\n  id Int @id\n}\n"
    moved  = "0000000000000000000000000000000000000000000000000000000000000000"
  )
  one := []string{"prisma/a.prisma"}
  two := []string{"prisma/a.prisma", "prisma/b.prisma"}
  parsed := func(id, digest string) evidenceBridgeEdge {
    return answering(`{"documents":[{"id":"` + id + `","digest":"` + digest + `","models":[]}],"problems":[]}`)
  }
  rejected := func(digest string) evidenceBridgeEdge {
    return answering(`{"documents":[],"problems":[{"id":"schema","message":"broken","digest":"` + digest + `"}]}`)
  }
  failed := ending("", "", errors.New("exit status 1"))
  for _, c := range []struct {
    name       string
    files      map[string]string
    link       bool
    unresolved bool
    reference  string
    bridge     func(root string) evidenceBridgeEdge
    stands     [2]bool
    processes  int
  }{
    {name: "a document read by the graph itself", files: map[string]string{"docs/a.md": "## A\n"},
      reference: `{"type":"markdown","files":["docs/*.md"],"symbol":"h2"}`, stands: [2]bool{true, true}},
    {name: "a parsed schema", files: map[string]string{"prisma/a.prisma": model}, reference: prisma,
      bridge: func(root string) evidenceBridgeEdge { return parsed("schema", prismaContentDigest(root, one)) },
      stands: [2]bool{true, true}, processes: 1},
    {name: "a host without physical paths", files: map[string]string{"prisma/a.prisma": model}, reference: prisma, unresolved: true,
      bridge: func(root string) evidenceBridgeEdge { return parsed("schema", prismaContentDigest(root, one)) }, processes: 1},
    {name: "one schema under two names", files: map[string]string{"prisma/a.prisma": model}, link: true, reference: prisma,
      bridge: func(root string) evidenceBridgeEdge { return parsed("schema", prismaContentDigest(root, one)) }, processes: 1},
    {name: "a rejected schema", files: map[string]string{"prisma/a.prisma": "model"}, reference: prisma,
      bridge: func(root string) evidenceBridgeEdge { return rejected(prismaContentDigest(root, one)) },
      stands: [2]bool{true, true}, processes: 1},
    {name: "a rejected set", files: map[string]string{"prisma/a.prisma": "model", "prisma/b.prisma": model}, reference: prisma,
      bridge: func(root string) evidenceBridgeEdge { return rejected(prismaContentDigest(root, two)) }, processes: 1},
    {name: "a failed schema loader", files: map[string]string{"prisma/a.prisma": model}, reference: prisma,
      bridge: func(string) evidenceBridgeEdge { return failed }, processes: 2},
    {name: "an answer for another set", files: map[string]string{"prisma/a.prisma": model}, reference: prisma,
      bridge: func(root string) evidenceBridgeEdge { return parsed("other", prismaContentDigest(root, one)) }, processes: 2},
    {name: "a schema that moved while it was parsed", files: map[string]string{"prisma/a.prisma": model}, reference: prisma,
      bridge: func(string) evidenceBridgeEdge { return parsed("schema", moved) }, processes: 2},
    {name: "a normalized document", files: map[string]string{"api.json": swaggerCacheDocument}, reference: `{"type":"swagger","file":"api.json"}`,
      bridge: func(root string) evidenceBridgeEdge {
        return answering(`{"documents":[{"source":"api.json","digest":"` + swaggerContentDigest(root, "api.json") + `","operations":[]}],"problems":[]}`)
      }, stands: [2]bool{false, true}, processes: 1},
    {name: "a failed normalizer", files: map[string]string{"api.json": swaggerCacheDocument}, reference: `{"type":"swagger","file":"api.json"}`,
      bridge: func(string) evidenceBridgeEdge { return failed }, processes: 2},
    {name: "a remote document", reference: `{"type":"swagger","file":"` + remote + `"}`,
      bridge: func(string) evidenceBridgeEdge {
        return answering(`{"documents":[{"source":"` + remote + `","digest":"","operations":[]}],"problems":[]}`)
      }, processes: 1},
  } {
    t.Run(c.name, func(t *testing.T) {
      isolateSwaggerCache(t)
      previous := prismaSchemas
      prismaSchemas = newPrismaCache()
      t.Cleanup(func() { prismaSchemas = previous })
      host := &withdrawingInputs{ProjectInputReader: rule.NewProjectInputTrace(nil)}
      g := &residentGraph{t: t, root: linkedPopulationWorkspace(t), sources: map[string]*shimast.SourceFile{}, host: host, unresolved: c.unresolved}
      g.options = json.RawMessage(`{"claims":[{"type":"typescript","files":["src/*.ts"],"symbol":"function","reference":` + c.reference + `}]}`)
      g.source("src/run.ts", "export function run(): void {}\n")
      for relative, content := range c.files {
        g.write(relative, content)
      }
      if c.link {
        if err := os.Link(g.path("prisma/a.prisma"), g.path("prisma/z.prisma")); err != nil {
          t.Fatal(err)
        }
      }
      processes := 0
      if c.bridge != nil {
        bridge := c.bridge(g.root)
        g.bridge = evidenceBridgeEdge{lookPath: bridge.lookPath, run: func(command *exec.Cmd) error {
          processes++
          return bridge.run(command)
        }}
      }
      for index, want := range c.stands {
        host.withdrawals = 0
        reporter, trace := g.check()
        if _, stands := (graphRule{}).ReuseProjectState(reporter.state, rule.ProjectSourceChanges{}); stands != want {
          t.Errorf("check %d: the state stands = %t, want %t\n%s", index+1, stands, want, strings.Join(reporter.messages, "\n"))
        }
        if !trace.Stands(nil) {
          t.Errorf("check %d: a recorded read moved by itself", index+1)
        }
        if withdrawn := host.withdrawals != 0; withdrawn != (c.bridge != nil) {
          t.Errorf("check %d: the host's proof was withdrawn = %t", index+1, withdrawn)
        }
      }
      if processes != c.processes {
        t.Errorf("two checks asked %d processes, want %d", processes, c.processes)
      }
    })
  }
  if _, stands := (graphRule{}).ReuseProjectState(nil, rule.ProjectSourceChanges{}); stands {
    t.Error("a graph that never finished stood")
  }
}
