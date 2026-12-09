import {BlobPreconditionFailedError, get, put} from '@vercel/blob';

const pathFor = code => `pen-fight/rooms/${code}.json`;
const options = {access: 'private'};
export const durableRooms = Boolean(process.env.BLOB_STORE_ID || process.env.BLOB_READ_WRITE_TOKEN);
export const ROOM_LIFETIME = 7 * 24 * 60 * 60 * 1000;

export async function loadRoomRecord(code, etag) {
  const blob = await get(pathFor(code), {...options, useCache: false, ifNoneMatch: etag});
  if (!blob) return null;
  if (blob.statusCode === 304) return {unchanged: true};
  const record = await new Response(blob.stream).json();
  return {record, etag: blob.blob.etag};
}

export class RoomConflict extends Error {}

export async function saveRoomRecord(record, etag) {
  if (!durableRooms) return;
  try {
    const blob = await put(pathFor(record.code), JSON.stringify(record), {
      ...options,
      contentType: 'application/json',
      addRandomSuffix: false,
      allowOverwrite: Boolean(etag),
      ifMatch: etag,
    });
    return blob.etag;
  } catch (error) {
    if (error instanceof BlobPreconditionFailedError || (!etag && /already exists/i.test(error.message))) {
      throw new RoomConflict();
    }
    throw error;
  }
}
