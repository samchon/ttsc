package lspserver

import (
  "bytes"
  "encoding/json"
  "slices"
)

// openDocument is what the proxy remembers of a document the editor has open,
// to know when its plugin findings follow another change.
type openDocument struct {
  // order counts the documents the session opened before this one.
  order uint64

  // asked is the pluginState that the newest request about the document's
  // findings was made for.
  asked uint64
}

// followingAnswer names the one request that asks about an open document because
// something else changed. The zero value names none.
type followingAnswer struct {
  uri        string
  generation uint64
}

// The findings of a document depend on other files. A save, a watched change or
// the end of an unsaved text therefore moves the state that plugins answer
// from, and every open document without unsaved text is asked again
// (samchon/ttsc#2887).
//
// The requests run in the background, one at a time, because a plugin process
// answers one at a time. An editor request or a further save then waits for at
// most one of them, however many documents are open. A state that moves in
// between revokes the answer on its way and makes every document wait for its
// turn again, so a series of changes asks about each document once after the
// last one.

// rememberOpenDocument starts to follow the document the editor opened.
func (p *Proxy) rememberOpenDocument(uri string) {
  p.diagnosticsMu.Lock()
  defer p.diagnosticsMu.Unlock()
  if p.openDocuments == nil {
    p.openDocuments = map[string]*openDocument{}
  }
  p.openDocuments[uri] = &openDocument{order: p.openedDocuments, asked: p.pluginState}
  p.openedDocuments++
}

// movePluginState records that a file or an unsaved text that plugins answered
// from is no longer what it was. The change must already be queued for the
// plugin processes: a request that starts after this call then carries it.
func (p *Proxy) movePluginState() {
  p.diagnosticsMu.Lock()
  defer p.diagnosticsMu.Unlock()
  p.pluginState++
  // Only the answer of a following request is revoked. The one to a saved or an
  // opened document is shown at once, and corrected by the next following one.
  following := p.following
  if following.uri != "" && p.diagnosticGeneration[following.uri] == following.generation {
    p.diagnosticGeneration[following.uri]++
  }
}

// followOpenDocuments asks again about every open document whose findings
// belong to an older state.
func (p *Proxy) followOpenDocuments() {
  p.openDocumentsRefresh.schedule(func(uint64) {
    for !p.openDocumentsRefresh.ended() {
      following, projectGeneration := p.nextFollowingDocument()
      if following.uri == "" {
        return
      }
      p.publishMergedPluginDiagnostics(following.uri, nil, true, following.generation, projectGeneration)
    }
  })
}

// nextFollowingDocument starts the request for the open document whose findings
// are oldest, and the one opened first among equals, so that no document waits
// forever while changes keep coming. It names none when all are up to date, and
// while a saved document waits for its answer: the save asks for the rest once
// it has it.
//
// It takes a new generation for the document, but none for the project, whose
// findings a saved document may be about to publish.
func (p *Proxy) nextFollowingDocument() (followingAnswer, uint64) {
  p.diagnosticsMu.Lock()
  defer p.diagnosticsMu.Unlock()
  p.following = followingAnswer{}
  if p.savesInProgress != 0 {
    return p.following, 0
  }
  var next *openDocument
  for uri, document := range p.openDocuments {
    if _, dirty := p.dirtyDocuments[uri]; dirty || document.asked == p.pluginState {
      continue
    }
    if next == nil || document.asked < next.asked || document.asked == next.asked && document.order < next.order {
      next, p.following.uri = document, uri
    }
  }
  if next != nil {
    p.diagnosticGeneration[p.following.uri]++
    p.following.generation = p.diagnosticGeneration[p.following.uri]
  }
  return p.following, p.projectDiagnosticGeneration
}

// startDiagnosticsRequest reports whether the answer to a request about uri can
// still be published, and records the state it will be of.
func (p *Proxy) startDiagnosticsRequest(uri string, generation uint64) bool {
  p.diagnosticsMu.Lock()
  defer p.diagnosticsMu.Unlock()
  if _, dirty := p.dirtyDocuments[uri]; dirty || p.diagnosticGeneration[uri] != generation {
    return false
  }
  if document, open := p.openDocuments[uri]; open {
    document.asked = p.pluginState
  }
  return true
}

// followingAnswerTellsNoProjectNews reports whether the project findings of an
// answer need no publication: it answers a following request, and the state has
// moved again or the editor already shows the same findings. Every such request
// brings the findings of the whole project, so each open document would publish
// them once more.
func (p *Proxy) followingAnswerTellsNoProjectNews(uri string, generation uint64, publication *LSPProjectDiagnostics) bool {
  p.diagnosticsMu.Lock()
  defer p.diagnosticsMu.Unlock()
  if p.following != (followingAnswer{uri: uri, generation: generation}) {
    return false
  }
  return p.diagnosticGeneration[uri] != generation ||
    p.projectDiagnosticsURI == publication.URI &&
      slices.EqualFunc(p.projectDiagnostics.diagnostics, marshalProjectDiagnostics(publication), func(left, right json.RawMessage) bool {
        return bytes.Equal(left, right)
      })
}
