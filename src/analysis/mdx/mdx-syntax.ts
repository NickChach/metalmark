import { createRequire } from "node:module";

export interface MdxNode {
  type: string;
  position?: { start: { offset?: number }; end: { offset?: number } };
  children?: readonly MdxNode[];
  name?: string | null;
  attributes?: readonly MdxNode[];
  value?: string | MdxNode | null;
  data?: unknown;
}

interface MdxParser {
  parse(source: string): MdxNode;
}

const require = createRequire(import.meta.url);
let parser: MdxParser | undefined;

export function parseMdx(source: string) {
  if (!parser) {
    // Load the parser only when a project contains MDX. The package's public
    // rendering types require a JSX runtime, which the parser itself doesn't use.
    const mdx: { createProcessor(options: { format: "mdx" }): MdxParser } = require("@mdx-js/mdx");
    parser = mdx.createProcessor({ format: "mdx" });
  }
  return parser.parse(source);
}

export function declaresDefaultExport(node: MdxNode) {
  const data = node.data as { estree?: { body?: readonly {
    type: string;
    specifiers?: readonly { exported?: { name?: string; value?: string } }[];
    exported?: { name?: string; value?: string };
  }[] } } | undefined;
  return data?.estree?.body?.some(statement =>
    statement.type === "ExportDefaultDeclaration"
    || statement.exported?.name === "default"
    || statement.specifiers?.some(({ exported }) => exported?.name === "default" || exported?.value === "default")
  );
}
