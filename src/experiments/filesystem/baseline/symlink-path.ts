import { dirname, join, parse, resolve, sep } from "node:path";

const separator = sep === "\\" ? /[/\\]+/u : /\/+/u;

/** Follow physical link entries even when the final target is missing on disk. */
export function resolveSymlinkPath(path: string, readLink: (entry: string) => string | undefined) {
  const absolute = resolve(path);
  let directory = parse(absolute).root;
  const pending = absolute.slice(directory.length).split(separator).reverse();
  const links: string[] = [];
  const requiredDirectories: string[] = [];
  for (let part = pending.pop(); part !== undefined; part = pending.pop()) {
    if (!part || part === "." || part === "..") {
      requiredDirectories.push(directory);
      if (part === "..") directory = dirname(directory);
      continue;
    }

    const entry = join(directory, part);
    const target = readLink(entry);
    if (target === undefined) {
      directory = entry;
      continue;
    }

    links.push(entry);
    if (links.length > 40) return { links, requiredDirectories, target: undefined };
    const { root } = parse(target);
    if (root) directory = resolve(directory, root);
    pending.push(...target.slice(root.length).split(separator).reverse());
  }
  return { links, requiredDirectories, target: directory };
}
