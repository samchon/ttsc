package driver

import (
  "context"
  "slices"
  "strings"

  ast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimprinter "github.com/microsoft/typescript-go/shim/printer"
  shimtsoptions "github.com/microsoft/typescript-go/shim/tsoptions"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// programRootMembership uses the 7.1 supported-extension APIs with the Program's
// actual mapper extensions. No root selection is reimplemented here.
func programRootMembership(prog *Program) *TransformMembership {
  if prog.ParsedConfig == nil || prog.ParsedConfig.CompilerOptions() == nil {
    return nil
  }
  options := prog.ParsedConfig.CompilerOptions()
  groups := shimtsoptions.GetSupportedExtensions(options, prog.ParsedConfig.ContentMapperExtensions())
  return transformMembership(prog, shimtsoptions.GetSupportedExtensionsWithJsonIfResolveJsonModule(options, groups))
}

// CaseSensitivity is the 7.1 EmitHost case policy.
func (h *pluginEmitHost) CaseSensitivity() shimtspath.CaseSensitivity {
  return shimcompiler.ProgramCaseSensitivity(h.program)
}

// BaseDirectory is the 7.1 EmitHost project directory.
func (h *pluginEmitHost) BaseDirectory() shimtspath.RootedDirectoryPath {
  return h.program.BaseDirectory()
}

// ContentMapperExtensionForFileName resolves the mapper for this source file.
func (h *pluginEmitHost) ContentMapperExtensionForFileName(fileName shimtspath.RootedFilePath) string {
  return h.program.ContentMapperExtensionForFileName(fileName)
}

// ContentMapperExtensionRewrites is the 7.1 EmitHost list of content-mapper
// output extension rewrites.
func (h *pluginEmitHost) ContentMapperExtensionRewrites() []shimtspath.ExtensionRewrite {
  return h.program.ContentMapperExtensionRewrites()
}

// NewEmitResolver is the 7.1 EmitHost resolver for one emit context, guarded
// to the program's original member accesses.
func (h *pluginEmitHost) NewEmitResolver(emitContext *shimprinter.EmitContext) shimprinter.EmitResolver {
  return guardedEmitResolver{h.checker.NewEmitResolver(emitContext), h.originalMembers}
}

// handleNoEmit applies noEmitOnError's whole-program diagnostic gate. A nil
// result means emit may proceed. A finding this driver withholds from reports
// closes no gate. The caller has handled noEmit.
func (p *Program) handleNoEmit(ctx context.Context) (*shimcompiler.EmitResult, error) {
  if !p.TSProgram.Options().NoEmitOnError.IsTrue() {
    return nil, nil
  }
  return p.sourceGate(ctx, nil)
}

// sourceGate returns the skipped emit that noEmitOnError asks for when files,
// or every file when files is nil, have a finding this driver reports. The
// sources answer as they were loaded and the declarations as the plugins left
// them: a check of an edited tree reads declarations the binder never saw
// (#3554), while only the edited tree knows what its declaration file names.
// An error raised by a plugin's own query closes the gate of its file.
func (p *Program) sourceGate(ctx context.Context, files []*ast.SourceFile) (*shimcompiler.EmitResult, error) {
  var found []*ast.Diagnostic
  var err error
  if files == nil {
    found, err = p.wholeReport(ctx)
  } else {
    found, err = p.selectedReport(files)
  }
  if err != nil {
    return nil, err
  }
  if len(found) == 0 {
    for _, diagnostic := range p.queried {
      if file := diagnostic.File(); files == nil || file == nil ||
        slices.ContainsFunc(files, func(target *ast.SourceFile) bool { return target.PathKey() == file.PathKey() }) {
        found = append(found, diagnostic)
      }
    }
  }
  if len(found) == 0 && p.TSProgram.Options().GetEmitDeclarations() {
    defer p.checkImports()()
    if files == nil {
      found = p.TSProgram.GetDeclarationDiagnostics(ctx, nil)
    }
    for _, file := range files {
      found = append(found, p.TSProgram.GetDeclarationDiagnostics(ctx, file)...)
    }
  }
  if len(found) == 0 {
    return nil, nil
  }
  return &shimcompiler.EmitResult{Diagnostics: shimcompiler.SortAndDeduplicateDiagnostics(found), EmitSkipped: true}, nil
}

// closedGate is the gate of a Program whose trees no plugin changed, through
// the compiler's own stages.
func (p *Program) closedGate(ctx context.Context, program *shimcompiler.Program, files []*ast.SourceFile) *shimcompiler.EmitResult {
  found := shimcompiler.GetDiagnosticsOfAnyProgram(ctx, program, files, true, program.GetBindDiagnostics, reportedSemantics(program))
  if len(found) == 0 {
    return nil
  }
  return &shimcompiler.EmitResult{Diagnostics: found, EmitSkipped: true}
}

// reportedSemantics is program's semantic stage without the findings this
// driver withholds. The compiler asks for declaration diagnostics only when the
// stages before found nothing, so a withheld finding has to be gone by then or
// it hides them all (samchon/ttsc#2756).
func reportedSemantics(program *shimcompiler.Program) func(context.Context, *ast.SourceFile) []*ast.Diagnostic {
  return func(ctx context.Context, file *ast.SourceFile) []*ast.Diagnostic {
    return filterDiagnostics(program.GetSemanticDiagnostics(ctx, file))
  }
}

// onlyWithheld reports findings that are all withheld from reports.
func onlyWithheld(diagnostics []*ast.Diagnostic) bool {
  return len(diagnostics) != 0 && len(filterDiagnostics(diagnostics)) == 0
}

// applyScriptTransformers runs the compiler's script transformers for source
// over tree, resolving through host's guarded emit resolver, and returns the
// transformed tree.
func applyScriptTransformers(emitContext *shimprinter.EmitContext, host *pluginEmitHost, source *ast.SourceFile, tree *ast.SourceFile) *ast.SourceFile {
  for _, transformer := range shimcompiler.GetScriptTransformers(host.NewEmitResolver(emitContext), host, source) {
    tree = transformer.TransformSourceFile(tree)
  }
  return tree
}

// scriptWriteFileData is the WriteFileData the 7.1 emitter passes with a
// JavaScript output: its source-map URL position and its source file.
func scriptWriteFileData(source *ast.SourceFile, sourceMapURLPos int) *shimcompiler.WriteFileData {
  return &shimcompiler.WriteFileData{SourceMapUrlPos: sourceMapURLPos, SourceFile: source}
}

// sourceMapWriteFileData is the WriteFileData the 7.1 emitter passes with a
// source map: only its source file.
func sourceMapWriteFileData(source *ast.SourceFile) *shimcompiler.WriteFileData {
  return &shimcompiler.WriteFileData{SourceFile: source}
}

// declarationShapeEmitOptions returns the forced declaration emit of one file
// that the declaration-shape digest reads.
func declarationShapeEmitOptions(file *ast.SourceFile, writeFile shimcompiler.WriteFile) shimcompiler.EmitOptions {
  return shimcompiler.EmitOptions{TargetSourceFiles: []*ast.SourceFile{file}, EmitOnly: shimcompiler.EmitOnlyBuilderSignature, WriteFile: writeFile}
}

// writeDeclarationShapeDiagnosticFile writes how upstream incremental names a
// diagnostic's file relative to the file whose signature it belongs to.
func writeDeclarationShapeDiagnosticFile(builder *strings.Builder, source *ast.SourceFile, diagnosticFile *ast.SourceFile) {
  if relative, ok := shimtspath.CaseInsensitive.RelativePathFromFile(source.FileName(), diagnosticFile.FileName()); ok {
    builder.WriteString(string(relative.AsModuleSpecifier()))
  } else {
    builder.WriteString(string(diagnosticFile.FileName()))
  }
}
