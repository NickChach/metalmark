import { type CallExpression, type FunctionDeclaration, type Expression, type Node } from "typescript/ast";
import {
  isArrowFunction, isBinaryExpression, isCallExpression, isConditionalExpression, isFunctionDeclaration,
  isFunctionExpression, isIdentifier, isParameterDeclaration, isVariableDeclaration,
} from "typescript/ast/is";
import type { Checker } from "typescript/sync";
import type { CompilerSite } from "../../source-mapping/source-locations.ts";
import type { TopLevelSymbol, TypeScriptDeclarationIndex } from "../../symbols/typescript-declaration-index.ts";
import { outerExpression, unwrapExpression } from "../../syntax/typescript-ast.ts";
import { branchValues, functionBody, unchangedBinding } from "./typescript-call-references.ts";
import { callValues } from "./typescript-call-values.ts";

// Limit the active chain independently of the total work across branches.
const maxDepth = 64;
const maxExpressions = 2048;

type Candidate = Pick<TopLevelSymbol, "id" | "file" | "line" | "column">;
type Basis = "return-values" | "parameter-suppliers" | "conditional" | "value-binding";
export interface CallImplementation extends CompilerSite {
  from?: string;
  endLine: number;
  endColumn: number;
  basis: Basis;
  resolution: "resolved" | "alternatives" | "partial" | "unknown";
  candidates: Candidate[];
  exhaustive: boolean;
  limitations?: string[];
}

export function implementationSet(entries: Iterable<Candidate>, problems: Iterable<string>) {
  const candidates = [...new Map(Array.from(entries, c => [c.id, c])).values()].sort((a, b) =>
    a.file.localeCompare(b.file) || a.line - b.line || a.column - b.column || a.id.localeCompare(b.id));
  const limitations = [...new Set(problems)].sort();
  const exhaustive = candidates.length > 0 && !limitations.length;
  const resolution: CallImplementation["resolution"] = !candidates.length ? "unknown" : !exhaustive ? "partial"
    : candidates.length === 1 ? "resolved" : "alternatives";
  return { candidates, exhaustive, resolution, ...(limitations.length && { limitations }) };
}

interface Frame {
  fn: Node;
  site: CallExpression;
  outer?: Frame;
}

