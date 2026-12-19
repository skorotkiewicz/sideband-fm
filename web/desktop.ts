import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { PreviewPaused } from './feed';
import { openLibrary } from './sqlite';
import { transport } from './transport';

transport.showDemos = false;
transport.fetchFeed = async (url) => {
  const reply = await invoke<{ status: number; body: string }>('fetch_feed', { url: url.href });
  if (reply.status === 403 && url.protocol === 'http:') throw new PreviewPaused(reply.body);
  return new Response(reply.body, { status: reply.status });
};

function storageError(error: unknown) {
  console.error(error);
  const message = document.createElement('p');
  message.setAttribute('role', 'alert');
  message.textContent = typeof error === 'string' ? error : 'Could not open the Sideband library.';
  const reload = document.createElement('button');
  reload.className = 'primary';
  reload.textContent = 'Reload last saved library';
  reload.onclick = () => location.reload();
  document.body.replaceChildren(message, reload);
}

try {
  const storage = await openLibrary(
    {
      load: () => invoke('reader_load'),
      write: (revision, changes) => invoke('reader_write', { revision, changes }),
      migrated: () => invoke('reader_migrated'),
    },
    () => localStorage,
    storageError,
  );
  transport.storage = storage;
  await getCurrentWindow().onCloseRequested(() => storage.flush());
  // The reader reads subscriptions at module initialization. Never fall back
  // to an empty browser library when the database cannot be opened.
  await import('./app');
} catch (error) {
  storageError(error);
}
