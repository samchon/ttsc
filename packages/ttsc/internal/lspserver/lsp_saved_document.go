package lspserver

import "os"

// savedDocument is the file as a save left it.
type savedDocument struct {
  text string
  file os.FileInfo
}

// followFileOfDocument brings the plugins to a document whose text is now the
// one of its file, asks for its findings and then for those of the other open
// documents.
func (p *Proxy) followFileOfDocument(document documentNotification) {
  uri := document.TextDocument.URI
  p.rememberSave(uri)
  p.invalidateResidentPluginsForURIs(uri)
  p.movePluginState()
  p.refreshPluginCompletionHints()
  p.publishPluginDiagnosticsForSavedDocument(document)
  p.resumePendingProjectDiagnosticRefresh()
}

// documentHasTextOfFile reports whether an edit left an open document with the
// text of its file. Every keystroke asks, so the text is put together and the
// file read only when their sizes allow it.
func (p *Proxy) documentHasTextOfFile(uri string) bool {
  path, local := filePathFromURI(uri)
  if !local {
    return false
  }
  p.diagnosticsMu.Lock()
  held := p.documentText[uri]
  size := 0
  if held != nil {
    size = held.size
  }
  p.diagnosticsMu.Unlock()
  if held == nil {
    return false
  }
  file, err := os.Stat(path)
  if err != nil {
    return false
  }
  // documentTextMatchesDisk ignores a byte order mark on either side.
  switch file.Size() - int64(size) {
  case 0, int64(len(utf8BOM)), -int64(len(utf8BOM)):
    text, _ := p.cachedDocumentText(uri)
    return documentTextMatchesDisk(uri, text)
  }
  return false
}

// rememberSave records the file behind a document whose text is the one of the
// file. It runs before the refresh of that text is scheduled, so the refresh
// reads this file or a newer one.
//
// The editor pump is the only user of the record.
func (p *Proxy) rememberSave(uri string) {
  delete(p.savedDocuments, uri)
  text, held := p.cachedDocumentText(uri)
  path, local := filePathFromURI(uri)
  if !held || !local {
    return
  }
  if file, err := os.Stat(path); err == nil {
    if p.savedDocuments == nil {
      p.savedDocuments = map[string]savedDocument{}
    }
    p.savedDocuments[uri] = savedDocument{text: text, file: file}
  }
}

// watcherRepeatsSave reports whether a watched-file change only tells again of
// the last save of an open document. An editor sends both for every save.
//
// The file must be as that save left it. A later write shows in its time, its
// size or its text, and a creation or a deletion is never a save told twice.
// The editor pump shares each disk check within one decoded batch (#3376).
func (p *Proxy) watcherRepeatsSave(uri string, changeType *int, echoes map[string]bool) bool {
  saved, known := p.savedDocuments[uri]
  if !known || changeType == nil || *changeType != fileChangeTypeChanged {
    return false
  }
  if repeated, checked := echoes[uri]; checked {
    return repeated
  }
  path, local := filePathFromURI(uri)
  if !local {
    return false
  }
  file, err := os.Stat(path)
  echoes[uri] = err == nil &&
    file.ModTime().Equal(saved.file.ModTime()) &&
    file.Size() == saved.file.Size() &&
    documentTextMatchesDisk(uri, saved.text)
  return echoes[uri]
}
