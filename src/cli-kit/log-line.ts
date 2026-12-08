/**
 * One diagnostic line for stderr: plain `tool: message` (CI and kubelet add their own timestamps), or
 * with `json` one object per line for log shippers. Multi-line messages stay one JSON line. The message is
 * scrubbed BEFORE it is serialised: `JSON.stringify` escapes `"` and `\`, and a scrubber run over the JSON
 * text would no longer find a password containing them.
 */
export function logLine(
  format: 'text' | 'json',
  tool: string,
  level: 'info' | 'warn' | 'error',
  message: string,
  at: Date,
  scrub: (text: string) => string,
): string {
  const clean = scrub(message);
  if (format === 'json') {
    return `${JSON.stringify({ ts: at.toISOString(), level, tool, msg: clean })}\n`;
  }
  return `${tool}: ${level === 'info' ? '' : `${level}: `}${clean}\n`;
}
