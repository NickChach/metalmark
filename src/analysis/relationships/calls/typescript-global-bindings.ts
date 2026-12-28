import { NodeFlags } from "typescript/ast";
import { isClassDeclaration, isConditionalTypeNode, isIdentifier, isInterfaceDeclaration, isVariableDeclaration } from "typescript/ast/is";
import { SymbolFlags, type Symbol } from "typescript/sync";
import type { TypeScriptProjectContext } from "../../../project/typescript-project.ts";
import type { TypeScriptDeclarationIndex } from "../../symbols/typescript-declaration-index.ts";
import type { callBinding, Invocation } from "./typescript-call-targets.ts";
import { callValues } from "./typescript-call-values.ts";
import { builtinDeclaration } from "./typescript-call-signature.ts";

type Provider = "default" | "node" | "ambient" | "competing" | "written";

/** A global value can have several instance interfaces. Only value declarations supply the constructor. */
export function globalBindings({ project: { checker, program } }: TypeScriptProjectContext, index: TypeScriptDeclarationIndex) {
  const values = callValues(checker, index);
  const namespace = checker.resolveName("globalThis", SymbolFlags.Value);
  const bindings = new Map<string, Symbol | undefined>();
  function global(name: string) {
    if (!bindings.has(name)) bindings.set(name, checker.resolveName(name, SymbolFlags.Value));
    return bindings.get(name);
  }

  function provider(target: Symbol, call: Invocation): Provider {
    if (values.globalChanged(target)) return "written";
    const declarations = target.declarations.filter(d => !isInterfaceDeclaration.Handle(d));
    const signature = checker.getResolvedSignature(call);
    const selected = signature.declaration;
    const standard = declarations.filter(d => program.getSourceFileMetadata(d.path)?.isDefaultLibrary);
    const node = declarations.filter(d => {
      const metadata = program.getSourceFileMetadata(d.path);
      return metadata?.isFromExternalLibrary && metadata.packageJsonDirectory?.endsWith("/@types/node")
        && isVariableDeclaration.Handle(d);
    });
    if (standard.length === 1 && standard.length + node.length === declarations.length) {
      if (!node.length) return "default";
      // Node's web globals can explicitly defer to an existing platform declaration.
      if (node.length === 1 && selected && program.getSourceFileMetadata(selected.path)?.isDefaultLibrary) {
        const variable = node[0].resolve();
        if (variable && isVariableDeclaration(variable) && variable.type
          && checker.getTypeFromTypeNode(variable.type).id === checker.getTypeOfSymbol(target).id
          && isConditionalTypeNode(variable.type)) return "default";
      }
    }
    if (declarations.length > 1) return "competing";
    if (node.length && selected && !checker.isUnknownSignature(signature)) {
      const source = program.getSourceFileMetadata(selected.path);
      const declaration = node[0].resolve();
      if (source?.packageJsonDirectory === program.getSourceFileMetadata(node[0].path)?.packageJsonDirectory
        && (builtinDeclaration(selected.resolve()) || (declaration && isVariableDeclaration(declaration)
          && declaration.type && isConditionalTypeNode(declaration.type) && selected.path === node[0].path))) return "node";
    }
    return "ambient";
  }

  return ({ target, value, access }: ReturnType<typeof callBinding>, call: Invocation) => {
    if (!target?.valueDeclaration) return;
    if (!isVariableDeclaration.Handle(target.valueDeclaration)) {
      if (!isClassDeclaration.Handle(target.valueDeclaration)) return;
      const node = target.valueDeclaration.resolve();
      if (!node || !(node.flags & NodeFlags.Ambient)) return;
    }
    if (access) {
      if (!namespace || values.valueSymbol(values.copySource(access.receiver))?.id !== namespace.id) return;
    } else if (!isIdentifier(value) || values.raw(value)?.id !== target.id) return;
    if (global(target.name)?.id !== target.id) return;
    return { name: target.name, provider: provider(target, call) };
  };
}
