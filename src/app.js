import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import Joi from 'joi';

import config from '../config/config.js';
import logger from './utils/logger.js';
import CrawlerService from './services/CrawlerService.js';
import SimpleIPNotifier from './services/SimpleIPNotifier.js';

const app = express();
const port = config.server.port;

// Initialize services
const crawlerService = new CrawlerService();
const globalIPNotifier = new SimpleIPNotifier();
// Middleware
app.use(helmet());
app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// Request logging middleware
app.use((req, res, next) => {
    logger.info(`${req.method} ${req.path}`, {
        ip: req.ip,
        userAgent: req.get('User-Agent'),
        timestamp: new Date()
    });
    next();
});

// Validation schemas
const crawlSchema = Joi.object({
    request_id: Joi.string().required(),
    url: Joi.string().required()
});

const statusSchema = Joi.object({
    request_id: Joi.string().required()
});

const cancelSchema = Joi.object({
    request_id: Joi.string().required()
});

/**
 * POST /api/crawl
 * Crawl a URL with retry logic and queue fallback
 */
app.post('/api/crawl', async (req, res) => {
    try {
        // Validate request
        const { error, value } = crawlSchema.validate(req.body);
        if (error) {
            return res.status(400).json({
                error: 'Invalid request',
                details: error.details[0].message
            });
        }

        const { request_id, url } = value;

        logger.info(`Crawl request received: ${request_id} - ${url}`);

        // Start crawling
        const result = await crawlerService.crawl(request_id, url);

        if (result.success) {
            res.json({
                status: 'success',
                data: result.data
            });
        } else if (result.status === 'queued') {
            res.json({
                status: 'queued',
                message: 'Job queued for later processing'
            });
        } else {
            res.status(500).json({
                status: 'error',
                error: result.error
            });
        }
    } catch (error) {
        logger.error('Crawl endpoint error:', error);
        res.status(500).json({
            status: 'error',
            error: 'Internal server error'
        });
    }
});

/**
 * GET /api/status
 * Get job status by request_id
 */
app.get('/api/status', async (req, res) => {
    try {
        // Validate request
        const { error, value } = statusSchema.validate({ request_id: req.query.request_id });
        if (error) {
            return res.status(400).json({
                error: 'Invalid request',
                details: error.details[0].message
            });
        }

        const { request_id } = value;

        const status = await crawlerService.getJobStatus(request_id);

        if (status.status === 'not_found') {
            return res.status(404).json({
                status: 'not_found',
                message: 'Job not found'
            });
        }

        res.json(status);
    } catch (error) {
        logger.error('Status endpoint error:', error);
        res.status(500).json({
            status: 'error',
            error: 'Internal server error'
        });
    }
});

/**
 * DELETE /api/crawl/:request_id
 * Cancel job by request_id (only if queued)
 */
app.delete('/api/crawl/:request_id', async (req, res) => {
    try {
        // Validate request
        const { error, value } = cancelSchema.validate({ request_id: req.params.request_id });
        if (error) {
            return res.status(400).json({
                error: 'Invalid request',
                details: error.details[0].message
            });
        }

        const { request_id } = value;

        const result = await crawlerService.cancelJob(request_id);

        if (result.success) {
            res.json({
                success: true,
                message: result.message,
                status: result.status
            });
        } else {
            // Return appropriate HTTP status codes based on error type
            let statusCode = 500;
            if (result.status === 'not_found') {
                statusCode = 404;
            } else if (result.status === 'in_progress' || result.status === 'done' || result.status === 'error') {
                statusCode = 409; // Conflict - cannot cancel job in this state
            }

            res.status(statusCode).json({
                success: false,
                error: result.error,
                status: result.status
            });
        }
    } catch (error) {
        logger.error('Cancel endpoint error:', error);
        res.status(500).json({
            success: false,
            error: 'Internal server error'
        });
    }
});

/**
 * GET /api/stats
 * Get crawler statistics
 */
app.get('/api/stats', async (req, res) => {
    try {
        const stats = await crawlerService.getStats();
        res.json(stats);
    } catch (error) {
        logger.error('Stats endpoint error:', error);
        res.status(500).json({
            status: 'error',
            error: 'Internal server error'
        });
    }
});

/**
 * GET /api/health
 * Health check endpoint
 */
app.get('/api/health', async (req, res) => {
    try {
        const health = await crawlerService.healthCheck();
        const statusCode = health.overall ? 200 : 503;
        res.status(statusCode).json(health);
    } catch (error) {
        logger.error('Health check error:', error);
        res.status(503).json({
            status: 'error',
            error: 'Health check failed'
        });
    }
});
/**
 * GET /api/simple-blocked-ips
 * Get simple blocked IPs status (Task 8)
 */
app.get('/api/simple-blocked-ips', async (req, res) => {
    try {
        const data = globalIPNotifier.getBlockedIPs();
        
        res.json({
            status: 'success',
            message: 'Task 8 - Simple IP blocking notifications',
            data: data,
            timestamp: new Date()
        });
    } catch (error) {
        res.status(500).json({
            status: 'error',
            error: error.message
        });
    }
});


/**
 * Error handling middleware
 */
app.use((err, req, res, next) => {
    logger.error('Unhandled error:', err);
    res.status(500).json({
        status: 'error',
        error: 'Internal server error'
    });
});

/**
 * 404 handler
 */
app.use((req, res) => {
    res.status(404).json({
        status: 'error',
        error: 'Not found'
    });
});

/**
 * Start server
 */
async function startServer() {
    try {
        // Initialize crawler service
        await crawlerService.initialize();

        // Start Express server
        app.listen(port, () => {
            logger.info(`Server running on port ${port}`);
            logger.info(`Environment: ${config.server.nodeEnv}`);
        });
    } catch (error) {
        logger.error('Failed to start server:', error);
        process.exit(1);
    }
}

/**
 * ✅ THÊM: Auto-cleanup TimeLife List - Background Job
 */
logger.info('Starting TimeLife List auto-cleanup background job...');
const cleanupInterval = setInterval(() => {
    try {
        const cleanedCount = globalIPNotifier.cleanupExpiredIPs();
        if (cleanedCount > 0) {
            logger.info(`🧹 TimeLife List: Auto-cleaned ${cleanedCount} expired banned IPs`);
        }
    } catch (error) {
        logger.error('TimeLife List cleanup error:', error);
    }
}, 5 * 60 * 1000); // Cleanup every 5 minutes

process.on('SIGTERM', async () => {
    logger.info('SIGTERM received, shutting down gracefully');
    clearInterval(cleanupInterval); // ✅ THÊM dòng này
    await crawlerService.cleanup();
    process.exit(0);
});

process.on('SIGINT', async () => {
    logger.info('SIGINT received, shutting down gracefully');
    clearInterval(cleanupInterval); // ✅ THÊM dòng này
    await crawlerService.cleanup();
    process.exit(0);
});

// Start the server
startServer();

export default app; 