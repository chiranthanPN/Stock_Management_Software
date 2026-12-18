import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
dotenv.config();
export const env = {
    port: Number(process.env.PORT ?? 4000),
    nodeEnv: process.env.NODE_ENV ?? 'development',
    databaseUrl: process.env.DATABASE_URL ??
        'postgresql://stockpilot:stockpilot_dev_pass@localhost:5432/stockpilot',
    mlServiceUrl: process.env.ML_SERVICE_URL ?? 'http://localhost:8000',
    outboxPollIntervalMs: Number(process.env.OUTBOX_POLL_INTERVAL_MS ?? 5000),
};
