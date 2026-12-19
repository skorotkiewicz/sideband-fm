import { invoke } from '@tauri-apps/api/core';
import type { Snapshot } from './feed';
import { transport } from './transport';

declare const __SIDEBAND_DEMOS__: Snapshot[];

transport.demos = __SIDEBAND_DEMOS__;
transport.fetchFeed = async (url) => {
  const reply = await invoke<{ status: number; body: string }>('fetch_feed', { url: url.href });
  return new Response(reply.body, { status: reply.status });
};

// Initialize the same reader only after installing the native transport.
await import('./app');
