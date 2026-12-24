/** Keeps the in-page server between visits: the sample data is rebuilt from its start time, and only what
 *  changed since is saved. Two open tabs (the shop and the workspace) share it. */
import { Server, type Reply } from "./routes";
import type { Changes, Machine } from "./store";

declare const __BUILD__: string;
const KEY = "fernway-demo";
const CHAT = "fernway-chat"; // The widget's own record of its chat.
const HOUR = 3600_000;

interface Saved { build: string; start: number; rev: number; used: boolean; at: number; rows: Changes }

/** Counted ids while the sample data is written, so links to it always work. Random ones after that. */
class Browser implements Machine {
  private ids = 0;
  private live = false;
  constructor(private start: number) {}
  begin() {
    this.live = true;
  }
  now = () => (this.live ? Date.now() * 1000 : this.start * 1000);
  ms = () => performance.now();
  hex = (bytes: number) => (this.live ? this.secret(bytes) : (++this.ids).toString(16).padStart(2 * bytes, "0"));
  secret = (bytes: number) => Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, "0")).join("");
  below = (n: number) => crypto.getRandomValues(new Uint32Array(1))[0] % n;
}

let server: Server | null = null;
let saved: Saved = { build: __BUILD__, start: 0, rev: -1, used: false, at: 0, rows: {} };
let writes = 0;

function read(): Saved | null {
  try {
    const found = JSON.parse(localStorage.getItem(KEY) ?? "null") as Saved | null;
    if (found?.build !== __BUILD__) return null;
    // "Placed 12 minutes ago" stops being true, so an untouched demo starts fresh sooner than one in use.
    return Date.now() - found.at < (found.used ? 12 : 1) * HOUR ? found : null;
  } catch {
    return null;
  }
}
function write() {
  try {
    localStorage.setItem(KEY, JSON.stringify(saved));
  } catch {
    // No storage: the demo lasts until the page closes.
  }
}

/** The chat goes with the data it was written in. */
function clear() {
  try {
    localStorage.removeItem(KEY);
    localStorage.removeItem(CHAT);
  } catch {
    // Nothing was kept.
  }
}

function open(state: Saved) {
  const machine = new Browser(state.start);
  server = new Server(machine);
  server.store.apply(state.rows);
  machine.begin();
  writes = server.store.writes;
  saved = state;
}

function current(): Server {
  const found = read();
  if (found && server && found.start === saved.start && found.rev === saved.rev) return server;
  if (found) open(found);
  else if (!server || Date.now() - saved.at > 12 * HOUR) {
    clear();
    open({ build: __BUILD__, start: Date.now(), rev: 0, used: false, at: Date.now(), rows: {} });
    // The first look finds the spike, the second the chats that belong to it, as on a server that has been running.
    server!.engine.incidents.scan(true);
    server!.engine.incidents.scan(true);
    writes = server!.store.writes;
    saved.rows = server!.store.changes();
    write();
  }
  return server!;
}

/** One request at a time, also between tabs. */
const alone = <T>(work: () => T): Promise<T> =>
  navigator.locks ? navigator.locks.request(KEY, async () => work()) as Promise<T> : Promise.resolve().then(work);

export const answer = (method: string, path: string, body: unknown, token: string | null): Promise<Reply> => alone(() => {
  const app = current();
  const reply = structuredClone(app.call(method, path, body, token));
  if (app.store.writes !== writes) {
    writes = app.store.writes;
    const used = saved.used || !(method === "GET" || path === "/api/auth/demo");
    saved = { ...saved, rev: saved.rev + 1, used, at: Date.now(), rows: app.store.changes() };
    write();
  }
  return reply;
});

export const forget = () => alone(() => {
  server = null;
  clear();
});
