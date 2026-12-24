//go:build ignore

// Temporary, not for merging. Reads a dump of runtime/debug.WriteHeapDump and
// says which size classes hold span memory beside their live objects, who
// allocated the objects that keep those spans, and who allocated what died
// (samchon/ttsc#2903).
package main

import (
  "bufio"
  "encoding/binary"
  "fmt"
  "io"
  "math"
  "os"
  "sort"
  "strings"
)

const pageSize = 8192

// profileRate is what the probe sets runtime.MemProfileRate to.
const profileRate = 16384

var classSizes = []uint64{8, 16, 24, 32, 48, 64, 80, 96, 112, 128, 144, 160, 176, 192, 208, 224, 240, 256, 288, 320, 352, 384, 416, 448, 480, 512, 576, 640, 704, 768, 896, 1024, 1152, 1280, 1408, 1536, 1792, 2048, 2304, 2688, 3072, 3200, 3456, 4096, 4864, 5376, 6144, 6528, 6784, 6912, 8192, 9472, 9728, 10240, 10880, 12288, 13568, 14336, 16384, 18432, 19072, 20480, 21760, 24576, 27264, 28672, 32768}
var classPages = []uint64{1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 1, 2, 1, 2, 1, 3, 2, 3, 1, 3, 2, 3, 4, 5, 6, 1, 7, 6, 5, 4, 3, 5, 7, 2, 9, 7, 5, 8, 3, 10, 7, 4}

type span struct {
  first, last, size, bytes, count uint64
  bases                           []uint64
}

func (s *span) spare() uint64 { return s.bytes - min(s.bytes, s.size*s.count) }

type reader struct{ *bufio.Reader }

func (r reader) number() uint64 {
  value, err := binary.ReadUvarint(r)
  if err != nil {
    panic(err)
  }
  return value
}

func (r reader) numbers(count int) {
  for range count {
    r.number()
  }
}

func (r reader) skip() uint64 {
  length := r.number()
  for rest := length; rest > 0; {
    done, err := r.Discard(int(min(rest, 1<<20)))
    if err != nil {
      panic(err)
    }
    rest -= uint64(done)
  }
  return length
}

func (r reader) text() string {
  data := make([]byte, r.number())
  if _, err := io.ReadFull(r, data); err != nil {
    panic(err)
  }
  return string(data)
}

func (r reader) fields() {
  for r.number() != 0 {
    r.number()
  }
}

type site struct {
  size, allocs, frees uint64
  stack               []string
}

func pagesOf(size uint64) uint64 {
  index := sort.Search(len(classSizes), func(at int) bool { return classSizes[at] >= size })
  if index < len(classSizes) && classSizes[index] == size {
    return classPages[index]
  }
  return (size + pageSize - 1) / pageSize
}

func classOf(size uint64) uint64 {
  index := sort.Search(len(classSizes), func(at int) bool { return classSizes[at] >= size })
  if index < len(classSizes) {
    return classSizes[index]
  }
  return (size + pageSize - 1) / pageSize * pageSize
}

