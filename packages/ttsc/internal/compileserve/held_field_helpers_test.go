package compileserve

import (
  "reflect"
)

// heldField reads one field of the held compilation under the lock that a
// request and a release take. synctest.Wait shows a test what came before it,
// but does not order the test's read before a later release (samchon/ttsc#3650).
// read takes the value out of the field, so it runs under the lock too.
func heldField[T any](held *state, name string, read func(reflect.Value) T) T {
  held.mutex.Lock()
  defer held.mutex.Unlock()
  return read(reflect.ValueOf(held.compilation).Elem().FieldByName(name))
}
