package lspserver

import (
  "encoding/json"
  "io"
  "slices"
  "testing"
)

type capabilityProducer struct{ NullPluginSource }

func (capabilityProducer) CommandIDs() []string {
  return []string{"ttsc.lint.fixAll", "ttsc.format.document"}
}

func (capabilityProducer) CodeActionKinds() []string {
  return []string{"quickfix", "source.fixAll.ttsc"}
}

func (capabilityProducer) CompletionHints() []LSPCompletionHint {
  return []LSPCompletionHint{{After: "@"}}
}

// TestLSPInitializeMergesPluginCapabilities verifies initialize augmentation
// adds local capabilities without replacing the upstream editor contract.
//
// 1. Track an initialize request and supply authored upstream capabilities.
// 2. Require original providers, command IDs and kinds beside local additions.
// 3. Send an unrelated response and require its original bytes.
//
// @evidence contracts/testing.md#behavioral-verification Calls the production proxy's editor and upstream envelope operations with a supplied in-process capability provider. The resulting initialize response must preserve upstream diagnostics, hover, symbols and references while adding local format, commands, kinds and the trigger once.
// @evidence contracts/testing.md#independent-expectations The authored upstream response and supplied plugin capabilities define exact union lists and preserve independent fields, including the code-action resolve flag. Literal IDs distinguish matching and unrelated responses.
// @evidence contracts/testing.md#distinguishing-cases Shared quickfix and @ values expose duplicate insertion. Upstream-only providers and local-only formatting expose replacement or omission. Unmatched responses expose overbroad rewriting.
// @evidence contracts/testing.md#execution-ownership This discoverable Go proxy unit uses the supported per-instance PluginSource and supplied JSON messages. No native sidecar, consumer install or stdio process starts.
func TestLSPInitializeMergesPluginCapabilities(t *testing.T) {
  proxy := NewProxy(ProxyOptions{EditorOut: io.Discard, UpstreamIn: io.Discard, Source: capabilityProducer{}})
  request := mustParseEnvelope(t, `{"jsonrpc":"2.0","id":4,"method":"initialize","params":{"capabilities":{}}}`)
  if handled, err := proxy.handleEditorEnvelope(request, nil); err != nil || handled {
    t.Fatalf("initialize forwarding admission = %v, %v", handled, err)
  }
  raw := `{"jsonrpc":"2.0","id":4,"result":{"capabilities":{` +
    `"hoverProvider":true,"documentSymbolProvider":true,"referencesProvider":true,"diagnosticProvider":{"interFileDependencies":true},` +
    `"codeActionProvider":{"resolveProvider":true,"codeActionKinds":["quickfix","refactor"]},` +
    `"completionProvider":{"triggerCharacters":[".","@"]},` +
    `"executeCommandProvider":{"commands":["typescript.command"]}}}}`
  augmented := proxy.augmentUpstream(mustParseEnvelope(t, raw), []byte(raw))
  var reply struct {
    ID     int `json:"id"`
    Result struct {
      Capabilities struct {
        HoverProvider              bool `json:"hoverProvider"`
        DocumentSymbolProvider     bool `json:"documentSymbolProvider"`
        ReferencesProvider         bool `json:"referencesProvider"`
        DocumentFormattingProvider bool `json:"documentFormattingProvider"`
        DiagnosticProvider         struct {
          InterFileDependencies bool `json:"interFileDependencies"`
        } `json:"diagnosticProvider"`
        CodeActionProvider struct {
          ResolveProvider bool     `json:"resolveProvider"`
          Kinds           []string `json:"codeActionKinds"`
        } `json:"codeActionProvider"`
        CompletionProvider struct {
          Triggers []string `json:"triggerCharacters"`
        } `json:"completionProvider"`
        ExecuteCommandProvider struct {
          Commands []string `json:"commands"`
        } `json:"executeCommandProvider"`
      } `json:"capabilities"`
    } `json:"result"`
  }
  if err := json.Unmarshal(augmented, &reply); err != nil {
    t.Fatalf("decode initialize response: %v", err)
  }
  caps := reply.Result.Capabilities
  if reply.ID != 4 || !caps.HoverProvider || !caps.DocumentSymbolProvider || !caps.ReferencesProvider || !caps.DiagnosticProvider.InterFileDependencies || !caps.DocumentFormattingProvider || !caps.CodeActionProvider.ResolveProvider {
    t.Errorf("lost initialize response identity or capability: %s", augmented)
  }
  if !slices.Equal(caps.CodeActionProvider.Kinds, []string{"quickfix", "refactor", "source.fixAll.ttsc"}) {
    t.Errorf("code action kinds = %v", caps.CodeActionProvider.Kinds)
  }
  if !slices.Equal(caps.CompletionProvider.Triggers, []string{".", "@"}) {
    t.Errorf("completion triggers = %v", caps.CompletionProvider.Triggers)
  }
  if !slices.Equal(caps.ExecuteCommandProvider.Commands, []string{"typescript.command", "ttsc.lint.fixAll", "ttsc.format.document"}) {
    t.Errorf("workspace commands = %v", caps.ExecuteCommandProvider.Commands)
  }
  const other = `{"jsonrpc":"2.0","id":5,"result":{"capabilities":{}}}`
  if got := proxy.augmentUpstream(mustParseEnvelope(t, other), []byte(other)); string(got) != other {
    t.Errorf("unrelated response was rewritten: %s", got)
  }
}
