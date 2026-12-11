import { NodeFlags, type Node } from "typescript/ast";
import { isIdentifier } from "typescript/ast/is";
import type { Checker } from "typescript/sync";

export function requireBinding(checker: Checker, node: Node) {
  if (!isIdentifier(node) || node.text !== "require") return;
  const declarations = checker.getSymbolAtLocation(node)?.declarations;
  if (!declarations?.length) return "unresolved";
  if (declarations.every(handle => /(?:^|[/\\])@types[/\\]node[/\\]/u.test(handle.path))) return "node";
  const local = declarations.every(handle => {
    const declaration = handle.resolve();
    return declaration && !declaration.getSourceFile().isDeclarationFile && !(declaration.flags & NodeFlags.Ambient);
  });
  return local ? "local" : "ambient";
}
