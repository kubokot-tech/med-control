import type { Draft } from './LabsReviewPanel';

export type QueuedPdf = { id: string; file: File } & (
  | { status: 'pending' }
  | { status: 'error'; error?: string }
  | { status: 'layout'; sha256?: string; aiAvailable?: boolean; error?: string }
  | { status: 'review'; sha256: string; draft: Draft }
);

type Queue = { revision: number; files: QueuedPdf[]; active: string | null };
type Checkpoint = Record<string, unknown>;

let database: Promise<IDBDatabase> | undefined;
function openQueue() {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('medcontrol-lab-review', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('review');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return database;
}

async function transaction<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore, result: (value: T) => void) => void) {
  const db = await openQueue();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction('review', mode);
    let value: T;
    tx.oncomplete = () => resolve(value);
    tx.onabort = () => reject(tx.error ?? new Error('Review storage changed'));
    work(tx.objectStore('review'), next => { value = next; });
  });
}

export function readLabQueue() {
  return transaction<Queue>('readonly', (store, result) => {
    const request = store.get('queue');
    request.onsuccess = () => result(request.result ?? { revision: 0, files: [], active: null });
  });
}

export function writeLabQueue(revision: number, files: QueuedPdf[], active: string | null) {
  return transaction<number>('readwrite', (store, result) => {
    const request = store.get('queue');
    request.onsuccess = () => {
      const current: Queue | undefined = request.result;
      if ((current?.revision ?? 0) !== revision) { store.transaction.abort(); return; }
      const retained = new Set(files.map(file => file.id));
      for (const previous of current?.files ?? []) {
        if (!retained.has(previous.id)) store.delete('draft:' + previous.id);
      }
      store.put({ revision: revision + 1, files, active }, 'queue');
      result(revision + 1);
    };
  });
}

export function readLabCheckpoint(id: string) {
  return transaction<Checkpoint | undefined>('readonly', (store, result) => {
    const request = store.get('draft:' + id);
    request.onsuccess = () => result(request.result);
  });
}

export function writeLabCheckpoint(id: string, value: Checkpoint) {
  return transaction<void>('readwrite', (store, result) => {
    const request = store.get('queue');
    request.onsuccess = () => {
      if ((request.result as Queue | undefined)?.files.some(file => file.id === id && file.status === 'layout')) {
        store.put(value, 'draft:' + id);
      }
      result();
    };
  });
}
