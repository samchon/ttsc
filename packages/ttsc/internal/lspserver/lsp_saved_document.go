package lspserver

import (
  "os"

  "github.com/samchon/ttsc/packages/ttsc/driver/pathidentity"
)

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
  p.markDocumentClean(uri)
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
  path, err := pathidentity.FromURI(uri)
  if err != nil {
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
  path, err := pathidentity.FromURI(uri)
  if err != nil {
    return
  }
  key := projectInputFileURI(path)
  delete(p.savedDocuments, key)
  text, held := p.cachedDocumentText(uri)
  if !held {
    return
  }
  if file, err := os.Stat(path); err == nil {
    if p.savedDocuments == nil {
      p.savedDocuments = map[string]savedDocument{}
    }
    p.savedDocuments[key] = savedDocument{text: text, file: file}
  }
}

// matches checks the file for a change notification. Creation and deletion
// always invalidate the save. The editor pump checks each path at most once
// per batch and never holds the diagnostics lock across a disk read (#3376).
func (saved savedDocument) matches(uri string) bool {
  // Only a local file has a save to match.
  path, _ := pathidentity.FromURI(uri)
  file, err := os.Stat(path)
  return err == nil &&
    file.Mode().IsRegular() &&
    file.ModTime().Equal(saved.file.ModTime()) &&
    file.Size() == saved.file.Size() &&
    documentTextMatchesDisk(uri, saved.text)
}
