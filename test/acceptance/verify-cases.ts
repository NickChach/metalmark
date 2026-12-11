interface CaseIdentity { suite: string; name: string }
interface Observation extends CaseIdentity { status: string; error?: string }

function key({ suite, name }: CaseIdentity) {
  return JSON.stringify([suite, name]);
}

/** A required case must be registered once and have exactly one passing observation. */
export function verifyCases<T extends CaseIdentity, U extends Observation>(
  required: readonly T[], observed: readonly U[],
  { label = ({ suite, name }) => `${suite} / ${name}`, unexpected = ({ suite, name, error }) =>
    `Unregistered case ${suite} / ${name}${error ? `: ${error}` : ""}` }: {
    label?: (item: T) => string;
    unexpected?: (item: U) => string | undefined;
  } = {},
) {
  const failures: string[] = [];
  const registered = new Map<string, string>();
  const byCase = new Map<string, U[]>();
  for (const result of observed) {
    const id = key(result);
    const matches = byCase.get(id) ?? [];
    matches.push(result);
    byCase.set(id, matches);
  }
  const cases = required.map(item => {
    const id = key(item);
    const matches = byCase.get(id) ?? [];
    const duplicate = registered.has(id);
    if (duplicate) failures.push(`Duplicate requirement ${label(item)}`);
    const status = duplicate || matches.length > 1 ? "duplicate" : matches[0]?.status ?? "missing";
    registered.set(id, status);
    if (matches.length > 1) failures.push(`Duplicate results for ${label(item)}`);
    else if (!duplicate && status !== "passed") failures.push(`${label(item)} is ${status}`);
    return { item, status, result: matches[0] };
  });
  for (const result of observed) {
    if (registered.has(key(result))) continue;
    const failure = unexpected(result);
    if (failure) failures.push(failure);
  }
  return { cases, failures, passed: (suite: string, name: string) => registered.get(key({ suite, name })) === "passed" };
}
