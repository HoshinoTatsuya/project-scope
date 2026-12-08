/**
 * One diagnostic line for stderr: plain `tool: message` (CI and kubelet add their own timestamps), or
 * with `json` one object per line for log shippers. Multi-line messages stay one JSON line.
 */
export function logLine(
  format: 'text' | 'json',
  tool: string,
  level: 'info' | 'warn' | 'error',
  message: string,
  at: Date,
): string {
  if (format === 'json') {
    return `${JSON.stringify({ ts: at.toISOString(), level, tool, msg: message })}\n`;
  }
  return `${tool}: ${level === 'info' ? '' : `${level}: `}${message}\n`;
}
