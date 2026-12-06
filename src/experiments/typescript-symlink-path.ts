import { dirname, join, parse, resolve, sep } from "node:path";

const separator = sep === "\\" ? /[/\\]+/u : /\/+/u;

/** Yield each physical link entry encountered while resolving a host path. */
export function* symlinkHops(path: string, readLink: (entry: string) => string | undefined): Iterable<string> {
  const absolute = resolve(path);
  let directory = parse(absolute).root;
  const pending = absolute.slice(directory.length).split(separator).reverse();
  let followed = 0;
  for (let part = pending.pop(); part !== undefined; part = pending.pop()) {
    if (!part || part === ".") continue;
    if (part === "..") {
      directory = dirname(directory);
      continue;
    }

    const entry = join(directory, part);
    const target = readLink(entry);
    if (target === undefined) {
      directory = entry;
      continue;
    }

    yield entry;
    if (++followed === 40) return; // Bound traversal of circular links.
    const { root } = parse(target);
    if (root) directory = resolve(directory, root);
    pending.push(...target.slice(root.length).split(separator).reverse());
  }
}
