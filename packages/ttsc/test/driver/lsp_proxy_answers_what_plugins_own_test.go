package driver_test

import (
  "encoding/json"
  "errors"
  "reflect"
  "strings"
  "sync"
  "testing"
  "testing/synctest"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestLSPProxyAnswersWhatPluginsOwn verifies the answer to every code action,
// command and formatting a plugin has a part in.
//
// Plugins read the saved file and may be slow. The editor must get one answer
// under its own request id, the server's part must survive, and nothing computed
// for an older text may change the current one.
//
// Each row is a conversation, and every line starts with who speaks:
//
//   - `>` the editor, and the server receives the same bytes;
//   - `<` the server, and the editor receives the same bytes;
//   - `?` the editor, and the proxy keeps the message from the server;
//   - `+` the server, and the proxy keeps the message from the editor;
//   - `=` the proxy, to the editor;
//   - `~` the plugin, which was held until then, gives its answer.
//
// DISK is the address of a saved file with the text "saved".
//
//  1. Play each conversation against one source with an answer for every request.
//  2. Require each message whole before the next one is sent.
//  3. Require that neither side gets anything more.
//
// @evidence contracts/testing.md#behavioral-verification The real Proxy.Run reads and writes both pairs of streams; each frame is compared whole.
// @evidence contracts/testing.md#independent-expectations Every answer is an authored literal, and the source writes what it was asked into the edits it returns.
// @evidence contracts/testing.md#distinguishing-cases Each change that revokes an answer stands beside one that does not, a hidden command beside a prefixed and a foreign one, a numeric id beside the same text, and an empty buffer beside no buffer.
// @evidence contracts/testing.md#execution-ownership This Go unit runs the proxy over in-memory pipes with an authored source and a clock of its own; no editor, server or plugin process starts.
func TestLSPProxyAnswersWhatPluginsOwn(t *testing.T) {
  const (
    zero     = `"range":{"start":{"line":0,"character":0},"end":{"line":0,"character":0}}`
    commands = `"documentFormattingProvider":true,"executeCommandProvider":{"commands":["ttsc.lint.fixAll","ttsc.custom","ttsc.none","ttsc.refuse","ttsc.fail","ttsc.format.document"]}`
    added    = `{"title":"Add import","kind":"quickfix"}`
    fixA     = `{"title":"fix file:///a.ts","kind":"source.fixAll.ttsc"}`
    fixB     = `{"title":"fix file:///b.ts","kind":"source.fixAll.ttsc"}`
    named    = `{"title":"hidden","command":{"title":"hidden","command":"ttsc.lint.fixAll"}},{"title":"own","command":{"title":"own","command":"ttsc.root.ttsc.custom"}},{"title":"hidden too","command":{"title":"hidden too","command":"ttsc.none"}},{"title":"foreign","command":{"title":"foreign","command":"tsgo.extract"}}`
    foreign  = `{"jsonrpc":"2.0","method":"textDocument/publishDiagnostics","params":{"uri":"file:///b.ts","diagnostics":[]}}`
    failed   = `={"jsonrpc":"2.0","id":7,"error":{"code":-32603,"message":"ttsc command \"ttsc.fail\" failed: broken"}}`
  )
  result := func(id, value string) string { return `{"jsonrpc":"2.0","id":` + id + `,"result":` + value + `}` }
  // actions asks for the code actions of a document, of the kinds it names.
  actions := func(id, uri string, only ...string) string {
    kinds, _ := json.Marshal(only)
    context := `"diagnostics":[]`
    if len(only) != 0 {
      context += `,"only":` + string(kinds)
    }
    return `{"jsonrpc":"2.0","id":` + id + `,"method":"textDocument/codeAction","params":{"textDocument":{"uri":"` + uri + `"},` + zero + `,"context":{` + context + `}}}`
  }
  // The source returns the range and the context it was asked with.
  const (
    span    = `{"start":{"line":1,"character":2},"end":{"line":3,"character":4}}`
    finding = `"diagnostics":[{"message":"found","data":[1]}],"triggerKind":2`
  )
  ask := func(kinds string) string {
    return `{"jsonrpc":"2.0","id":7,"method":"textDocument/codeAction","params":{"textDocument":{"uri":"file:///asked.ts"},"range":` + span + `,"context":{"only":[` + kinds + `],` + finding + `}}}`
  }
  asked := func(kinds string) string {
    return "=" + result("7", `[{"title":"asked","command":{"title":"asked","command":"tsgo.asked","arguments":[`+span+`,{"only":[`+kinds+`],`+finding+`}]}}]`)
  }
  command := func(id, arguments string) string {
    return `{"jsonrpc":"2.0","id":7,"method":"workspace/executeCommand","params":{"command":"` + id + `","arguments":` + arguments + `}}`
  }
  edited := func(text string) string {
    return "=" + result("7", `{"changes":{"file:///a.ts":[{`+zero+`,"newText":"`+text+`"}]}}`)
  }
  format := func(uri string) string {
    return `?{"jsonrpc":"2.0","id":7,"method":"textDocument/formatting","params":{"textDocument":{"uri":"` + uri + `"}}}`
  }
  formatted := func(text string) string {
    return "=" + result("7", `[{"range":{"start":{"line":0,"character":1},"end":{"line":2,"character":3}},"newText":"`+text+`"}]`)
  }
  notify := func(method, uri, rest string) string {
    return `>{"jsonrpc":"2.0","method":"textDocument/` + method + `","params":{"textDocument":{"uri":"` + uri + `","version":2` + rest + `}}`
  }
  open := func(uri, text string) string { return notify("didOpen", uri, `,"text":"`+text+`"}`) }
  change := func(uri, text string) string {
    return notify("didChange", uri, `},"contentChanges":[{"text":"`+text+`"}]`)
  }
  save := func(uri string) string { return notify("didSave", uri, "}") }
  shut := func(uri string) string { return notify("didClose", uri, "}") }
  // started begins a session with a server that offers code actions as given.
  started := func(server, provider string, rest ...string) []string {
    return append([]string{
      `>{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"capabilities":{}}}`,
      "+" + result("1", `{"capabilities":{`+server+`}}`),
      "=" + result("1", `{"capabilities":{"codeActionProvider":`+provider+`,`+commands+`}}`),
    }, rest...)
  }

  const (
    a, b, fixAll = "file:///a.ts", "file:///b.ts", "source.fixAll.ttsc"
    none, null   = "=" + `{"jsonrpc":"2.0","id":7,"result":[]}`, "=" + `{"jsonrpc":"2.0","id":7,"result":null}`
    kinds        = `{"codeActionKinds":["source.custom"]}`
  )
  root := driver.ProxyOptions{SuppressedExecuteCommandIDs: []string{"ttsc.lint.fixAll", "ttsc.none"}, ExecuteCommandIDPrefix: "ttsc.root."}
  type row struct {
    name         string
    options      driver.ProxyOptions
    conversation []string
  }
  play := func(held bool, rows []row) {
    for _, row := range rows {
      t.Run(row.name, func(t *testing.T) {
        synctest.Test(t, func(t *testing.T) {
          disk := ""
          release := make(chan struct{})
          answer := sync.OnceFunc(func() { close(release) })
          if !held {
            answer()
          }
          h := newProxyHarnessWithOptions(t, ownedAnswers(t, release), row.options)
          t.Cleanup(answer)
          for _, line := range row.conversation {
            if disk == "" && strings.Contains(line, "DISK") {
              disk = writeLSPDiskFile(t, "saved")
            }
            message := strings.ReplaceAll(line[1:], "DISK", disk)
            switch line[0] {
            case '>':
              h.sendEditor([]byte(message))
              if got := string(h.recvUpstream()); got != message {
                t.Fatalf("the server received:\n%s\nwant:\n%s", got, message)
              }
            case '<':
              h.sendUpstream([]byte(message))
              if got := string(h.recvEditor()); got != message {
                t.Fatalf("the editor received:\n%s\nwant:\n%s", got, message)
              }
            case '?':
              h.sendEditor([]byte(message))
              synctest.Wait()
            case '+':
              h.sendUpstream([]byte(message))
              synctest.Wait()
            case '~':
              answer()
            case '=':
              body := h.recvEditor()
              var got, want any
              if err := json.Unmarshal([]byte(message), &want); err != nil {
                t.Fatalf("%s: %v", message, err)
              }
              if err := json.Unmarshal(body, &got); err != nil || !reflect.DeepEqual(got, want) {
                t.Fatalf("the editor received:\n%s\nwant:\n%s", body, message)
              }
            }
          }
          h.expectNoUpstreamFrame()
          h.expectNoEditorFrame()
        })
      })
    }
  }

  plain := driver.ProxyOptions{}
  play(false, []row{
    {"actions beside the server's", plain, []string{">" + actions("7", a), "+" + result("7", `[`+added+`]`), "=" + result("7", `[`+added+`,`+fixA+`]`)}},
    {"actions beside none of the server", plain, []string{">" + actions("7", a), "+" + result("7", "null"), "=" + result("7", `[`+fixA+`]`)}},
    {"a plugin's kind beside the server's", plain, []string{">" + actions("7", a, fixAll, "quickfix"), "+" + result("7", "[]"), "=" + result("7", `[`+fixA+`]`)}},
    {"two requests answered in reverse", plain, []string{
      ">" + actions("7", a), ">" + actions(`"7"`, b),
      "+" + result(`"7"`, "[]"), "=" + result(`"7"`, `[`+fixB+`]`),
      "+" + result("7", "[]"), "=" + result("7", `[`+fixA+`]`),
    }},
    {"a plugin's kind", plain, []string{"?" + actions("7", a, fixAll), "=" + result("7", `[`+fixA+`]`)}},
    {"an advertised kind", plain, []string{"?" + actions("7", a, "source.custom", fixAll), "=" + result("7", `[`+fixA+`]`)}},
    {"the formatter's kind", plain, []string{"?" + actions("7", a, "source.format"), "=" + result("7", `[`+fixA+`]`)}},
    {"the range and context of a plugin's kind", plain, []string{"?" + ask(`"source.fixAll.ttsc"`), asked(`"source.fixAll.ttsc"`)}},
    {"the range and context beside the server's", plain, []string{">" + ask(`"quickfix","source.fixAll.ttsc"`), "+" + result("7", "[]"), asked(`"quickfix","source.fixAll.ttsc"`)}},
    {"a server that offers actions", plain, started(`"codeActionProvider":true`, "true", ">"+actions("7", a), "<"+result("7", "17"), "?"+actions("7", a, fixAll), "="+result("7", `[`+fixA+`]`))},
    {"a server that limits its actions", plain, started(`"codeActionProvider":{}`, kinds, ">"+actions("7", a), "<"+result("7", "17"))},
    {"a server that refuses actions", plain, started(`"codeActionProvider":false`, kinds, "?"+actions("7", a), "="+result("7", `[`+fixA+`]`))},
    {"a server that names no actions", plain, started("", kinds, "?"+actions("7", a), "="+result("7", `[`+fixA+`]`))},
    {"prefixed commands of a plugin's kind", root, []string{"?" + actions("7", "file:///named.ts", fixAll), "=" + result("7", `[`+named+`]`)}},
    {"prefixed commands beside the server's", root, []string{">" + actions("7", "file:///named.ts"), "+" + result("7", `[`+added+`]`), "=" + result("7", `[`+added+`,`+named+`]`)}},

    {"a command", plain, []string{"?" + command("ttsc.custom", "[1,2]"), edited("ttsc.custom 1 2")}},
    {"a command without arguments", plain, []string{`?{"jsonrpc":"2.0","id":7,"method":"workspace/executeCommand","params":{"command":"ttsc.custom"}}`, edited("ttsc.custom")}},
    {"a prefixed command", root, []string{"?" + command("ttsc.root.ttsc.custom", "[]"), edited("ttsc.custom")}},
    {"another owner's command below the prefix", root, []string{">" + command("ttsc.root.tsgo.extract", "[]")}},
    {"a command without an edit", plain, []string{"?" + command("ttsc.none", "[]"), null}},
    {"a command that fails", plain, []string{"?" + command("ttsc.fail", "[]"), failed}},
    {"a command its plugin denies", plain, []string{"?" + command("ttsc.refuse", "[]"), `={"jsonrpc":"2.0","id":7,"error":{"code":-32603,"message":"ttsc command \"ttsc.refuse\" was advertised but not handled"}}`}},

    // The source fails the test when it is asked about unsaved.ts.
    {"a plugin's kind of an unsaved document", plain, []string{change("file:///unsaved.ts", "x"), "?" + actions("7", "file:///unsaved.ts", fixAll), none}},
    {"the formatter's kind of an unsaved document", plain, []string{change("file:///unsaved.ts", "x"), "?" + actions("7", "file:///unsaved.ts", "source.format"), none}},
    {"any actions of an unsaved document", plain, []string{change("file:///unsaved.ts", "x"), ">" + actions("7", "file:///unsaved.ts"), "<" + result("7", `[`+added+`]`)}},
    {"actions no server offers for an unsaved document", plain, started(`"codeActionProvider":false`, kinds, change("file:///unsaved.ts", "x"), "?"+actions("7", "file:///unsaved.ts", "source.other"), none)},
    {"a command on an unsaved document", plain, []string{change("file:///unsaved.ts", "x"), "?" + command("ttsc.custom", `["file:///unsaved.ts"]`), null}},
    {"a command that names it deep inside", plain, []string{change("file:///unsaved.ts", "x"), "?" + command("ttsc.custom", `[{"targets":["file:///unsaved.ts"]}]`), null}},
    {"an edit of an unsaved document", plain, []string{change(a, "x"), "?" + command("ttsc.custom", "[]"), null}},
    {"an edit beside an unsaved document", plain, []string{change(b, "x"), "?" + command("ttsc.custom", "[]"), edited("ttsc.custom")}},

    {"formatting an open document", plain, []string{open("DISK", "typed"), format("DISK"), formatted("true typed")}},
    {"formatting an emptied document", plain, []string{open("DISK", "typed"), change("DISK", ""), format("DISK"), formatted("true ")}},
    {"formatting a closed document", plain, []string{open("DISK", "typed"), shut("DISK"), format("DISK"), formatted("true saved")}},
    {"formatting a document that was never opened", plain, []string{format("DISK"), formatted("true saved")}},
    {"formatting after an edit of an unknown text", plain, []string{
      `>{"jsonrpc":"2.0","method":"textDocument/didChange","params":{"textDocument":{"uri":"DISK","version":2},"contentChanges":[{` + zero + `,"text":"x"}]}}`,
      format("DISK"), formatted("true saved"),
    }},
    {"formatting a document that is nowhere", plain, []string{format("file:///ttsc-no-such-folder/a.ts"), formatted("false ")}},
    {"a formatter that fails", plain, []string{open("DISK", "fails"), format("DISK"), none}},
    {"a formatter without an edit", plain, []string{open("DISK", "clean"), format("DISK"), none}},
  })

  play(true, []row{
    {"a plugin holds back only its own answer", plain, []string{
      ">" + actions("7", a), "+" + result("7", `[`+added+`]`), "<" + foreign, change(b, "x"), "~", "=" + result("7", `[`+added+`,`+fixA+`]`),
    }},
    {"late actions of a closed document", plain, []string{">" + actions("7", a), "+" + result("7", `[`+added+`]`), shut(a), "~", "=" + result("7", `[`+added+`]`)}},
    {"late actions of a plugin's kind for a closed document", plain, []string{"?" + actions("7", a, fixAll), shut(a), "~", none}},
    {"late actions of a plugin's kind for an edited document", plain, []string{"?" + actions("7", a, fixAll), change(a, "x"), "~", none}},
    {"late actions beside an edited document", plain, []string{"?" + actions("7", a, fixAll), change(b, "x"), "~", "=" + result("7", `[`+fixA+`]`)}},

    {"a late edit of an edited document", plain, []string{"?" + command("ttsc.custom", `["file:///a.ts"]`), change(a, "x"), "~", null}},
    {"a late edit of an edited and saved document", plain, []string{"?" + command("ttsc.custom", "[]"), change(a, "x"), save(a), "~", null}},
    {"a late edit of a closed document", plain, []string{"?" + command("ttsc.custom", "[]"), shut(a), "~", null}},
    {"a late edit beside an edited document", plain, []string{"?" + command("ttsc.custom", "[]"), change(b, "x"), "~", edited("ttsc.custom")}},

    {"late formatting of an edited document", plain, []string{open("DISK", "typed"), format("DISK"), change("DISK", "x"), "~", none}},
    {"late formatting of a closed document", plain, []string{open("DISK", "typed"), format("DISK"), shut("DISK"), "~", none}},
    {"late formatting beside an edited document", plain, []string{open("DISK", "typed"), format("DISK"), change(b, "x"), "~", formatted("true typed")}},

    {"a late failure on an edited document", plain, []string{"?" + command("ttsc.fail", `["file:///a.ts"]`), change(a, "x"), "~", null}},
    {"a late failure beside an edited document", plain, []string{change(b, "x"), "?" + command("ttsc.fail", `["file:///a.ts"]`), change(b, "y"), "~", failed}},
    {"a late failure of a command on any document", plain, []string{open(a, "typed"), "?" + command("ttsc.fail", "[]"), change(a, "x"), save(a), "~", null}},
    // A document opened with its saved text has never changed before.
    {"a late failure after the first edit of a document", plain, []string{open("DISK", "saved"), "?" + command("ttsc.fail", "[]"), change("DISK", "x"), save("DISK"), "~", null}},
  })
}

// ownedAnswers returns a source that answers once release is closed, and writes
// what it was asked into the edits it returns.
func ownedAnswers(t *testing.T, release <-chan struct{}) *stubSource {
  return &stubSource{
    codeActionKinds: []string{"source.custom"},
    commands:        []string{"ttsc.lint.fixAll", "ttsc.custom", "ttsc.none", "ttsc.refuse", "ttsc.fail", "ttsc.format.document"},
    actionsFor: func(uri string, rng driver.LSPRange, ctx driver.LSPCodeActionContext) []driver.LSPCodeAction {
      <-release
      switch uri {
      case "file:///asked.ts":
        span, _ := json.Marshal(rng)
        context, _ := json.Marshal(ctx)
        return []driver.LSPCodeAction{{Title: "asked", Command: &driver.LSPCommand{Title: "asked", Command: "tsgo.asked", Arguments: []json.RawMessage{span, context}}}}
      case "file:///unsaved.ts":
        t.Error("the source was asked for the actions of an unsaved document")
      case "file:///named.ts":
        return []driver.LSPCodeAction{
          {Title: "hidden", Command: &driver.LSPCommand{Title: "hidden", Command: "ttsc.lint.fixAll"}},
          {Title: "own", Command: &driver.LSPCommand{Title: "own", Command: "ttsc.custom"}},
          {Title: "hidden too", Command: &driver.LSPCommand{Title: "hidden too", Command: "ttsc.none"}},
          {Title: "foreign", Command: &driver.LSPCommand{Title: "foreign", Command: "tsgo.extract"}},
        }
      }
      return []driver.LSPCodeAction{{Title: "fix " + uri, Kind: "source.fixAll.ttsc"}}
    },
    execute: func(command string, arguments []json.RawMessage) (*driver.LSPWorkspaceEdit, error) {
      <-release
      text := command
      for _, argument := range arguments {
        text += " " + string(argument)
      }
      if strings.Contains(text, "unsaved.ts") {
        t.Errorf("the source was asked to run %s on an unsaved document", text)
      }
      switch command {
      case "ttsc.none":
        return nil, nil
      case "ttsc.refuse":
        return nil, driver.ErrCommandNotHandled
      case "ttsc.fail":
        return nil, errors.New("broken")
      }
      return &driver.LSPWorkspaceEdit{Changes: map[string][]driver.LSPTextEdit{"file:///a.ts": {{NewText: text}}}}, nil
    },
    executeWithContent: func(command string, arguments []json.RawMessage, content string, buffered bool) (*driver.LSPWorkspaceEdit, error) {
      <-release
      var uri string
      if command != "ttsc.format.document" || len(arguments) != 1 || json.Unmarshal(arguments[0], &uri) != nil {
        t.Errorf("the formatter was asked to run %s %s", command, arguments)
      }
      switch content {
      case "fails":
        return nil, errors.New("broken")
      case "clean":
        return nil, nil
      }
      text := "false " + content
      if buffered {
        text = "true " + content
      }
      return &driver.LSPWorkspaceEdit{Changes: map[string][]driver.LSPTextEdit{
        uri: {{
          Range:   driver.LSPRange{Start: driver.LSPPosition{Character: 1}, End: driver.LSPPosition{Line: 2, Character: 3}},
          NewText: text,
        }},
        "file:///foreign.ts": {{NewText: "of another document"}},
      }}, nil
    },
  }
}
