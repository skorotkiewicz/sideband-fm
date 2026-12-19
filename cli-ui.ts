export type UI = typeof import('@clack/prompts');

// Keep Clack out of library imports, scripted commands and redirected output.
export async function prompts(): Promise<UI | undefined> {
  const ci = process.env.CI;
  if (!process.stdin.isTTY || !process.stdout.isTTY || (ci && !/^(0|false)$/i.test(ci))) return;
  return import('@clack/prompts');
}

export class PromptCancelled extends Error {}

// A Clack cancellation is a symbol, not a negative answer or a fallback value.
export function answer<T>(value: T | UI['CANCEL_SYMBOL']): T {
  if (typeof value === 'symbol') throw new PromptCancelled();
  return value;
}

// Never render terminal commands or forged lines from feed metadata.
export function line(text: string) {
  return text.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ');
}

export function success(ui: UI | undefined, message: string) {
  if (ui) ui.log.success(message);
  else console.log(`✓ ${message}`);
}
