package lspserver

import "encoding/json"

// documentNotification is what the proxy reads from textDocument/didOpen,
// didChange, didSave and didClose. One message is decoded once, whatever
// number of handlers uses it: its text can be the whole document.
type documentNotification struct {
  TextDocument struct {
    URI     string `json:"uri"`
    Version *int   `json:"version"`
    Text    string `json:"text"`
  } `json:"textDocument"`
  ContentChanges []documentContentChange `json:"contentChanges"`
}

// documentContentChange is one entry of contentChanges. Without a range, Text
// replaces the whole document.
type documentContentChange struct {
  Range *lspRangeWire `json:"range"`
  Text  string        `json:"text"`
}

// decodeDocumentNotification reads the params of one document notification. It
// reports false when they cannot be read in full; the URI is kept when the
// params still name one, so a caller can distrust that document.
func (p *Proxy) decodeDocumentNotification(env Envelope) (documentNotification, bool) {
  var params documentNotification
  decode := p.decodeParams
  if decode == nil {
    decode = json.Unmarshal
  }
  err := decode(env.Params, &params)
  return params, err == nil && params.TextDocument.URI != ""
}
