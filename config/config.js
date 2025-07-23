import { config } from 'dotenv';
config();

export default {
    server: {
        port: process.env.PORT || 3000,
        nodeEnv: process.env.NODE_ENV || 'development'
    },

    redis: {
        url: process.env.REDIS_URL || 'redis://localhost:6379',
        ttl: parseInt(process.env.REDIS_TTL) || 1800
    },

    rabbitmq: {
        url: process.env.RABBITMQ_URL || 'amqp://toktak:toktak123@localhost:5672',
        queueName: process.env.QUEUE_NAME || 'crawler_queue'
    },

    worker: {
        threads: parseInt(process.env.WORKER_THREADS) || 1,
        maxRetries: parseInt(process.env.MAX_RETRIES) || 2,
        retryDelay: parseInt(process.env.RETRY_DELAY) || 1000
    },

    puppeteer: {
        headless: process.env.PUPPETEER_HEADLESS === 'false' ? false : 'new', // Use new headless mode
        timeout: parseInt(process.env.PUPPETEER_TIMEOUT) || 30000,
        viewport: {
            width: parseInt(process.env.PUPPETEER_VIEWPORT_WIDTH) || 1920,
            height: parseInt(process.env.PUPPETEER_VIEWPORT_HEIGHT) || 1080
        }
    },

    logging: {
        level: process.env.LOG_LEVEL || 'info',
        file: process.env.LOG_FILE || 'logs/app.log',
        serverUrl: process.env.LOGGING_SERVER_URL || 'http://localhost:3001',
        apiKey: process.env.LOGGING_API_KEY || 'toktak-crawler',
        rotation: {
            maxFiles: process.env.LOG_MAX_FILES || '14d',
            maxSize: process.env.LOG_MAX_SIZE || '100m',
            datePattern: process.env.LOG_DATE_PATTERN || 'YYYY-MM-DD',
            zippedArchive: process.env.LOG_ZIPPED_ARCHIVE !== 'false' // Default to true
        }
    }
}; 