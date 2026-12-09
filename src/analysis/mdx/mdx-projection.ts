import { createMdxProjectionWriter } from "./mdx-projection-writer.ts";
import { declaresDefaultExport, parseMdx, type MdxNode } from "./mdx-syntax.ts";

/** Keep executable MDX syntax and record the original positions of copied text. */
export function projectMdx(source: string) {
  const root = parseMdx(source);
  const { emit, emitValue, finish } = createMdxProjectionWriter(source);

  function emitExpression(node: MdxNode, start: number, end: number) {
    emit("{");
    if (typeof node.value === "string") emitValue(node.value, start + 1, end - 1);
    // Keep trailing line comments inside the expression.
    emit("\n}");
  }

  function emitBody(node: MdxNode): void {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start !== undefined && end !== undefined) {
      switch (node.type) {
        case "mdxFlowExpression":
        case "mdxTextExpression":
          emitExpression(node, start, end);
          return;
        case "mdxJsxFlowElement":
        case "mdxJsxTextElement":
          emit("<");
          if (node.name) emit(node.name, start + 1);
          for (const attr of node.attributes ?? []) {
            const attrStart = attr.position?.start.offset;
            const attrEnd = attr.position?.end.offset;
            if (attrStart === undefined || attrEnd === undefined) continue;
            emit(" ");
            if (attr.type === "mdxJsxExpressionAttribute") {
              emitExpression(attr, attrStart, attrEnd);
              continue;
            }
            if (attr.name) emit(attr.name, attrStart);
            if (typeof attr.value === "string") emit(`={${JSON.stringify(attr.value)}}`);
            else if (attr.value) {
              emit("=");
              emitExpression(attr.value, source.indexOf("{", attrStart + (attr.name?.length ?? 0)), attrEnd);
            }
          }
          if (source.slice(end - 2, end) === "/>") {
            emit(" />");
          } else {
            emit(">");
            for (const child of node.children ?? []) emitBody(child);
            emit(`</${node.name ?? ""}>`);
          }
          return;
      }
    }
    for (const child of node.children ?? []) emitBody(child);
  }

  const statements = root.children?.filter(node => node.type === "mdxjsEsm") ?? [];
  for (const node of statements) {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start !== undefined && end !== undefined && typeof node.value === "string") {
      emitValue(node.value, start, end);
      emit("\n;\n");
    }
  }

  let bodyName = "__metalmarkMdxContent";
  while (source.includes(bodyName)) bodyName += "_";
  if (!statements.some(declaresDefaultExport)) emit("export default ");
  emit(`function ${bodyName}() { return <>`);
  for (const node of root.children ?? []) {
    if (node.type !== "mdxjsEsm") emitBody(node);
  }
  emit("</>; }\n");

  const { text, originalLocation } = finish();
  return { text, bodyName, originalLocation };
}
