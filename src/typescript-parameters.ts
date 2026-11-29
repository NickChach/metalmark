import { SyntaxKind, type Node, type SignatureDeclaration } from "typescript/ast";
import { isIdentifier, isIndexSignatureDeclaration, isSignatureDeclaration } from "typescript/ast/is";
import { TypeFormatFlags, type Checker } from "typescript/sync";
import { walkTypeScriptNodes } from "./typescript-ast.ts";
import type { TopLevelSymbol, TypeScriptDeclarationIndex } from "./typescript-declarations.ts";

interface ParameterType {
  name: string;
  type: string | null;
  optional: boolean;
  rest: boolean;
  hasDefault: boolean;
}

export interface ParameterSignature {
  kind: string;
  name?: string;
  file: string;
  line: number;
  column: number;
  ownerIds?: string[];
  parameters: ParameterType[];
}

function indexedOwners(node: Node, declarations: ReadonlyMap<Node, readonly TopLevelSymbol[]>) {
  for (let current: Node | undefined = node; current; current = current.parent) {
    const symbols = declarations.get(current);
    if (symbols) return symbols.map(({ id }) => id);
  }
}

export function collectParameterSignatures(checker: Checker, index: TypeScriptDeclarationIndex): ParameterSignature[] {
  const signatures: ParameterSignature[] = [];

  for (const { source, file, declarations } of index.sourceFiles()) {
    const callables: SignatureDeclaration[] = [];
    walkTypeScriptNodes([source], node => {
      if (isSignatureDeclaration(node) && !isIndexSignatureDeclaration(node)) callables.push(node);
    });
    if (!callables.length) continue;

    const parameterNames = callables.flatMap(node => node.parameters.map(parameter => parameter.name));
    const types = parameterNames.length ? checker.getTypeAtLocation(parameterNames) : [];
    let typeIndex = 0;

    for (const node of callables) {
      const name = "name" in node ? node.name : undefined;
      const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
      const ownerIds = indexedOwners(node, declarations);
      const parameters = node.parameters.map(parameter => {
        const type = types[typeIndex++];
        return {
          name: parameter.name.getText(source) || (isIdentifier(parameter.name) ? parameter.name.text : ""),
          type: type.isErrorType() ? null : checker.typeToString(type, node, TypeFormatFlags.NoTruncation),
          optional: !!parameter.questionToken,
          rest: !!parameter.dotDotDotToken,
          hasDefault: !!parameter.initializer,
        };
      });
      signatures.push({
        kind: SyntaxKind[node.kind],
        ...(name && { name: name.getText(source) }),
        file,
        line: line + 1,
        column: character + 1,
        ...(ownerIds && { ownerIds }),
        parameters,
      });
    }
  }
  return signatures;
}
