import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { relayEnv } from './env';
import { MemoryBoards } from './leaderboard';
import { listen } from './ws';

const port = Number(process.env.PORT ?? 8787);
const host = process.env.HOST || undefined;
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`bad PORT ${process.env.PORT}`);
const options = relayEnv(process.env);
const boardFile = process.env.LEADERBOARD_FILE || '';
const boards = new MemoryBoards(boardFile ? {
  read: () => { try { return readFileSync(boardFile, 'utf8'); } catch { return null; } },
  write: (text) => { writeFileSync(`${boardFile}.tmp`, text); renameSync(`${boardFile}.tmp`, boardFile); },
} : undefined);

const stamp = () => new Date().toISOString();
const server = await listen({
  port, host, leaderboard: boards,
  relay: { log: (line) => console.log(`${stamp()} ${line}`), ...options },
});
console.log(`${stamp()} fast-roads relay listening on ${host ?? '*'}:${server.port}`);

const stop = () => { console.log(`${stamp()} shutting down`); boards.flush(); server.close().then(() => process.exit(0)); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
