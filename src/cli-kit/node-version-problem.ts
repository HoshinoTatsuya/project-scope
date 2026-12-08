/** Null when `version` (`process.versions.node`) is 24 or later; otherwise the refusal text. */
export function nodeVersionProblem(tool: string, version: string): string | null {
  const major = Number(String(version).split('.')[0]);
  return major >= 24 ? null : `${tool}: Node.js 24 or later is required (found ${String(version)})`;
}