// Trace values, never signature declarations. Frames keep separate calls of the same forwarding helper independent.
export function callCandidates(checker: Checker, index: TypeScriptDeclarationIndex) {
  const values = callValues(checker, index);
  const stable = new Map<Node, boolean>();
  const observed = new Map<string, CallExpression[]>();
  function observe(target: TopLevelSymbol, call: CallExpression) {
    const sites = observed.get(target.id) ?? [];
    sites.push(call);
    observed.set(target.id, sites);
  }
  const cache = new Map<Node, ReturnType<typeof analyse> | null>();

  function analyse(root: Expression) {
    const found = new Map<string, Candidate>();
    const problems = new Set<string>();
    const active: { value: Expression; frame?: Frame }[] = [];
    const visited = new Map<Frame | undefined, Set<Node>>();
    let basis: Basis | undefined;
    let budget = maxExpressions;

    function add(symbol?: TopLevelSymbol) {
      if (!symbol || index.generatedIds.has(symbol.id)) {
        problems.add("unmapped-implementation");
        return;
      }
      const { id, file, line, column } = symbol;
      found.set(id, { id, file, line, column });
    }

    function trace(input: Expression, frame?: Frame): void {
      const value = unwrapExpression(input);
      if (--budget < 0 || active.length >= maxDepth) {
        problems.add("analysis-limit");
        return;
      }
      if (active.some(entry => entry.value === value && entry.frame === frame)) {
        problems.add("cyclic-flow");
        return;
      }
      const seen = visited.get(frame) ?? new Set<Node>();
      if (seen.has(value)) return;
      seen.add(value);
      visited.set(frame, seen);
      active.push({ value, frame });
      try {
        visit(value, frame);
      } finally {
        active.pop();
      }
    }

    function visit(value: Expression, frame?: Frame) {
      if (isArrowFunction(value) || isFunctionExpression(value)) {
        const owner = outerExpression(value).parent;
        return add(index.resolveNode(owner && isVariableDeclaration(owner) ? owner : value));
      }
      const branches = branchValues(value);
      if (branches) {
        basis ??= "conditional";
        for (const branch of branches) trace(branch, frame);
        return;
      }
      if (isCallExpression(value)) {
        basis ??= "return-values";
        // Recursive calls create fresh frames, but repeat a site in the caller chain.
        for (let caller = frame; caller; caller = caller.outer) {
          if (caller.site === value) {
            problems.add("cyclic-flow");
            return;
          }
        }
        const fn = values.implementation(value.expression);
        if (!fn) {
          problems.add("unknown-supplier");
          return;
        }
        if (isFunctionDeclaration(fn)) checkFunction(fn);
        const returns = values.returnsOf(fn);
        if (!returns.length) problems.add("unsupported-flow");
        const inner = { fn, site: value, outer: frame };
        for (const expression of returns) {
          trace(expression, inner);
          if (budget < 0) break;
        }
        return;
      }
      const symbol = isIdentifier(value) ? values.valueSymbol(value) : undefined;
      const node = symbol?.valueDeclaration?.resolve();
      if (symbol && node && isFunctionDeclaration(node) && index.resolveNode(node)) {
        const fn = functionBody(symbol);
        if (!fn) {
          problems.add("unknown-supplier");
          return;
        }
        checkFunction(fn);
        return add(index.resolveNode(fn));
      }
      if (node && isVariableDeclaration(node) && isIdentifier(node.name) && node.initializer) {
        const source = values.initializer(node);
        if (!source || symbol?.declarations.length !== 1) {
          basis ??= "value-binding";
          problems.add("mutable-binding");
        }
        return trace(source ?? node.initializer, frame);
      }
      if (node && isParameterDeclaration(node) && isIdentifier(node.name)) {
        basis ??= "parameter-suppliers";
        let context = frame;
        while (context && context.fn !== node.parent) context = context.outer;
        const { inputs, limitations } = values.sources(node, context?.site);
        // A named default export can have distinct local and exported symbols.
        // Supplement reference discovery with confirmed calls without closing the API.
        if (!context && limitations.has("exported-function")) {
          const fn = node.parent;
          const declaration = isFunctionDeclaration(fn) ? fn : outerExpression(fn).parent;
          const owner = declaration && index.resolveNode(declaration);
          const seenInputs = new Set(inputs);
          if (owner) for (const site of observed.get(owner.id) ?? []) {
            const extra = values.sources(node, site);
            for (const input of extra.inputs) if (!seenInputs.has(input)) {
              seenInputs.add(input);
              inputs.push(input);
            }
            for (const issue of extra.limitations) limitations.add(issue);
          }
          if (inputs.length) limitations.delete("unknown-caller");
        }
        for (const issue of limitations) problems.add(issue);
        for (const input of inputs) {
          // Defaults run in the callee and can reference earlier parameters.
          trace(input, input === node.initializer ? context : context?.outer);
          if (budget < 0) break;
        }
        return;
      }
      problems.add("unknown-supplier");
    }

    function checkFunction(fn: FunctionDeclaration) {
      if (!stable.has(fn)) stable.set(fn, !!fn.name && unchangedBinding(fn.name, checker));
      if (!stable.get(fn)) problems.add("mutable-binding");
    }

    trace(root);
    if (!basis && !found.size && problems.size === 1 && problems.has("unknown-supplier")) return;
    return { basis: basis ?? "value-binding" as const, ...implementationSet(found.values(), problems) };
  }

  function resolve(call: CallExpression, confirmed?: TopLevelSymbol) {
    const value = unwrapExpression(call.expression);
    if (confirmed && confirmed.kind !== "variable") return;
    if (!isIdentifier(value) && !isConditionalExpression(value) && !isCallExpression(value) && !isBinaryExpression(value)) return;
    const declaration = isIdentifier(value) && values.valueSymbol(value)?.valueDeclaration?.resolve();
    if (declaration && !isVariableDeclaration(declaration) && !isParameterDeclaration(declaration)) return;
    if (declaration && isVariableDeclaration(declaration) && !declaration.initializer) return;
    const key = declaration || value;
    if (!cache.has(key)) cache.set(key, analyse(value) ?? null);
    const result = cache.get(key);
    if (!result || (result.resolution === "resolved" && result.candidates[0].id === confirmed?.id)) return;
    return result;
  }
  return { observe, resolve };
}
