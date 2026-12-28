package lspserver

import (
  "encoding/json"
  "io"
  "reflect"
  "testing"
)

type capabilityProducer struct {
  NullPluginSource
  commands, kinds, triggers []string
}

func (producer capabilityProducer) CommandIDs() []string { return producer.commands }

func (producer capabilityProducer) CodeActionKinds() []string { return producer.kinds }

func (producer capabilityProducer) CompletionHints() []LSPCompletionHint {
  hints := []LSPCompletionHint{}
  for _, trigger := range producer.triggers {
    hints = append(hints, LSPCompletionHint{After: trigger})
  }
  return hints
}

// TestLSPInitializeMergesPluginCapabilities verifies the capabilities the editor
// is told of: the server's own and the plugins', each once.
//
// An editor sends only what the initialize result offers. A plugin's kind,
// command or trigger that is missing there is never asked for, and a capability
// of the server that was lost with it disables the compiler's own features.
//
//  1. Send an initialize request through the proxy and answer it for the server.
//  2. Require the whole result, or the server's own bytes where a plugin has
//     nothing to add.
//  3. Send the same answer again and one of another request, and require both
//     unchanged.
//
// @evidence contracts/testing.md#behavioral-verification The real proxy tracks the request and rewrites the answer; the whole decoded result is compared.
// @evidence contracts/testing.md#independent-expectations Every result is an authored literal of the union of both sides.
// @evidence contracts/testing.md#distinguishing-cases A server that offers, refuses, limits or omits code actions meets plugins with and without kinds. Shared values expose doubled entries, and hidden commands stand apart from hidden providers.
// @evidence contracts/testing.md#execution-ownership In-package Go unit with a supplied source value and authored messages; no process starts.
func TestLSPInitializeMergesPluginCapabilities(t *testing.T) {
  lint := []string{"ttsc.lint.fixAll"}
  fixing := []string{"source.fixAll.ttsc"}
  for _, row := range []struct {
    name    string
    options ProxyOptions
    source  capabilityProducer
    server  string
    // want is empty where the server's answer passes as it is.
    want string
  }{
    {
      "both sides offer everything", ProxyOptions{},
      capabilityProducer{commands: []string{"ttsc.lint.fixAll", "ttsc.format.document"}, kinds: []string{"quickfix", "source.fixAll.ttsc"}, triggers: []string{"@"}},
      `{"serverInfo":{"name":"tsgo"},"capabilities":{"hoverProvider":true,"diagnosticProvider":{"interFileDependencies":true},"codeActionProvider":{"resolveProvider":true,"codeActionKinds":["quickfix","refactor"]},"completionProvider":{"resolveProvider":true,"triggerCharacters":[".","@"]},"executeCommandProvider":{"workDoneProgress":true,"commands":["typescript.command"]}}}`,
      `{"serverInfo":{"name":"tsgo"},"capabilities":{"hoverProvider":true,"diagnosticProvider":{"interFileDependencies":true},"codeActionProvider":{"resolveProvider":true,"codeActionKinds":["quickfix","refactor","source.fixAll.ttsc"]},"completionProvider":{"resolveProvider":true,"triggerCharacters":[".","@"]},"executeCommandProvider":{"workDoneProgress":true,"commands":["typescript.command","ttsc.lint.fixAll","ttsc.format.document"]},"documentFormattingProvider":true}}`,
    },
    {
      "names that are empty", ProxyOptions{},
      capabilityProducer{commands: []string{"", "ttsc.lint.fixAll"}, kinds: []string{"", "quickfix"}, triggers: []string{"", "@"}},
      `{"capabilities":{}}`,
      `{"capabilities":{"codeActionProvider":{"codeActionKinds":["quickfix"]},"executeCommandProvider":{"commands":["ttsc.lint.fixAll"]},"completionProvider":{"triggerCharacters":["@"]}}}`,
    },
    {
      "no code actions of the server", ProxyOptions{}, capabilityProducer{commands: lint},
      `{"capabilities":{"codeActionProvider":false}}`,
      `{"capabilities":{"codeActionProvider":true,"executeCommandProvider":{"commands":["ttsc.lint.fixAll"]}}}`,
    },
    {
      "kinds beside no code actions of the server", ProxyOptions{}, capabilityProducer{kinds: fixing},
      `{"capabilities":{"codeActionProvider":false}}`,
      `{"capabilities":{"codeActionProvider":{"codeActionKinds":["source.fixAll.ttsc"]}}}`,
    },
    {
      "kinds beside an unnamed provider", ProxyOptions{}, capabilityProducer{kinds: fixing},
      `{"capabilities":{}}`,
      `{"capabilities":{"codeActionProvider":{"codeActionKinds":["source.fixAll.ttsc"]}}}`,
    },
    {
      "a server without capabilities", ProxyOptions{}, capabilityProducer{triggers: []string{"@evidence "}},
      `{}`,
      `{"capabilities":{"completionProvider":{"triggerCharacters":[" "]}}}`,
    },
    {
      "a command beside code actions of every kind", ProxyOptions{}, capabilityProducer{commands: lint, kinds: fixing},
      `{"capabilities":{"codeActionProvider":true}}`,
      `{"capabilities":{"codeActionProvider":true,"executeCommandProvider":{"commands":["ttsc.lint.fixAll"]}}}`,
    },
    {
      "a formatter the server refuses", ProxyOptions{SuppressExecuteCommandProvider: true}, capabilityProducer{commands: []string{"ttsc.format.document"}},
      `{"capabilities":{"codeActionProvider":true,"documentFormattingProvider":false}}`,
      `{"capabilities":{"codeActionProvider":true,"documentFormattingProvider":true}}`,
    },
    {
      "no command provider", ProxyOptions{SuppressExecuteCommandProvider: true}, capabilityProducer{commands: lint},
      `{"capabilities":{"codeActionProvider":false}}`,
      `{"capabilities":{"codeActionProvider":true}}`,
    },
    {
      "hidden and prefixed commands", ProxyOptions{SuppressedExecuteCommandIDs: lint, ExecuteCommandIDPrefix: "ttsc.root."}, capabilityProducer{commands: []string{"ttsc.lint.fixAll", "ttsc.custom"}},
      `{"capabilities":{"codeActionProvider":true}}`,
      `{"capabilities":{"codeActionProvider":true,"executeCommandProvider":{"commands":["ttsc.root.ttsc.custom"]}}}`,
    },
    {
      "kinds beside code actions of every kind", ProxyOptions{}, capabilityProducer{kinds: fixing},
      `{"capabilities":{"codeActionProvider":true}}`, "",
    },
    {
      "no plugin", ProxyOptions{}, capabilityProducer{},
      `{"capabilities":{"codeActionProvider":false}}`, "",
    },
  } {
    t.Run(row.name, func(t *testing.T) {
      row.options.EditorOut, row.options.UpstreamIn, row.options.Source = io.Discard, io.Discard, row.source
      proxy := NewProxy(row.options)
      request := mustParseEnvelope(t, `{"jsonrpc":"2.0","id":4,"method":"initialize","params":{"capabilities":{}}}`)
      if handled, err := proxy.handleEditorEnvelope(request, nil); err != nil || handled {
        t.Fatalf("initialize was kept from the server: %v, %v", handled, err)
      }
      raw := `{"jsonrpc":"2.0","id":4,"result":` + row.server + `}`
      got := string(proxy.augmentUpstream(mustParseEnvelope(t, raw), []byte(raw)))
      if row.want == "" {
        if got != raw {
          t.Errorf("the server's answer was rewritten: %s", got)
        }
      } else {
        var reply, want any
        if err := json.Unmarshal([]byte(got), &reply); err != nil {
          t.Fatalf("%s: %v", got, err)
        }
        if err := json.Unmarshal([]byte(`{"jsonrpc":"2.0","id":4,"result":`+row.want+`}`), &want); err != nil {
          t.Fatal(err)
        }
        if !reflect.DeepEqual(reply, want) {
          t.Errorf("the editor was told %s, want the result %s", got, row.want)
        }
      }
      for _, id := range []string{"4", "5"} {
        other := `{"jsonrpc":"2.0","id":` + id + `,"result":` + row.server + `}`
        if got := string(proxy.augmentUpstream(mustParseEnvelope(t, other), []byte(other))); got != other {
          t.Errorf("an answer that ends no initialize was rewritten: %s", got)
        }
      }
    })
  }
}
