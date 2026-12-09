import {attachGameServer} from '../server.js';

export default attachGameServer({
  path: '/api/game-socket',
  addTrailingSlash: false,
  transports: ['websocket'],
  serveClient: false,
});
