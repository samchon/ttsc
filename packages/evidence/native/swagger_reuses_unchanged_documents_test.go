package evidence

import (
  "encoding/json"
  "os/exec"
  "path/filepath"
  "slices"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/lint/rule"
)

const swaggerCacheDocument = `{"openapi":"3.1.0","paths":{"/members":{"post":{}}}}`

// isolateSwaggerCache gives one test empty local and remote caches and restores the
// shared one afterwards.
//
// The cache outlives a Program cycle on purpose, so without this a test could
// answer from an entry another test stored — and, worse, could silence an
// existing case that proves the normalizer runs. Order dependence between tests
// is exactly the failure a cross-cycle cache invites.
func isolateSwaggerCache(t *testing.T) *swaggerCache {
  t.Helper()
  previous := swaggerDocuments
  previousRemote := swaggerRemoteDocuments
  swaggerDocuments = newSwaggerCache()
  swaggerRemoteDocuments = newSwaggerCache()
  t.Cleanup(func() {
    swaggerDocuments = previous
    swaggerRemoteDocuments = previousRemote
  })
  return swaggerDocuments
}

func swaggerCacheConfig(t *testing.T, sources ...string) graphConfig {
  t.Helper()
  references := make([]string, 0, len(sources))
  for _, source := range sources {
    references = append(
      references,
      `{"type":"swagger","file":"`+source+`"}`,
    )
  }
  // A Swagger reference owns an exact path rather than a population base, so
  // the root this anchors against is irrelevant to what these cases assert.
  return decodeInventoryConfig(t, "", `{"claims":[{
    "type":"typescript",
    "files":["src/**"],
    "reference":[`+strings.Join(references, ",")+`]
  }]}`)
}

/**
 * Verifies the normalizer is asked for exactly the documents whose answer no
 * earlier answer holds, and that a remembered answer is always the one of the
 * current bytes.
 *
 * Asking costs a Node process, which a resident host would pay on every save. A
 * stale answer costs more: the build stays green over an operation that is gone,
 * or red over a document that is already repaired.
 *
 *  1. Supply a normalizer that reads a text such as `GET:/members`, and count what it is asked.
 *  2. Load documents that stay, move, are refused, are repaired and cannot be read.
 *  3. Write one while the normalizer opens it.
 *  4. Load a URL that is refused first and answered later.
 *
 * @evidence contracts/testing.md#behavioral-verification loadSwaggerInventories runs once per step over one project and one pair of caches. Each step compares the documents the process was asked for, every unit identity and the complete diagnostics with their level.
 * @evidence contracts/testing.md#independent-expectations The text a step writes states its own operation or refusal, and whether that text was answered before decides whether the process is due. Every expectation is a literal.
 * @evidence contracts/testing.md#distinguishing-cases Unchanged bytes, equal bytes under another name and returning bytes need no process, while another text of the same length does. One moved document of two is asked alone. A refusal is remembered with or without a reason, takes the current level, and ends with a repair. A missing file, a directory, too many bytes and bytes that are no UTF-8 are refused without a process. An answer belongs to the bytes the process read and not to those read before it. A URL is asked again after a refusal, once after an answer, and never lends its answer to a file with the same bytes.
 * @evidence contracts/testing.md#execution-ownership TestSwaggerReusesUnchangedDocuments is a Go unit entry in the native test process. The documents exist in memory, and the process is a function of the case.
 */
