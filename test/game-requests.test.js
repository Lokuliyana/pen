import assert from 'node:assert/strict';
import test from 'node:test';
import {gameRequests} from '../public/game-requests.js';

function connection() {
  const calls = [];
  const socket = {
    id: 'first',
    connected: true,
    timeout(ms) {
      return {emit: (event, data, reply) => calls.push({ms, event, data, reply})};
    },
  };
  return {socket, calls};
}

test('an acknowledgement timeout resends the same request once', () => {
  const {socket, calls} = connection();
  const replies = [];
  const timeout = new Error('timeout');
  gameRequests(socket)('shot', {action: 3}, 2500, (...reply) => replies.push(reply));
  calls[0].reply(timeout);
  assert.deepEqual(calls[1].data, calls[0].data);
  assert.equal(calls[1].event, 'shot');
  assert.equal(calls[1].ms, 2500);
  assert.equal(replies.length, 0);
  calls[1].reply(timeout);
  assert.equal(calls.length, 2);
  assert.deepEqual(replies, [[timeout, undefined]]);
});

test('a retry does not replay a mutation on a new connection', () => {
  const {socket, calls} = connection();
  const replies = [];
  const timeout = new Error('timeout');
  gameRequests(socket)('create', {}, 7500, (...reply) => replies.push(reply));
  socket.id = 'second';
  calls[0].reply(timeout);
  assert.equal(calls.length, 1);
  assert.deepEqual(replies, [[timeout, undefined]]);
});
