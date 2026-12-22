package driver_test

import (
  "encoding/json"
  "testing"
  "testing/synctest"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestLSPProxyForwardsWhatItDoesNotOwn verifies every message the proxy has no
// part in arrives on the other side byte for byte.
//
// The proxy stands between an editor and the TypeScript server and owns only a
// few messages. A message it rewrites, answers or swallows by mistake changes
// the server's own behavior in every editor, and one it cannot read may still
// make sense to the server.
//
//  1. Give each row a plugin source that would add its own answer where the
//     proxy asked for one, or none at all.
//  2. Send the row's messages, `>` from the editor and `<` from the server, and
//     require the same bytes on the other side before the next is sent.
//  3. Require that the editor gets nothing more once the proxy has settled.
//
// @evidence contracts/testing.md#behavioral-verification The real Proxy.Run reads and writes both pairs of streams, and each received frame is compared whole.
// @evidence contracts/testing.md#independent-expectations Each expected frame is the authored frame itself.
// @evidence contracts/testing.md#distinguishing-cases Unreadable frames and parameters, ids that are no ids, incomplete and reversed ranges, answers that are no list, requests given up under both spellings of one number, commands and kinds of another owner, documents without findings and a server with and without a capability each differ from a message the proxy would act on.
// @evidence contracts/testing.md#execution-ownership This Go unit runs the proxy over in-memory pipes with an authored source and a clock of its own; no editor, server or plugin process starts.
func TestLSPProxyForwardsWhatItDoesNotOwn(t *testing.T) {
  const (
    initialize = `>{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"capabilities":{}}}`
    symbols    = `>{"jsonrpc":"2.0","id":2,"method":"textDocument/documentSymbol","params":{"textDocument":{"uri":"file:///main.ts"}}}`
    references = `>{"jsonrpc":"2.0","id":3,"method":"textDocument/references","params":{"textDocument":{"uri":"file:///main.ts"},"position":{"line":0,"character":16},"context":{"includeDeclaration":true}}}`
    selection  = `"range":{"start":{"line":0,"character":0},"end":{"line":0,"character":1}},`
  )
  // actions is a request for the code actions of a.ts under an id.
  actions := func(id, selected, context string) string {
    return `>{"jsonrpc":"2.0","id":` + id + `,"method":"textDocument/codeAction","params":{"textDocument":{"uri":"file:///a.ts"},` + selected + `"context":{` + context + `}}}`
  }
  request := func(id string) string { return actions(id, selection, "") }
  fixes := func(selected string) string { return actions("7", selected, `"diagnostics":[],"only":["quickfix"]`) }
  cancel := func(id string) string {
    return `>{"jsonrpc":"2.0","method":"$/cancelRequest","params":{"id":` + id + `}}`
  }
  answer := func(id, result string) string { return `<{"jsonrpc":"2.0","id":` + id + `,"result":` + result + `}` }
  command := func(id, params string) string {
    return `>{"jsonrpc":"2.0",` + id + `"method":"workspace/executeCommand","params":` + params + `}`
  }
  publish := func(params string) string {
    return `<{"jsonrpc":"2.0","method":"textDocument/publishDiagnostics","params":` + params + `}`
  }
  const action = `[{"title":"the server's"}]`

  silent := &stubSource{}
  acting := &stubSource{actions: []driver.LSPCodeAction{{Title: "the plugin's"}}}
  fixing := &stubSource{actions: []driver.LSPCodeAction{{Title: "the plugin's", Kind: "quickfix.ttsc"}}, codeActionKinds: []string{"quickfix.ttsc"}}
  finding := &stubSource{diagnostics: map[string][]driver.LSPDiagnostic{"file:///a.ts": {{Message: "the plugin's"}}}}
  commanding := &stubSource{commands: []string{"ttsc.lint.fix"}, execute: func(command string, _ []json.RawMessage) (*driver.LSPWorkspaceEdit, error) {
    t.Errorf("the source was asked to run %q", command)
    return nil, nil
  }}

  for _, row := range []struct {
    name     string
    source   driver.PluginSource
    messages []string
  }{
    {"a request", nil, []string{initialize}},
    {"an answer nobody asked for", nil, []string{answer("7", `{"capabilities":{"hoverProvider":true}}`)}},
    {"an edit the server asks for", nil, []string{`<{"jsonrpc":"2.0","id":42,"method":"workspace/applyEdit","params":{"edit":{"changes":{}}}}`, `>{"jsonrpc":"2.0","id":42,"result":{"applied":true}}`}},
    {"no JSON from the editor", nil, []string{">not json but framed"}},
    {"no JSON from the server", nil, []string{"<upstream blob"}},
    {"a publication without a source", nil, []string{publish(`{"uri":"file:///x.ts","diagnostics":[]}`)}},
    {"code actions as a notification", nil, []string{`>{"jsonrpc":"2.0","method":"textDocument/codeAction","params":{}}`, answer("99", action)}},
    {"symbols the server offers", nil, []string{initialize, answer("1", `{"capabilities":{"documentSymbolProvider":true,"referencesProvider":true}}`), symbols, references}},
    {"symbols the server does not offer", nil, []string{initialize, answer("1", `{"capabilities":{"hoverProvider":true}}`), symbols, references}},
    {"options of the server's code actions", nil, []string{initialize, answer("1", `{"capabilities":{"codeActionProvider":{"resolveProvider":true}}}`)}},

    {"code actions of a silent source", silent, []string{request("21"), answer("21", action)}},
    {"formatting no plugin owns", silent, []string{initialize, answer("1", `{"capabilities":{"codeActionProvider":true}}`), actions("2", selection, `"diagnostics":[],"only":["source.format"]`)}},

    {"a refused request", acting, []string{request("31"), `<{"jsonrpc":"2.0","id":31,"error":{"code":-32603,"message":"upstream failed"}}`}},
    {"a number for a list", acting, []string{request("7"), answer("7", "42")}},
    {"an object for a list", acting, []string{request("7"), answer("7", `{"contents":"hover-text"}`)}},
    {"a broken list", acting, []string{request("41"), answer("41", "[")}},
    {"an id that is no id", acting, []string{request("true"), answer("true", "[]")}},
    {"parameters that are no object", acting, []string{`>{"jsonrpc":"2.0","id":3,"method":"textDocument/codeAction","params":17}`, answer("3", "[]")}},
    {"a request given up", acting, []string{request("51"), cancel("51"), answer("51", action)}},
    {"a request given up as a fraction", acting, []string{request("1"), cancel("1.0"), answer("1", action)}},
    {"a fraction given up as an integer", acting, []string{request("1.0"), cancel("1"), answer("1.0", action)}},
    {"a cancellation without an object", acting, []string{`>{"jsonrpc":"2.0","method":"$/cancelRequest","params":"bad"}`}},
    {"a cancellation of no id", acting, []string{cancel("true")}},

    {"no range", fixing, []string{fixes(""), answer("7", "[]")}},
    {"an empty start", fixing, []string{fixes(`"range":{"start":{},"end":{"line":0,"character":1}},`), answer("7", "[]")}},
    {"a start without a character", fixing, []string{fixes(`"range":{"start":{"line":0},"end":{"line":0,"character":1}},`), answer("7", "[]")}},
    {"a null line", fixing, []string{fixes(`"range":{"start":{"line":0,"character":0},"end":{"line":null,"character":1}},`), answer("7", "[]")}},
    {"a reversed range", fixing, []string{fixes(`"range":{"start":{"line":1,"character":0},"end":{"line":0,"character":1}},`), answer("7", "[]")}},

    {"an owned command as a notification", commanding, []string{command("", `{"command":"ttsc.lint.fix"}`)}},
    {"a command without an object", commanding, []string{command(`"id":4,`, "42")}},
    {"another owner's command", commanding, []string{command(`"id":4,`, `{"command":"tsgo.refactor.extract"}`)}},
    {"a document of another owner's formatter", commanding, []string{`>{"jsonrpc":"2.0","id":4,"method":"textDocument/formatting","params":{"textDocument":{"uri":"file:///a.ts"}}}`}},
    {"no capabilities to add to", commanding, []string{initialize, answer("1", "null")}},

    {"a publication without an object", finding, []string{publish(`"oops"`)}},
    {"another document's findings", finding, []string{publish(`{"uri":"file:///b.ts","diagnostics":[{"range":{"start":{"line":1,"character":1},"end":{"line":1,"character":2}},"severity":2,"message":"the server's"}]}`)}},
    {"another document's null findings", finding, []string{publish(`{"uri":"file:///b.ts","diagnostics":null}`)}},
  } {
    t.Run(row.name, func(t *testing.T) {
      synctest.Test(t, func(t *testing.T) {
        h := newProxyHarness(t, row.source)
        for _, message := range row.messages {
          send, receive := h.sendEditor, h.recvUpstream
          if message[0] == '<' {
            send, receive = h.sendUpstream, h.recvEditor
          }
          send([]byte(message[1:]))
          if got := string(receive()); got != message[1:] {
            t.Fatalf("arrived as:\n%s\nsent as:\n%s", got, message[1:])
          }
        }
        h.expectNoEditorFrame()
      })
    })
  }
}