func main() {
  file, err := os.Open(os.Args[1])
  if err != nil {
    panic(err)
  }
  r := reader{bufio.NewReaderSize(file, 1<<20)}
  if header, err := r.ReadString('\n'); err != nil || header != "go1.7 heap dump\n" {
    panic(fmt.Sprint(header, err))
  }
  var spans []*span
  var current *span
  sites := map[uint64]*site{}
  samples := map[uint64]uint64{}
  var inUse, live uint64
  for tag := r.number(); tag != 0; tag = r.number() {
    switch tag {
    case 1:
      address := r.number()
      size := r.skip()
      r.fields()
      if current != nil && current.size == size && address > current.last && (address-current.last)%size == 0 {
        // Of the places where the span can start, those that hold this one too.
        var bases []uint64
        for _, base := range current.bases {
          if address+size <= base+current.bytes {
            bases = append(bases, base)
          }
        }
        if len(bases) != 0 {
          current.bases, current.last = bases, address
          current.count++
          continue
        }
      }
      pages := pagesOf(size)
      current = &span{first: address, last: address, size: size, bytes: pages * pageSize, count: 1}
      for page := range pages {
        base := address/pageSize*pageSize - page*pageSize
        if (address-base)%size == 0 && address+size <= base+current.bytes {
          current.bases = append(current.bases, base)
        }
      }
      if len(current.bases) == 0 {
        current.bases = []uint64{address / pageSize * pageSize}
      }
      spans = append(spans, current)
    case 2:
      r.skip()
      r.number()
    case 3:
      r.numbers(2)
      r.skip()
      r.number()
    case 4:
      r.numbers(8)
      r.skip()
      r.numbers(4)
    case 5:
      r.numbers(3)
      r.skip()
      r.numbers(3)
      r.skip()
      r.fields()
    case 6:
      r.numbers(4)
      r.skip()
      r.skip()
      r.number()
    case 7, 11:
      r.numbers(5)
    case 8:
      r.numbers(2)
    case 9:
      r.numbers(3)
    case 10:
      r.numbers(6)
      live = r.number()
      r.numbers(2)
      inUse = r.number()
      r.numbers(14 + 256 + 1)
    case 12, 13:
      r.number()
      r.skip()
      r.fields()
    case 14:
      r.numbers(7)
    case 15:
      r.numbers(6)
    case 16:
      bucket := r.number()
      found := &site{size: r.number()}
      for range r.number() {
        name := r.text()
        r.skip()
        r.number()
        found.stack = append(found.stack, name)
      }
      found.allocs, found.frees = r.number(), r.number()
      sites[bucket] = found
    case 17:
      address := r.number()
      samples[address] = r.number()
    default:
      panic(fmt.Sprintf("tag %d", tag))
    }
  }

  const mebi = 1 << 20
  type class struct {
    size, spans, bytes, live uint64
    // sparse is the spare memory of spans that are at most half full.
    sparse uint64
  }
  classes := map[uint64]*class{}
  var whole, held uint64
  for _, s := range spans {
    size := s.size
    if size > 32768 {
      size = 32769
    }
    c := classes[size]
    if c == nil {
      c = &class{size: size}
      classes[size] = c
    }
    c.spans++
    c.bytes += s.bytes
    c.live += s.size * s.count
    if 2*s.size*s.count <= s.bytes {
      c.sparse += s.spare()
    }
    whole += s.bytes
    held += s.size * s.count
  }
  fmt.Printf("spans found %.1f of %.1f MiB, objects %.1f of %.1f MiB, spare %.1f MiB\n",
    float64(whole)/mebi, float64(inUse)/mebi, float64(held)/mebi, float64(live)/mebi, float64(whole-held)/mebi)
  var ordered []*class
  for _, c := range classes {
    ordered = append(ordered, c)
  }
  sort.Slice(ordered, func(a, b int) bool {
    return ordered[a].bytes-ordered[a].live > ordered[b].bytes-ordered[b].live
  })
  for _, c := range ordered[:min(30, len(ordered))] {
    fmt.Printf("class %5d: spans %6d, %6.1f MiB, live %6.1f, spare %6.1f, of spans at most half full %6.1f\n",
      c.size, c.spans, float64(c.bytes)/mebi, float64(c.live)/mebi, float64(c.bytes-c.live)/mebi, float64(c.sparse)/mebi)
  }

  // A sampled object stands for all like it, with its share of the spare
  // memory of its span.
  sort.Slice(spans, func(a, b int) bool { return spans[a].first < spans[b].first })
  weight := func(size uint64) float64 { return 1 / (1 - math.Exp(-float64(size)/profileRate)) }
  kept, keptWhole, dead, deadWhole := map[string]float64{}, map[string]float64{}, map[string]float64{}, map[string]float64{}
  add := func(self, whole map[string]float64, stack []string, amount float64) {
    own := ""
    seen := map[string]bool{}
    for _, name := range stack {
      if own == "" && !strings.HasPrefix(name, "runtime.") && !strings.HasPrefix(name, "slices.") && !strings.Contains(name, "core.(*Arena") && !strings.HasPrefix(name, "internal/runtime") {
        own = name
      }
      if !seen[name] {
        seen[name] = true
        whole[name] += amount
      }
    }
    self[own] += amount
  }
  // The same for each of the classes with most spare memory.
  type part struct{ beside, alive, dead map[string]float64 }
  parts := map[uint64]part{}
  for _, c := range ordered[:min(6, len(ordered))] {
    parts[c.size] = part{map[string]float64{}, map[string]float64{}, map[string]float64{}}
  }
  ignored := map[string]float64{}
  for address, bucket := range samples {
    index := sort.Search(len(spans), func(at int) bool { return spans[at].first > address }) - 1
    found := sites[bucket]
    if index < 0 || found == nil || address > spans[index].last {
      continue
    }
    s := spans[index]
    add(kept, keptWhole, found.stack, float64(s.spare())/float64(s.count)*weight(found.size))
    if p, ok := parts[s.size]; ok {
      add(p.beside, ignored, found.stack, float64(s.spare())/float64(s.count)*weight(found.size))
      add(p.alive, ignored, found.stack, float64(s.size)*weight(found.size))
    }
  }
  for _, s := range sites {
    if s.frees != 0 {
      add(dead, deadWhole, s.stack, float64(s.frees*classOf(s.size))*weight(s.size))
      if p, ok := parts[classOf(s.size)]; ok {
        add(p.dead, ignored, s.stack, float64(s.frees*classOf(s.size))*weight(s.size))
      }
    }
  }
  show := func(title string, amounts map[string]float64, count int) {
    names := make([]string, 0, len(amounts))
    for name := range amounts {
      names = append(names, name)
    }
    sort.Slice(names, func(a, b int) bool { return amounts[names[a]] > amounts[names[b]] })
    fmt.Println("---", title)
    for _, name := range names[:min(count, len(names))] {
      label := strings.NewReplacer("github.com/microsoft/TypeScript/tsc/internal/", "", "github.com/samchon/ttsc/packages/", "").Replace(name)
      fmt.Printf("%8.1f MiB  %.150s\n", amounts[name]/mebi, label)
    }
  }
  show("spare memory beside the objects of", kept, 40)
  show("spare memory beside the objects of, with callees", keptWhole, 60)
  show("collected objects of", dead, 40)
  show("collected objects of, with callees", deadWhole, 70)
  for _, c := range ordered[:min(6, len(ordered))] {
    show(fmt.Sprintf("class %d, spare memory beside the objects of", c.size), parts[c.size].beside, 12)
    show(fmt.Sprintf("class %d, live objects of", c.size), parts[c.size].alive, 12)
    show(fmt.Sprintf("class %d, collected objects of", c.size), parts[c.size].dead, 12)
  }
}
