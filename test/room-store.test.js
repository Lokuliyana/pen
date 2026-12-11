import assert from 'node:assert/strict';
import test from 'node:test';
import {getGlobalDispatcher, MockAgent, setGlobalDispatcher} from 'undici';

const token = 'vercel_blob_rw_teststore_fixture';
process.env.BLOB_READ_WRITE_TOKEN = token;
process.env.BLOB_STORE_ID = 'store_oidcfixture';
const {durableRooms, loadRoomRecord, RoomStorageError} = await import('../room-store.js');
const path = '/pen-fight/rooms/123456.json?cache=0';

function mockStore(t) {
  const previous = getGlobalDispatcher();
  const agent = new MockAgent();
  agent.disableNetConnect();
  setGlobalDispatcher(agent);
  t.after(async () => {
    setGlobalDispatcher(previous);
    await agent.close();
  });
  return {agent, store: agent.get('https://teststore.private.blob.vercel-storage.com')};
}

test('a transient private Blob read retries and keeps the conditional revision check', async t => {
  const {agent, store} = mockStore(t);
  const record = {code: '123456', action: 2};
  const req = {path, method: 'GET', headers: {
    authorization: 'Bearer ' + token, 'if-none-match': '"last"', 'accept-encoding': 'identity',
  }};
  store.intercept(req).reply(503);
  store.intercept(req).reply(503);
  store.intercept(req).reply(200, record, {headers: {etag: '"new"'}});

  assert.equal(durableRooms, true);
  assert.deepEqual(await loadRoomRecord('123456', '"last"'), {record, etag: '"new"'});
  agent.assertNoPendingInterceptors();
});

test('private Blob distinguishes unchanged, missing, and unauthorized rooms', async t => {
  const {agent, store} = mockStore(t);
  store.intercept({path, method: 'GET'}).reply(304);
  store.intercept({path, method: 'GET'}).reply(404);
  store.intercept({path, method: 'GET'}).reply(403);
  assert.deepEqual(await loadRoomRecord('123456', '"last"'), {unchanged: true});
  assert.equal(await loadRoomRecord('123456'), null);
  await assert.rejects(loadRoomRecord('123456'), RoomStorageError);
  agent.assertNoPendingInterceptors();
});
