import ts from 'typescript';

export function process(sourceText, sourcePath) {
  const result = ts.transpileModule(sourceText, {
    fileName: sourcePath,
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ESNext,
      sourceMap: true,
      inlineSources: true,
      verbatimModuleSyntax: true,
    },
  });
  return {
    code: result.outputText,
    map: result.sourceMapText,
  };
}
