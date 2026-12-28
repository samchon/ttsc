package evidence

// evidenceSession holds what one Check works with, apart from its
// configuration: the reader of the files, the JavaScript loaders and what they
// answered before. The zero value reads the system, asks no loader and
// remembers nothing.
type evidenceSession struct {
  inputs evidenceInputReader
  bridge evidenceBridgeEdge
  memory evidenceMemory
}
