import { createApp } from './app.js';
import { env } from './config/env.js';
import { runMigrations } from './db/migrate.js';
import { pool } from './db/pool.js';
import { processPendingOutboxEvents } from './events/outbox.js';
async function main() {
    await runMigrations();
    const app = createApp();
    const server = app.listen(env.port, () => {
        console.log(`StockPilot API listening on http://localhost:${env.port}`);
    });
    const outboxTimer = setInterval(() => {
        processPendingOutboxEvents(25).catch((err) => {
            console.error('Outbox processor error:', err);
        });
    }, env.outboxPollIntervalMs);
    const shutdown = async () => {
        clearInterval(outboxTimer);
        server.close(async () => {
            await pool.end();
            process.exit(0);
        });
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
}
main().catch((err) => {
    console.error('Fatal startup error:', err);
    process.exit(1);
});
