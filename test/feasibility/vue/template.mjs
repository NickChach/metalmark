// Run from the temporary project so the parser comes from the same package as the compiler's mapper.
import { readFileSync } from "node:fs";
import { parse, parseTemplate, resolveOptions, forEachElementNode, forEachInterpolationNode } from "@vue/content-mapper";

const [malformed, ...files] = process.argv.slice(2);
const templates = {};
for (const file of files) {
  const { template, errors } = parse(readFileSync(file, "utf8"));
  if (errors.length || !template) throw new Error(`Could not parse ${file}`);
  const root = parseTemplate(template.content, resolveOptions({}));
  const location = ({ loc }) => ({ text: loc.source, offset: template.offset + loc.start.offset });
  templates[file] = {
    elements: [...forEachElementNode(root)].map(node => ({
      tag: node.tag, tagType: node.tagType, offset: template.offset + node.loc.start.offset + 1,
      events: node.props.filter(prop => prop.name === "on" && prop.exp).map(prop => location(prop.exp)),
    })),
    expressions: [...forEachInterpolationNode(root)].map(node => location(node.content)),
  };
}
console.log(JSON.stringify({ templates, parserErrors: parse(malformed).errors.map(error => error.message) }));
