package driver_test

import (
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/test/contentmapper"
)

// serveContentMapper answers for the mapper of writeContentMapperProject: a
// `.sql` file whose text names one column becomes a module exporting a `query`
// whose only property is that column.
func serveContentMapper(t *testing.T) *contentmapper.Log {
  t.Helper()
  return contentmapper.Serve(t, contentmapper.Mapper{Transform: func(_, content string) string {
    return contentmapper.Query(content, "string")
  }})
}

// writeContentMapperProject writes a project whose index.ts reads
// `query.name` from query.sql, which only the project's content mapper can
// turn into TypeScript, and returns its root. The mapper hook belongs to the
// process, so the calling test runs alone.
func writeContentMapperProject(t *testing.T) string {
  t.Helper()
  runAlone(t)
  root := t.TempDir()
  writeProjectFile(t, root, "tsconfig.json", `{
  "compilerOptions": { "lib":["es5"],"skipDefaultLibCheck":true, "module": "commonjs", "target": "es2020", "outDir": "bin", "strict": true },
  "files": ["index.ts"],
  "contentMappers": [{ "package": "sql-mapper", "extensions": [".sql"] }]
}
`)
  writeProjectFile(t, root, "index.ts", "import { query } from \"./query.sql\";\nexport const value: string = query.name;\n")
  writeProjectFile(t, root, "query.sql", "name\n")
  writeProjectFile(t, root, "node_modules/sql-mapper/package.json", `{
  "name": "sql-mapper",
  "version": "1.0.0",
  "typescript": { "contentMapper": { "exec": ["mapper"] } }
}
`)
  return root
}
