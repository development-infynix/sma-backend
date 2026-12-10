/** How many days a leave takes (leave-module.md L9): calendar days, inclusive; a half day is 0.5. */
export function leaveDays(from: string, to: string, half: string): number {
  if (half !== 'full' && from === to) return 0.5;
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
}
