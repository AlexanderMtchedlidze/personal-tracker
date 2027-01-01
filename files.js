export async function readFileBytes(handle) {
  const file = await handle.getFile();
  if (file.size > 16 * 1024 * 1024) throw new Error('This file is too large for Pill tracker.');
  return new Uint8Array(await file.arrayBuffer());
}

// Lock across tabs even in browsers that ignore the exclusive writer option.
// Compare file contents, since two changes can share a size and timestamp.
export async function saveFile(handle, previous, next) {
  async function write() {
    const writer = await handle.createWritable({ mode: 'exclusive' });
    try {
      const current = await readFileBytes(handle);
      if (current.length !== previous.length || current.some((b, i) => b !== previous[i])) {
        throw new Error('The file has changed. Reopen the database before editing.');
      }
      await writer.write(next);
      await writer.close();
    } catch (error) {
      await writer.abort().catch(() => {});
      throw error;
    }
  }
  if (navigator.locks) return navigator.locks.request('personal-tracker-write', write);
  return write();
}

// Store only a reference to the user's file, never a copy of their records.
export function lastFile(handle) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('personal-tracker-files', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('handles');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const cache = request.result;
      const tx = cache.transaction('handles', handle ? 'readwrite' : 'readonly');
      const store = tx.objectStore('handles');
      const result = handle ? store.put(handle, 'last') : store.get('last');
      tx.oncomplete = () => resolve(result.result);
      tx.onabort = () => reject(tx.error);
      cache.close();
    };
  });
}
