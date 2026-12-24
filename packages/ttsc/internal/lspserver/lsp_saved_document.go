package lspserver

import "os"

// savedDocument is the file as a save left it.
type savedDocument struct {
  text string
  file os.FileInfo
}

// rememberSave records the file behind a saved document. It runs before the
// save schedules its refresh, so that refresh reads this file or a newer one.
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
func (p *Proxy) watcherRepeatsSave(uri string, changeType *int) bool {
  saved, known := p.savedDocuments[uri]
  path, local := filePathFromURI(uri)
  if !known || !local || changeType == nil || *changeType != fileChangeTypeChanged {
    return false
  }
  file, err := os.Stat(path)
  return err == nil &&
    file.ModTime().Equal(saved.file.ModTime()) &&
    file.Size() == saved.file.Size() &&
    documentTextMatchesDisk(uri, saved.text)
}
