package linthost

import (
  "bytes"
  "encoding/json"
  "os"
  "path/filepath"
  "regexp"
  "slices"
  "strings"
  "testing"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

// graphContractRule reads one document and publishes it with its section, and
// withholds what a source that does not exist yet would add.
type graphContractRule struct{}

func (graphContractRule) Name() string                         { return "test/graph-contract" }
func (graphContractRule) NeedsTypeChecker() bool               { return false }
func (graphContractRule) Check(ctx *publicrule.ProjectContext) { ctx.SetState(true) }
func (graphContractRule) ProjectInputs(*publicrule.ProjectInputContext) []publicrule.ProjectInput {
  return []publicrule.ProjectInput{{Kind: publicrule.ProjectInputFile, Pattern: "docs/model.md"}}
}
func (graphContractRule) PendingGraphInputs(*publicrule.GraphContext) []publicrule.ProjectInput {
  return []publicrule.ProjectInput{{Kind: publicrule.ProjectInputGlob, Pattern: "src/events/**/*.ts"}}
}
func (graphContractRule) GraphNodes(*publicrule.GraphContext) []publicrule.GraphNode {
  return []publicrule.GraphNode{
    {Address: "docs/model.md", Kind: publicrule.GraphNodeMarkdownDocument, Readable: "Model", File: "docs/model.md", Line: 1},
    {Address: "docs/model.md#reading", Kind: publicrule.GraphNodeMarkdownSection, Readable: "Reading", Parent: "docs/model.md", File: "docs/model.md", Line: 3},
  }
}

// TestLSPServeSpeaksTheGraphContract verifies the resident sidecar and its
// direct commands answer what `@ttsc/graph` asks with the recorded replies.
//
// The graph client is tested against the same file, so a change of either side
// that the other does not follow fails a unit case. After an intended change,
// copy the reply this test prints into the file.
//
//  1. Write the recorded project and register a rule that publishes a document.
//  2. Send the recorded requests to one resident sidecar and compare each reply.
//  3. Run the recorded direct commands and compare each result. The release of
//     the Program after a publication has none.
//
// @evidence contracts/testing.md#behavioral-verification The command dispatcher parses the recorded arguments and serves the recorded request lines over a real project, configuration and registered publisher.
// @evidence contracts/testing.md#independent-expectations The replies are written out in the shared file, whose other reader is the client's test; the rule's nodes and inputs are authored here.
// @evidence contracts/testing.md#distinguishing-cases A snapshot and a node set, resident and direct, and a node with and without a parent. Only the resident reply names what is still withheld.
// @evidence contracts/testing.md#execution-ownership Commands run in this process over buffers and one temporary project; the registration is removed afterwards.
func TestLSPServeSpeaksTheGraphContract(t *testing.T) {
  content, err := os.ReadFile("../../../tests/test-graph/contract/sidecar.json")
  if err != nil {
    t.Fatal(err)
  }
  var contract struct {
    Files    map[string]string
    Serve    []string
    Exchange []struct {
      Request string
      Command []string
      Reply   json.RawMessage
    }
  }
  if err := json.Unmarshal(content, &contract); err != nil {
    t.Fatal(err)
  }
  root := filepath.ToSlash(realProjectPath(t.TempDir()))
  for file, text := range contract.Files {
    writeFile(t, filepath.Join(root, filepath.FromSlash(file)), text)
  }
  adapter, err := inspectProjectContributor(graphContractRule{})
  if err != nil {
    t.Fatal(err)
  }
  registeredProjectRules[adapter.name] = adapter
  t.Cleanup(func() { delete(registeredProjectRules, adapter.name) })

  actual := func(recorded []string) []string {
    result := []string{}
    for _, argument := range recorded {
      result = append(result, strings.ReplaceAll(argument, "/project", root))
    }
    return result
  }
  directory := regexp.MustCompile("(?i)" + regexp.QuoteMeta(root))
  // recorded spells the project as the contract does. Directories above it are
  // this machine's own, and so are not part of the exchange.
  recorded := func(output []byte) []byte {
    return directory.ReplaceAll(bytes.TrimSpace(output), []byte("/project"))
  }
  result := func(output []byte) []byte {
    var snapshot ProjectInputSnapshot
    if json.Unmarshal(output, &snapshot) != nil {
      return output
    }
    foreign := func(path string) bool { return path != "/project" && !strings.HasPrefix(path, "/project/") }
    snapshot.ReloadDirectories = slices.DeleteFunc(snapshot.ReloadDirectories, foreign)
    for path := range snapshot.ReloadDirectoryEntries {
      if foreign(path) {
        delete(snapshot.ReloadDirectoryEntries, path)
      }
    }
    inside, err := json.Marshal(snapshot)
    if err != nil {
      t.Fatal(err)
    }
    return inside
  }
  same := func(kind string, got []byte, want json.RawMessage) {
    t.Helper()
    var compact bytes.Buffer
    if err := json.Compact(&compact, want); err != nil || !bytes.Equal(compact.Bytes(), got) {
      t.Errorf("%s is %s, want %s", kind, got, compact.Bytes())
    }
  }

  requests := ""
  for _, exchange := range contract.Exchange {
    requests += exchange.Request + "\n"
  }
  code, stdout, stderr := runCommandWithStdin(t, requests, actual(contract.Serve))
  replies := strings.Split(strings.TrimSpace(stdout), "\n")
  if code != 0 || stderr != "" || len(replies) != len(contract.Exchange) {
    t.Fatalf("the sidecar exited with %d after %d replies: %s", code, len(replies), stderr)
  }
  for index, exchange := range contract.Exchange {
    var reply, want serveLSPResponse
    if err := json.Unmarshal(recorded([]byte(replies[index])), &reply); err != nil {
      t.Fatal(err)
    }
    if err := json.Unmarshal(exchange.Reply, &want); err != nil {
      t.Fatal(err)
    }
    if exchange.Command != nil {
      reply.Result = result(reply.Result)
    }
    got, err := json.Marshal(reply)
    if err != nil {
      t.Fatal(err)
    }
    same(exchange.Request, got, exchange.Reply)

    // Only a resident sidecar holds a Program to release.
    if exchange.Command == nil {
      continue
    }
    // The direct command names the plugin as the resident one does.
    arguments := append(slices.Clone(exchange.Command), contract.Serve[3:]...)
    code, stdout, stderr := runCommand(t, actual(arguments))
    if code != 0 || stderr != "" {
      t.Errorf("%s exited with %d: %s", exchange.Command[0], code, stderr)
      continue
    }
    same(exchange.Command[0], result(recorded([]byte(stdout))), want.Result)
  }
}
