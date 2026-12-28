import { SyntaxKind, type Node, type SignatureDeclaration } from "typescript/ast";
import {
  isArrowFunction, isFunctionExpression, isIdentifier, isIndexSignatureDeclaration, isSignatureDeclaration, isVariableDeclaration,
} from "typescript/ast/is";
import type { Checker } from "typescript/sync";
import { compilerLocation } from "../source-mapping/source-locations.ts";
import { directInvocation, walkTypeScriptNodes } from "../syntax/typescript-ast.ts";
import { bindingSiteOwners } from "../syntax/typescript-binding-patterns.ts";
import { reportedType } from "./typescript-inferred-types.ts";
import type { TopLevelSymbol, TypeScriptDeclarationIndex } from "./typescript-declaration-index.ts";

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

function indexedOwnerIds(node: Node, declarations: ReadonlyMap<Node, readonly TopLevelSymbol[]>) {
  // An immediate invocation is a call target, but its parameters still describe
  // the containing expression, including a particular destructuring key.
  const immediate = (isArrowFunction(node) || isFunctionExpression(node)) && directInvocation(node);
  for (let current: Node | undefined = node; current; current = current.parent) {
    if (current === node && immediate) continue;
    const symbols = declarations.get(current);
    if (!symbols) continue;

    const owners = symbols.length > 1 && isVariableDeclaration(current)
      ? bindingSiteOwners(node, current, symbols)
      : symbols;
    return owners.length ? owners.map(({ id }) => id) : undefined;
  }
  if (immediate) return declarations.get(node)?.map(({ id }) => id);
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
      const ownerIds = indexedOwnerIds(node, declarations);
      const parameters = node.parameters.map(parameter => {
        const type = types[typeIndex++];
        return {
          name: parameter.name.getText(source) || (isIdentifier(parameter.name) ? parameter.name.text : ""),
          type: type.isErrorType() ? null : reportedType(checker, index, type, node) ?? null,
          optional: !!parameter.questionToken,
          rest: !!parameter.dotDotDotToken,
          hasDefault: !!parameter.initializer,
        };
      });
      signatures.push({
        kind: SyntaxKind[node.kind],
        ...(name && { name: name.getText(source) }),
        file,
        ...compilerLocation(source, node, { end: "body" in node && node.body ? node.body.pos : node.end }),
        ...(ownerIds && { ownerIds }),
        parameters,
      });
    }
  }
  return signatures;
}
