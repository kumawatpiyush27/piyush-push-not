'use strict';
// Entry point for running the backend as a long-lived process (Docker / EC2).
//
// On Vercel, api/index.js wraps the Express app in a serverless function and
// Vercel Cron calls /api/cron/automations every 5 minutes. Here this file does
// both jobs: it listens on PORT and calls the same cron route on a timer.
//
//   PORT                  default 9000
//   CRON_SECRET           required for the timer (the route checks it)
//   CRON_INTERVAL_MINUTES default 5; 0 turns the timer off (use it when an
//                         external scheduler calls the route instead)
const http = require('http');
const app = require('./server');

const PORT = Number(process.env.PORT) || 9000;
const CRON_MINUTES = process.env.CRON_INTERVAL_MINUTES === undefined ? 5 : Number(process.env.CRON_INTERVAL_MINUTES);

// /healthz answers without touching the database, so the container healthcheck
// says "the process is up", not "Atlas/Neon is reachable".
const server = http.createServer((req, res) => {
    if (req.url === '/healthz') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        return res.end('ok');
    }
    return app(req, res);
});

// Same ceiling as the Vercel function (maxDuration 300): a large broadcast may
// take minutes to answer.
server.requestTimeout = 300000;

let cronRunning = false;
async function runCron() {
    if (cronRunning) return; // the previous run is still sending
    cronRunning = true;
    try {
        const res = await fetch(`http://127.0.0.1:${PORT}/api/cron/automations`, {
            headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` },
            signal: AbortSignal.timeout(290000),
        });
        if (!res.ok) console.error(`[cron] HTTP ${res.status}: ${(await res.text()).slice(0, 500)}`);
    } catch (e) {
        console.error('[cron] failed:', e.message);
    } finally {
        cronRunning = false;
    }
}

let timer = null;
server.listen(PORT, '0.0.0.0', () => {
    console.log(`Retner push backend listening on :${PORT} (db: ${process.env.DB_BACKEND === 'mongo' ? 'mongo' : 'postgres'})`);
    if (!(CRON_MINUTES > 0)) return console.log('[cron] timer off (CRON_INTERVAL_MINUTES=0)');
    if (!process.env.CRON_SECRET) return console.error('[cron] CRON_SECRET is not set: automations and scheduled campaigns will NOT run');
    timer = setInterval(runCron, CRON_MINUTES * 60000);
    console.log(`[cron] automations every ${CRON_MINUTES} min`);
});

// `docker stop` sends SIGTERM: stop taking requests, let running ones finish.
function shutdown(signal) {
    console.log(`${signal} received, shutting down`);
    if (timer) clearInterval(timer);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 25000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
