const DB_NAME = 'moa-studio-local-v1';
const STORE = 'records';
let connection;
async function open() {
  if (!globalThis.indexedDB) throw new Error('이 브라우저에서 저장 공간을 사용할 수 없습니다. JSON 백업을 내려받아 주세요.');
  if (!connection) connection = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => { req.result.onversionchange = () => { req.result.close(); connection = null; }; resolve(req.result); };
    req.onerror = () => { connection = null; reject(new Error('브라우저 저장 공간을 열 수 없습니다.')); };
    req.onblocked = () => { connection = null; reject(new Error('다른 탭을 닫고 저장을 다시 시도하세요.')); };
  });
  return connection;
}
export async function readRecord(key) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(new Error('저장한 자료를 읽지 못했습니다. 기존 자료는 변경하지 않았습니다.'));
  });
}
export async function writeRecord(key, value, { signal, shouldCommit } = {}) {
  const db = await open();
  if (signal?.aborted || (shouldCommit && !shouldCommit())) throw new Error('저장을 취소했습니다. 기존 자료는 유지됩니다.');
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    const abort = () => { try { tx.abort(); } catch { /* The transaction may already be complete. */ } };
    signal?.addEventListener('abort', abort, { once: true });
    const cleanup = () => signal?.removeEventListener('abort', abort);
    const request = tx.objectStore(STORE).put(value, key);
    request.onsuccess = () => { if (shouldCommit && !shouldCommit()) abort(); };
    tx.oncomplete = () => { cleanup(); resolve(); };
    tx.onerror = tx.onabort = () => { cleanup(); reject(new Error(signal?.aborted ? '저장을 취소했습니다. 기존 자료는 유지됩니다.' : '저장하지 못했습니다. 저장 공간·브라우저 설정을 확인하고 JSON으로 백업하세요.')); };
  });
}