func TestSwaggerReusesUnchangedDocuments(t *testing.T) {
  isolateSwaggerCache(t)
  const remote = "https://example.com/openapi.json"
  project := newMemoryProject("", nil)
  path := func(source string) string { return filepath.Join(project.root, source) }
  write := func(source, text string) func() {
    return func() { project.inputs.write(path(source), text) }
  }

  asked, served, opening := []string{}, "", func() {}
  bridge := evidenceBridgeEdge{lookPath: noProcess.lookPath, run: func(command *exec.Cmd) error {
    var request swaggerNormalizationRequest
    if err := json.NewDecoder(command.Stdin).Decode(&request); err != nil {
      return err
    }
    opening()
    opening = func() {}
    result := swaggerNormalizationResult{}
    for _, source := range request.Sources {
      asked = append(asked, source)
      text := served
      if source != remote {
        text = project.inputs[path(source)].content
      }
      digest := swaggerDigestOf([]byte(text))
      if reason, refused := strings.CutPrefix(text, "refuse:"); refused || text == "" {
        result.Problems = append(result.Problems, swaggerDocumentProblem{Source: source, Digest: digest, Message: reason})
        continue
      }
      method, target, _ := strings.Cut(text, ":")
      result.Documents = append(result.Documents, swaggerDocumentInventory{
        Source: source, Digest: digest, Operations: []swaggerOperation{{Method: method, Path: target}},
      })
    }
    return json.NewEncoder(command.Stdout).Encode(result)
  }}
  refusal := func(source, reason string) string {
    return "Evidence graph could not normalize Swagger source '" + source + "' to @typia/interface OpenApi.IDocument: " + reason + ". Fix the file or URL so @typia/utils can upgrade it."
  }
  one, two, web := []string{"a.json"}, []string{"a.json", "b.json"}, []string{remote}
  for _, step := range []struct {
    name    string
    edit    func()
    sources []string
    asked   []string
    want    []string
    // level is the severity of the references, an error unless set.
    level rule.Severity
  }{
    {name: "first", edit: write("a.json", "GET:/one"), sources: one, asked: one, want: []string{"swagger:a.json:GET:/one"}},
    {name: "unchanged", sources: one, want: []string{"swagger:a.json:GET:/one"}},
    {name: "equal bytes under another name", edit: write("b.json", "GET:/one"), sources: two,
      want: []string{"swagger:a.json:GET:/one", "swagger:b.json:GET:/one"}},
    {name: "one of two moved", edit: write("b.json", "POST:/orders"), sources: two, asked: []string{"b.json"},
      want: []string{"swagger:a.json:GET:/one", "swagger:b.json:POST:/orders"}},
    {name: "another text of the same length", edit: write("a.json", "PUT:/one"), sources: one, asked: one, want: []string{"swagger:a.json:PUT:/one"}},
    {name: "the earlier text again", edit: write("a.json", "GET:/one"), sources: one, want: []string{"swagger:a.json:GET:/one"}},

    {name: "a refused document", edit: write("a.json", "refuse:version 4 is unknown"), sources: one, asked: one, want: []string{refusal("a.json", "version 4 is unknown")}},
    {name: "the refusal at another level", sources: one, level: rule.SeverityWarn, want: []string{refusal("a.json", "version 4 is unknown")}},
    {name: "the refusal at the first level", sources: one, want: []string{refusal("a.json", "version 4 is unknown")}},
    {name: "the repaired document", edit: write("a.json", "GET:/two"), sources: one, asked: one, want: []string{"swagger:a.json:GET:/two"}},
    {name: "a refusal without a reason", edit: write("a.json", "refuse:"), sources: one, asked: one, want: []string{refusal("a.json", "the normalizer reported no reason")}},
    {name: "that refusal again", sources: one, want: []string{refusal("a.json", "the normalizer reported no reason")}},

    {name: "a missing document", edit: func() { project.inputs.remove(path("a.json")) }, sources: one, want: []string{refusal("a.json", "open "+path("a.json")+": file does not exist")}},
    {name: "a directory", edit: func() { project.inputs.directory(path("a.json")) }, sources: one, want: []string{refusal("a.json", "read "+path("a.json")+": is a directory")}},
    {name: "too many bytes", edit: write("a.json", strings.Repeat(" ", 16*1024*1024+1)), sources: one, want: []string{refusal("a.json", "the document exceeds the 16777216 byte limit")}},
    {name: "bytes that are no UTF-8", edit: write("a.json", "GET:/\xff"), sources: one, want: []string{refusal("a.json", "the document is not valid UTF-8")}},
    {name: "the readable document again", edit: write("a.json", "GET:/two"), sources: one, want: []string{"swagger:a.json:GET:/two"}},

    {name: "a text that moves while it is opened", edit: func() {
      write("a.json", "GET:/draft")()
      opening = write("a.json", "GET:/final")
    }, sources: one, asked: one, want: []string{"swagger:a.json:GET:/final"}},
    {name: "the text that was opened", sources: one, want: []string{"swagger:a.json:GET:/final"}},
    {name: "the text that was not", edit: write("a.json", "GET:/draft"), sources: one, asked: one, want: []string{"swagger:a.json:GET:/draft"}},

    {name: "a refused URL", edit: func() { served = "refuse:connection refused" }, sources: web, asked: web, want: []string{refusal(remote, "connection refused")}},
    {name: "the URL answered", edit: func() { served = "GET:/served" }, sources: web, asked: web, want: []string{"swagger:" + remote + ":GET:/served"}},
    {name: "the URL from memory", edit: func() { served = "GET:/later" }, sources: web, want: []string{"swagger:" + remote + ":GET:/served"}},
    {name: "a file with the bytes of the URL", edit: write("a.json", "GET:/served"), sources: one, asked: one, want: []string{"swagger:a.json:GET:/served"}},
  } {
    if step.edit != nil {
      step.edit()
    }
    if step.level == rule.SeverityOff {
      step.level = rule.SeverityError
    }
    config := swaggerCacheConfig(t, step.sources...)
    resolveGraphSeverities(&config, step.level)
    config.inputs, config.bridge = project.inputReader(), bridge
    asked = asked[:0]
    inventories, problems := loadSwaggerInventories(project.root, config)
    if !slices.Equal(asked, step.asked) {
      t.Errorf("%s: the process was asked for %q, want %q", step.name, asked, step.asked)
    }
    got := []string{}
    for _, source := range step.sources {
      for _, unit := range inventories[source].Units {
        got = append(got, unit.ID)
      }
      if failed := inventories[source].LoadFailed; failed != (len(problems) != 0) {
        t.Errorf("%s: %s failed = %t beside %q", step.name, source, failed, problemMessages(problems))
      }
    }
    for _, problem := range problems {
      got = append(got, problem.Message)
      if problem.Severity != step.level {
        t.Errorf("%s: level %v, want %v", step.name, problem.Severity, step.level)
      }
    }
    if !slices.Equal(got, step.want) {
      t.Errorf("%s: got %q, want %q", step.name, got, step.want)
    }
  }
}
