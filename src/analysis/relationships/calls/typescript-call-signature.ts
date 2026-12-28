import { isBuiltin } from "node:module";
import { basename } from "node:path";
import { SpanMapFidelity, SyntaxKind, type Node } from "typescript/ast";
import {
  isElementAccessExpression, isFunctionDeclaration, isMethodDeclaration, isMethodSignatureDeclaration,
  isModuleDeclaration, isNewExpression, isStringLiteralLikeNode, isVariableDeclaration,
} from "typescript/ast/is";
import { isIntersectionType, isUnionType, SignatureKind, TypeFlags, type NodeHandle, type Type } from "typescript/sync";
import { relativeSourcePath } from "../../../graph/source-identity.ts";
import type { TypeScriptProjectContext } from "../../../project/typescript-project.ts";
import { declarationFeature } from "../../source-mapping/declaration-scope.ts";
import { nodeSpan, originalSpan } from "../../source-mapping/source-locations.ts";
import type { SourceDeclarations } from "../../symbols/typescript-declaration-index.ts";
import { sourceLocation, staticPropertyName } from "../../syntax/typescript-ast.ts";
import { installedPackageName } from "../imports/typescript-imports.ts";
import { invocationTarget, type callBinding, type Invocation } from "./typescript-call-targets.ts";
import type { callValues } from "./typescript-call-values.ts";

export interface CallSignatureEvidence {
  origin: "standard-library" | "node-builtin" | "external-dependency" | "project-local";
  kind: string;
  name?: string;
  file: string;
  line: number;
  column: number;
  package?: string;
  module?: string;
}

export function builtinDeclaration(node: Node | undefined) {
  for (let current = node; current; current = current.parent) {
    if (isModuleDeclaration(current) && isStringLiteralLikeNode(current.name) && isBuiltin(current.name.text)) {
      return current.name;
    }
  }
}

/** Report the declaration selected for type checking independently of the runtime callee. */
export function callSignatures({ project: { checker, program } }: TypeScriptProjectContext,
  sources: ReadonlyMap<NodeHandle["path"], SourceDeclarations>, values: ReturnType<typeof callValues>) {
  const known = new Map<Node, CallSignatureEvidence>();

  function describe(handle: NodeHandle, node: Node): CallSignatureEvidence | undefined {
    const source = node.getSourceFile();
    const name = isMethodDeclaration(node) || isMethodSignatureDeclaration(node) || isFunctionDeclaration(node)
      ? staticPropertyName(node.name)?.key : undefined;
    const location = { kind: SyntaxKind[node.kind], ...(name && { name }), ...sourceLocation(source, node) };
    const metadata = program.getSourceFileMetadata(handle.path);
    if (metadata?.isDefaultLibrary) {
      return { origin: "standard-library", file: basename(source.fileName), ...location };
    }
    if (metadata?.isFromExternalLibrary) {
      const module = builtinDeclaration(node)?.text;
      const directory = metadata.packageJsonDirectory;
      const file = directory ? relativeSourcePath(directory, source.fileName) : basename(source.fileName);
      return {
        origin: module ? "node-builtin" : "external-dependency", ...(module && { module }),
        package: installedPackageName(source.fileName), file, ...location,
      };
    }
    const entry = sources.get(handle.path);
    if (!entry) return;
    const { mapping } = entry;
    if (!mapping) return { origin: "project-local", file: entry.file, ...location };
    const original = originalSpan(mapping, nodeSpan(source, node), declarationFeature(mapping));
    if (original?.fidelity === SpanMapFidelity.Exact) {
      return { origin: "project-local", file: mapping.file, ...location, ...mapping.originalLocation(original.range.pos) };
    }
  }

  function evidence(handle: NodeHandle | undefined) {
    const node = handle?.resolve();
    if (!node || !handle) return;
    const result = known.get(node) ?? describe(handle, node);
    if (result) known.set(node, result);
    return result;
  }

  function alternatives(call: Invocation, { value, access, ambiguous }: ReturnType<typeof callBinding>) {
    if (access) {
      if (ambiguous) {
        const branches = values.alternatives(values.origin(access.receiver));
        if (!branches?.length) return;
        const options: Type[] = [];
        for (const branch of branches) {
          const member = values.property(checker.getTypeAtLocation(values.origin(branch)), access.key);
          if (!member) return [];
          options.push(checker.getTypeOfSymbol(member));
        }
        return options;
      }
      const type = values.receiverType(access.receiver);
      if (isUnionType(type) || isIntersectionType(type)) {
        const members: Type[] = [];
        for (const part of type.getTypes()) {
          const member = values.property(part, access.key);
          if (!member) {
            if (isUnionType(type)) return [];
            continue;
          }
          members.push(checker.getTypeOfSymbol(member));
        }
        return members;
      }
    } else {
      // Separate returns and supplied arguments may have been collapsed to
      // one structural callable type before overload selection.
      const branches = values.alternatives(value);
      if (branches && branches.length > 1) return checker.getTypeAtLocation(branches);
      if (isElementAccessExpression(value)) return [];
    }
    const type = values.receiverType(invocationTarget(call));
    if (isUnionType(type)) return type.getTypes();
  }

  return (call: Invocation, binding: ReturnType<typeof callBinding>, competing?: readonly NodeHandle[]) => {
    if (competing && isNewExpression(call)) {
      // Global symbols can merge interfaces and values. Report only construct contracts.
      const contracts = new Set<CallSignatureEvidence>();
      for (const handle of competing) {
        const node = handle.resolve();
        if (!node || !isVariableDeclaration(node) || !node.type) continue;
        for (const signature of checker.getSignaturesOfType(checker.getTypeFromTypeNode(node.type), SignatureKind.Construct)) {
          const contract = evidence(signature.declaration);
          if (!contract) return;
          contracts.add(contract);
        }
      }
      if (contracts.size > 1) return { signatureCandidates: [...contracts] };
      return;
    }
    if (competing) {
      const signatures = competing.map(evidence);
      if (signatures.every(s => s !== undefined)) return { signatureCandidates: signatures };
      return;
    }
    // A union signature can borrow just the first alternative's declaration. Keep the
    // competing contracts separate when the receiver or callable has several types.
    const options = alternatives(call, binding);
    if (options) {
      if (!options.length) return;
      const candidates = new Set<CallSignatureEvidence>();
      let different = false;
      const kind = isNewExpression(call) ? SignatureKind.Construct : SignatureKind.Call;
      // The initializer can contain non-callable sentinels narrowed away at
      // the invocation. Only callable branches compete for a signature.
      for (const type of options.flatMap(t => isUnionType(t) ? t.getTypes() : [t])) {
        if (type.flags & TypeFlags.Primitive) continue;
        const signatures = checker.getSignaturesOfType(type, kind);
        if (!signatures.length) return;
        if (candidates.size && candidates.size !== signatures.length) different = true;
        const first = !candidates.size;
        for (const candidate of signatures) {
          const declaration = evidence(candidate.declaration);
          if (!declaration) return;
          if (!first && !candidates.has(declaration)) different = true;
          candidates.add(declaration);
        }
      }
      if (!candidates.size) return;
      if (different && candidates.size > 1) return { signatureCandidates: [...candidates] };
    }
    const signature = checker.getResolvedSignature(call);
    if (checker.isUnknownSignature(signature)) return;
    const selected = evidence(signature.declaration);
    if (selected) return { signature: selected };
  };
}
