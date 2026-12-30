export { indexTypeScriptDeclarations } from "./symbols/typescript-declaration-index.ts";
export { requireBinding } from "./syntax/require-binding.ts";
export {
  staticMemberAccess, unwrapExpression, walkTypeScriptNodes, outerExpression, staticPropertyName,
} from "./syntax/typescript-ast.ts";
export { resolveAlias, resolvesToDeclaration, findLiteralMemberBinding } from "./syntax/typescript-bindings.ts";
export { assignmentPropertyBinding, readAssignmentProperties } from "./syntax/typescript-destructuring.ts";
export { indexedBinding, indexedObject } from "./syntax/typescript-indexed-access.ts";
