import http, { type IncomingMessage, type Server, type ServerResponse } from "node:http";
import url from "node:url";
import { allSubskills, dueItems, isDue, learningDir, MAX_LEVEL, readIndex, today } from "./store.ts";

export const DEFAULT_HOST = "127.0.0.1";
export const DEFAULT_PORT = 22222;
const LOOPBACK_HOSTNAMES = [DEFAULT_HOST, "localhost"];

export function dashboardState(root: string, date: string): unknown {
  const views = allSubskills(root);
  const topics = Object.entries(readIndex(root).topics).map(([slug, entry]) => ({
    slug,
    title: entry.title,
    created: entry.created,
    subskills: views
      .filter((view) => view.slug === slug)
      .map((view) => ({
        id: view.subskill,
        name: view.progress.name,
        level: view.progress.level,
        percent: Math.round((view.progress.level / MAX_LEVEL) * 100),
        maxLevel: MAX_LEVEL,
        checks: view.progress.checks.length,
        due: isDue(view.progress, date),
      })),
  }));
  return { date, due: dueItems(root, date), topics };
}

const page = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Learning progress</title>
<style>
:root{--bg:#fafaf7;--fg:#1d1d1b;--muted:#6b6b66;--bar:#3b6ea8;--track:#e3e2dc;--due:#b4542d}
@media (prefers-color-scheme:dark){:root{--bg:#161615;--fg:#ecebe6;--muted:#9c9b95;--bar:#7aa7dc;--track:#2c2c2a;--due:#e08a63}}
body{margin:0;padding:24px 16px;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,sans-serif}
main{max-width:760px;margin:0 auto}h1{font-size:22px}h2{font-size:17px;margin-top:28px}
.row{display:grid;grid-template-columns:1fr 120px 70px;gap:12px;align-items:center;padding:4px 0}
.track{height:8px;background:var(--track);border-radius:4px}.fill{height:8px;background:var(--bar);border-radius:4px}
.muted{color:var(--muted)}.due{color:var(--due)}
</style></head><body><main><h1>Learning progress</h1><p id="summary" class="muted">Loading…</p><div id="topics"></div></main>
<script>
function el(tag, cls, text){const node=document.createElement(tag);if(cls)node.className=cls;if(text!==undefined)node.textContent=text;return node;}
fetch('/api/state').then(r=>{if(!r.ok)throw new Error('HTTP '+r.status);return r.json();}).then(state=>{
  document.getElementById('summary').textContent=state.due.length+' subskill(s) due for review on '+state.date+'.';
  const root=document.getElementById('topics');
  if(state.topics.length===0){root.append(el('p','muted','No topics yet. Ask the tutor to teach you something.'));}
  for(const topic of state.topics){
    root.append(el('h2',null,topic.title));
    for(const s of topic.subskills){
      const row=el('div','row');row.append(el('span',null,s.name));
      const track=el('div','track');const fill=el('div','fill');fill.style.width=s.percent+'%';track.append(fill);row.append(track);
      row.append(el('span',s.due?'due':'muted',s.level+'/'+s.maxLevel+(s.due?' due':'')));root.append(row);
    }
  }
}).catch(error=>{document.getElementById('summary').textContent='Could not load progress: '+error.message;});
</script></body></html>`;

function send(response: ServerResponse, status: number, type: string, body: string): void {
  response.writeHead(status, { "content-type": `${type}; charset=utf-8` }).end(body);
}

function handle(root: string, allowedHosts: Set<string>, request: IncomingMessage, response: ServerResponse): void {
  if (!allowedHosts.has(String(request.headers.host ?? "").toLowerCase())) {
    send(response, 403, "text/plain", "forbidden host");
    return;
  }
  if (request.method !== "GET") {
    response.writeHead(405, { allow: "GET" }).end();
    return;
  }
  const requestPath = new URL(request.url ?? "/", "http://localhost").pathname;
  if (requestPath === "/api/state") {
    try {
      send(response, 200, "application/json", JSON.stringify(dashboardState(root, today())));
    } catch (error) {
      send(response, 500, "text/plain", `cannot read learning data: ${(error as Error).message}`);
    }
    return;
  }
  if (requestPath === "/" || requestPath === "/index.html") {
    send(response, 200, "text/html", page);
    return;
  }
  response.writeHead(404).end();
}

/** Binds to loopback by default; the Host allow-list blocks DNS-rebinding pages from reading learning data. */
export function startDashboard(root: string, port: number, host = DEFAULT_HOST): Server {
  const allowedHosts = new Set<string>();
  const server = http.createServer((request, response) => handle(root, allowedHosts, request, response));
  server.on("listening", () => {
    const bound = server.address();
    const boundPort = typeof bound === "object" && bound !== null ? bound.port : port;
    for (const name of [host, ...LOOPBACK_HOSTNAMES]) {
      allowedHosts.add(`${name}:${boundPort}`);
    }
  });
  server.listen(port, host);
  return server;
}

if (import.meta.url === url.pathToFileURL(process.argv[1] ?? "").href) {
  const port = Number(process.env.OLKO_TUTOR_PORT || DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error("OLKO_TUTOR_PORT must be a port number from 1 to 65535.");
    process.exitCode = 1;
  } else {
    const server = startDashboard(learningDir(), port);
    server
      .on("listening", () => {
        const bound = server.address();
        const boundPort = typeof bound === "object" && bound !== null ? bound.port : port;
        console.log(`Learning dashboard: http://${DEFAULT_HOST}:${boundPort}`);
      })
      .on("error", (error: NodeJS.ErrnoException) => {
        console.error(error.code === "EADDRINUSE" ? `Port ${port} is in use; set OLKO_TUTOR_PORT to another port.` : error.message);
        process.exitCode = 1;
      });
  }
}
