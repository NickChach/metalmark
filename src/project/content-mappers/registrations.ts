// TypeScript merges inherited registrations into raw, separately from compilerOptions.
export function mapperRegistrations(raw: unknown) {
  if (!raw || typeof raw !== "object" || !("contentMappers" in raw) || !Array.isArray(raw.contentMappers)) return [];
  return raw.contentMappers.filter((entry): entry is { package: string } => typeof entry?.package === "string");
}
