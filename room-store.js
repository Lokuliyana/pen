import {BlobPreconditionFailedError, get, put} from '@vercel/blob';

const pathFor = code => `pen-fight/rooms/${code}.json`;
const token = process.env.BLOB_READ_WRITE_TOKEN?.trim();
const storeId = process.env.BLOB_STORE_ID?.trim();
export const durableRooms = Boolean(storeId || token);
export const ROOM_LIFETIME = 7 * 24 * 60 * 60 * 1000;
export class RoomConflict extends Error {}
export class RoomStorageError extends Error {}

function options(timeout = 5500) {
  // An explicit read/write token also works in timers and WebSocket handlers
  // that run outside the originating HTTP request's OIDC context.
  return {access: 'private', ...(token ? {token} : {storeId}), abortSignal: AbortSignal.timeout(timeout)};
}

export async function loadRoomRecord(code, etag) {
  for (let attempt = 1; ; attempt++) {
    try {
      const blob = await get(pathFor(code), {
        ...options(1800), useCache: false, ifNoneMatch: etag,
        // Preserve the stored representation's ETag for conditional writes.
        headers: {'accept-encoding': 'identity'},
      });
      if (!blob) return null;
      if (blob.statusCode === 304) return {unchanged: true};
      const record = await new Response(blob.stream).json();
      return {record, etag: blob.blob.etag};
    } catch (error) {
      const retryable = error instanceof TypeError || ['TimeoutError', 'AbortError'].includes(error.name) ||
        /^.*Failed to fetch blob: (?:408|429|5\d{2})\b/.test(error.message);
      if (attempt === 3 || !retryable) throw new RoomStorageError('Room lookup failed', {cause: error});
      await new Promise(resolve => setTimeout(resolve, 200 * attempt));
    }
  }
}

export async function saveRoomRecord(record, etag) {
  if (!durableRooms) return;
  try {
    const blob = await put(pathFor(record.code), JSON.stringify(record), {
      ...options(),
      contentType: 'application/json',
      addRandomSuffix: false,
      allowOverwrite: Boolean(etag),
      ifMatch: etag,
    });
    return blob.etag;
  } catch (error) {
    if (error instanceof BlobPreconditionFailedError || (!etag && /already exists/i.test(error.message))) {
      throw new RoomConflict(!etag ? 'missing-revision' : etag.startsWith('W/') ? 'weak-revision' : 'revision-mismatch');
    }
    throw new RoomStorageError('Room save failed', {cause: error});
  }
}
