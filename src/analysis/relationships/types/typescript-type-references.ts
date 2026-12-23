import {
  SyntaxKind, type EntityName, type Expression, type Identifier, type IndexedAccessTypeNode, type Node, type StringLiteralLikeNode,
} from "typescript/ast";
import {
  isClassDeclaration, isHeritageClause, isIdentifier, isImportTypeNode, isIndexedAccessTypeNode, isQualifiedName,
  isStringLiteralLikeNode, isTypeQueryNode, isTypeReferenceNode,
} from "typescript/ast/is";
import { hasOriginalSyntax } from "../../source-mapping/source-locations.ts";
import { staticMemberAccess, unwrapExpression, walkTypeScriptNodes } from "../../syntax/typescript-ast.ts";
import type { SourceDeclarations } from "../../symbols/typescript-declaration-index.ts";

export type TypeQueryTargetMode = "value" | "prefix";

type TypeRelationshipKind = "EXTENDS" | "IMPLEMENTS" | "TYPE_DEPENDS_ON";

interface TypeReference {
  name: Identifier | StringLiteralLikeNode;
  fromIds: readonly string[];
  kind: TypeRelationshipKind;
  classBase?: boolean;
  member?: NonNullable<ReturnType<typeof staticMemberAccess>>;
  typeQuery?: TypeQueryTargetMode;
}

function lastIdentifier(name: EntityName | undefined): Identifier | undefined {
  if (name && isQualifiedName(name)) return isIdentifier(name.right) ? name.right : undefined;
  return name;
}

function heritageTarget(expression: Expression): Pick<TypeReference, "name" | "member"> | undefined {
  expression = unwrapExpression(expression);
  if (isIdentifier(expression)) return { name: expression };
  const member = staticMemberAccess(expression);
  if (!member) return;
  const { name } = member;
  if (isIdentifier(name) || isStringLiteralLikeNode(name)) return { name, member };
}

export function collectExplicitTypeReferences({ source, declarations, mapping }: SourceDeclarations, fileId: string) {
  const references: TypeReference[] = [];
  const indexedAccesses: { node: IndexedAccessTypeNode; fromIds: readonly string[] }[] = [];
  function collectReferences(root: Node, fromIds: readonly string[], fileScope = false): void {
    walkTypeScriptNodes([root], child => {
      if (fileScope && declarations.has(child)) return [];
      if (child !== root) {
        const member = declarations.get(child)?.[0];
        if (member?.kind === "method" || member?.kind === "property") {
          collectReferences(child, [...fromIds, member.id]);
          return [];
        }
      }
      if (isHeritageClause(child) && child.parent === root) {
        const kind = child.token === SyntaxKind.ExtendsKeyword ? "EXTENDS" : "IMPLEMENTS";
        const classBase = isClassDeclaration(root) && kind === "EXTENDS";
        const children: Node[] = [];
        for (const base of child.types) {
          base.forEachChild(node => { children.push(node); });
          // A copied identifier alone does not establish an authored heritage clause.
          if (mapping && !hasOriginalSyntax(mapping, child, base.end)) continue;
          if (isTypeReferenceNode(base)) {
            const name = lastIdentifier(base.typeName);
            if (name) references.push({ name, fromIds, kind, classBase });
          } else {
            const target = heritageTarget(base.expression);
            if (target) references.push({ ...target, fromIds, kind, classBase });
          }
        }
        return children;
      }
      if (isIndexedAccessTypeNode(child)) indexedAccesses.push({ node: child, fromIds });
      if (isTypeQueryNode(child) || (isImportTypeNode(child) && child.isTypeOf)) {
        let qualifier = isTypeQueryNode(child) ? child.exprName : child.qualifier;
        let typeQuery: TypeQueryTargetMode = "value";
        while (qualifier) {
          const name = lastIdentifier(qualifier);
          if (name) references.push({ name, fromIds, kind: "TYPE_DEPENDS_ON", typeQuery });
          if (!isQualifiedName(qualifier)) break;
          qualifier = qualifier.left;
          typeQuery = "prefix";
        }
      } else {
        const name = isTypeReferenceNode(child) ? lastIdentifier(child.typeName)
          : isImportTypeNode(child) ? lastIdentifier(child.qualifier) : undefined;
        if (name) references.push({ name, fromIds, kind: "TYPE_DEPENDS_ON" });
      }
    });
  }

  for (const [node, symbols] of declarations) {
    const symbolKind = symbols[0].kind;
    if (symbolKind === "enum-member" || symbolKind === "method" || symbolKind === "property") continue;
    collectReferences(node, symbols.map(({ id }) => id));
  }
  collectReferences(source, [fileId], true);
  return { references, indexedAccesses };
}
