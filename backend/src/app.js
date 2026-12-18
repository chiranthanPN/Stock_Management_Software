import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import morgan from 'morgan';
import { AppError } from './errors.js';
import { apiRouter } from './routes/api.js';
export function createApp() {
    const app = express();
    app.use(helmet());
    app.use(cors());
    app.use(express.json({ limit: '15mb' }));
    app.use(morgan('dev'));
    app.get('/health', (_req, res) => {
        res.json({ status: 'ok', service: 'stockpilot-api' });
    });
    app.use('/api/v1', apiRouter);
    app.use((_req, res) => {
        res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found' } });
    });
    app.use((err, _req, res, _next) => {
        if (err instanceof AppError) {
            res.status(err.statusCode).json({
                error: {
                    code: err.code,
                    message: err.message,
                    details: err.details,
                },
            });
            return;
        }
        // PostgreSQL unique violation / check constraint mapping
        const pgErr = err;
        if (pgErr?.code === '23505') {
            res.status(409).json({
                error: {
                    code: 'DUPLICATE_RESOURCE',
                    message: pgErr.detail ?? 'Duplicate resource conflict',
                },
            });
            return;
        }
        if (pgErr?.code === '23514' || pgErr?.code === '22P02') {
            res.status(400).json({
                error: {
                    code: 'INVALID_INPUT',
                    message: pgErr.message ?? 'Invalid input value',
                },
            });
            return;
        }
        console.error('Unhandled error:', err);
        res.status(500).json({
            error: {
                code: 'INTERNAL_SERVER_ERROR',
                message: 'Unexpected server error',
            },
        });
    });
    return app;
}
