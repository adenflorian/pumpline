// Saves rides on the phone in IndexedDB. Recordings are written in chunks as you ride,
// so a crash or iOS closing the app loses at most a few seconds.

import { MOTION_FIELD_COUNT, motionDurationSeconds } from './ride-format.js';

const DB_NAME = 'pumpline';
const DB_VERSION = 1;
const META_STORE = 'rides';
const DATA_STORE = 'rideData';
const CHUNK_STORE = 'chunks';

let databasePromise = null;

function openDatabase() {
  databasePromise ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore(META_STORE, { keyPath: 'id' });
      db.createObjectStore(DATA_STORE, { keyPath: 'id' });
      db.createObjectStore(CHUNK_STORE, { keyPath: ['rideId', 'index'] });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return databasePromise;
}

export async function requestPersistentStorage() {
  try {
    await navigator.storage?.persist?.();
  } catch {
    // Not supported everywhere; rides still save, they're just evictable under storage pressure.
  }
}

export async function listRides() {
  const rides = await run(META_STORE, 'readonly', (stores) => stores[META_STORE].getAll());
  return rides.sort((a, b) => b.startedAtIso.localeCompare(a.startedAtIso));
}

export async function getRide(id) {
  const [meta, data] = await run([META_STORE, DATA_STORE], 'readonly', (stores) => [
    stores[META_STORE].get(id),
    stores[DATA_STORE].get(id),
  ]);
  return meta && data ? { meta, data } : null;
}

export function createRide(meta) {
  return run(META_STORE, 'readwrite', (stores) => stores[META_STORE].put(meta));
}

export function saveChunk(rideId, chunk) {
  return run(CHUNK_STORE, 'readwrite', (stores) => stores[CHUNK_STORE].put({ rideId, ...chunk }));
}

export async function saveCompleteRide(meta, data, summarize) {
  const summary = summarize(data);
  const durationSeconds = motionDurationSeconds(data.motion);
  const finishedMeta = { ...meta, status: 'done', durationSeconds, summary };
  await run([META_STORE, DATA_STORE], 'readwrite', (stores) => [
    stores[META_STORE].put(finishedMeta),
    stores[DATA_STORE].put({ id: meta.id, ...data }),
  ]);
  return finishedMeta;
}

// Stitches a recording's chunks into one ride. Returns null if nothing was recorded.
export async function finalizeRide(rideId, summarize) {
  const range = IDBKeyRange.bound([rideId, 0], [rideId, Number.MAX_SAFE_INTEGER]);
  const [meta, chunks] = await run([META_STORE, CHUNK_STORE], 'readonly', (stores) => [
    stores[META_STORE].get(rideId),
    stores[CHUNK_STORE].getAll(range),
  ]);
  if (!meta) return null;

  const motionLength = chunks.reduce((total, chunk) => total + chunk.motion.length, 0);
  const hasEnoughSamples = motionLength >= MOTION_FIELD_COUNT * 2;
  if (!hasEnoughSamples) {
    await deleteRide(rideId);
    return null;
  }

  const motion = new Float32Array(motionLength);
  let offset = 0;
  for (const chunk of chunks.sort((a, b) => a.index - b.index)) {
    motion.set(chunk.motion, offset);
    offset += chunk.motion.length;
  }
  const gps = chunks.flatMap((chunk) => chunk.gps);

  const finishedMeta = await saveCompleteRide(meta, { motion, gps }, summarize);
  await run(CHUNK_STORE, 'readwrite', (stores) => stores[CHUNK_STORE].delete(range));
  return finishedMeta;
}

// Rides left "recording" mean the app was closed mid-ride; keep whatever was saved.
export async function recoverUnfinishedRides(summarize) {
  const rides = await listRides();
  const unfinished = rides.filter((ride) => ride.status === 'recording');
  for (const ride of unfinished) await finalizeRide(ride.id, summarize);
  return unfinished.length;
}

export async function deleteRide(id) {
  const range = IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]);
  await run([META_STORE, DATA_STORE, CHUNK_STORE], 'readwrite', (stores) => [
    stores[META_STORE].delete(id),
    stores[DATA_STORE].delete(id),
    stores[CHUNK_STORE].delete(range),
  ]);
}

export async function updateRideMeta(meta) {
  await run(META_STORE, 'readwrite', (stores) => stores[META_STORE].put(meta));
}

// Runs requests in one transaction and resolves with their results once it commits.
async function run(storeNames, mode, makeRequests) {
  const db = await openDatabase();
  const names = Array.isArray(storeNames) ? storeNames : [storeNames];
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(names, mode);
    const stores = Object.fromEntries(names.map((name) => [name, transaction.objectStore(name)]));
    const requests = makeRequests(stores);

    transaction.oncomplete = () => {
      resolve(Array.isArray(requests) ? requests.map((request) => request.result) : requests.result);
    };
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}
