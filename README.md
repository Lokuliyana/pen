# Pen Fight
A 3D classroom pen battle. Rapier keeps pen collisions level on the desk, then applies gravity once a pen's center crosses an edge. Pens can swivel and slide on the tabletop. Solo and Local Versus run the simulation in the browser. For Online Room, the server decides turns and scores and Socket.IO synchronizes both players.

## Run on macOS, Windows or Linux
Install Node.js 20 or newer. Open a terminal in this directory and run `npm install`, then `npm start`. Open http://localhost:3000 in a browser with WebGL 2. Choose Play Solo to face the CPU, Local Versus to play on one device, or Online Room to invite another player. For an online match, both browsers need to reach the same server. To play over a LAN, use the host's LAN address and allow port 3000 through its firewall.

## Deploy

### Vercel only

Import the repository into Vercel with Fluid compute enabled. The included configuration builds the frontend and serves the Socket.IO endpoint on the same domain. Leave `PUBLIC_GAME_SERVER_URL` unset. This works on the Hobby plan.

Connect a private Vercel Blob store to the project for durable online rooms. Vercel adds `BLOB_STORE_ID` and authenticates the Function through OIDC. Without a connected store, a room survives only while its original process stays up. Blob uses the Hobby plan's included storage and request allowance.

### Vercel frontend and Node game server

Pen Fight keeps the physics simulation and multiplayer rooms in memory on one Node server. Point the Vercel frontend at a persistent instance so both players can join the same room.

1. Deploy this repository as a single Node web service on Render or another provider with persistent WebSockets. Use `npm ci` to install, `npm start` to launch, and `/health` for the health check. The repository includes a Render Blueprint and a Dockerfile.
2. Import the same repository into Vercel. The included `vercel.json` selects `npm run build` and publishes `dist/`. Set `PUBLIC_GAME_SERVER_URL` to the Node service's HTTPS origin, such as `https://pen-fight-api.onrender.com`.
3. Set `PEN_ALLOWED_ORIGINS` on the Node service to the exact Vercel site origin, such as `https://pen-fight.vercel.app`, then redeploy the Node service. Use a comma-separated list for additional frontend origins. Open and share the Vercel URL to play.

Run `npm run build` to generate the frontend locally. For a split-origin preview, set `PUBLIC_GAME_SERVER_URL` before building and add the preview origin to `PEN_ALLOWED_ORIGINS` on the server.

### Single-service hosting

You can also use the Node service's own URL for everything. It serves the frontend and multiplayer from the same origin. Keep one instance so all players share the same rooms. To run in Docker, use `docker build -t pen-fight .` and `docker run --rm -p 3000:3000 pen-fight`.

## Rules
Pull backward on your own pen to flick. Grab closer to either end to add spin. On a keyboard, use Left and Right to aim, Up and Down to set power, and Space to flick. Choose 2, 3, or 4 players for Local Versus and online rooms. The player who flicked scores one point per rival pen they knock off. A self-fall earns no points. After a knockoff, all players return for the next round with a scattered pen drop. Choose first to 3, 5, or 7, and the starting player rotates each round. Extra visitors can watch through the online invite link.

## Sound recordings

- School bell excerpt from [Old school bell 2 by ezwa](https://commons.wikimedia.org/wiki/File:Old_school_bell_2.ogg), public domain.
- Pen contact edited from [Dropping a Pen on Wood by dslrguide](https://freesound.org/people/dslrguide/sounds/321487/), CC0.
- Floor clatter edited from [Pen dropped by Kapoios2026](https://commons.wikimedia.org/wiki/File:Pen_dropped.ogg), CC0.

## Validation and limitations
Run `npm test` after installing dependencies. Physics constants are tuned for the game. The collider approximates each pen as a capsule, and clips and tips are decorative. With private Blob connected, an invite works for seven days after the last saved room activity or until a player explicitly closes the room. The original tab remembers its seat when it reloads. Players and spectators on different Function instances can see updates a few seconds later. On Hobby, an individual WebSocket connection can last up to five minutes before it reconnects.

## V2: imported assets and pen profiles
Run `npm run generate:pen-hulls` after changing a pen model or its physical dimensions. Both the browser and server use the generated collider data. Phones render the arena in Canvas 2D to reduce graphics work while keeping the same physics and camera controls.

Four selectable individual GLB models supplied by the user: Jeremy (classic), Jarlan Perez (heavy), Poly by Google f3-XXzf_6Uv (grip), Poly by Google c8-OE_JtLxV (slim). Names are gameplay archetypes, not verified real materials. Original model licenses were not supplied; verify permissions before public distribution. Kenney Furniture Kit 2.0 CC0 license is included in public/assets. Mass controls how easily a pen launches and how strongly it reacts to a hit. Grip controls how quickly a pen stops sliding. Rebound controls how much pens spring apart on contact. Online choices are validated and applied on the server.
