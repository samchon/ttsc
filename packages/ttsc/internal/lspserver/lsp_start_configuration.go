package lspserver

import (
  "bytes"
  "encoding/json"
  "strings"
)

// statesStartConfiguration reports whether a message only tells the settings
// the session started with. The editor pump calls it once for every message.
//
// A client that synchronizes a settings section sends it once right after
// `initialized`, before anything has changed; VS Code does. The start of the
// session has asked for everything such a notification would ask for again.
//
// Between the two only opened documents, answers and `$/` notifications may
// stand. Whatever else the client says means that the session is under way, and
// a later notification is a change. So is one without settings: a client that
// lets the server pull them sends it for a change alone.
func (p *Proxy) statesStartConfiguration(env Envelope) bool {
  starting := p.starting
  switch {
  case env.Method == methodInitialized:
    p.starting = true
    return false
  case env.IsResponse(), env.Method == methodDidOpen,
    env.Method != methodCancelRequest && strings.HasPrefix(env.Method, "$/"):
    return false
  }
  p.starting = false
  if !starting || env.Method != methodDidChangeConfiguration {
    return false
  }
  var params struct {
    Settings json.RawMessage `json:"settings"`
  }
  return json.Unmarshal(env.Params, &params) == nil &&
    len(params.Settings) > 0 &&
    !bytes.Equal(bytes.TrimSpace(params.Settings), []byte("null"))
}
