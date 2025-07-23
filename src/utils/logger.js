import winston from 'winston';
import DailyRotateFile from 'winston-daily-rotate-file';
import path from 'path';
import config from '../../config/config.js';
import fs from 'fs';
const logsDir = path.dirname(config.logging.file);
if (!fs.existsSync(logsDir)) {
    fs.mkdirSync(logsDir, { recursive: true });
}

const logger = winston.createLogger({
    level: config.logging.level,
    format: winston.format.combine(
        winston.format.timestamp(),
        winston.format.errors({ stack: true }),
        winston.format.json()
    ),
    defaultMeta: { service: 'toktak-crawler' },
    transports: [
        // Error logs with daily rotation
        new DailyRotateFile({
            filename: path.join(logsDir, 'error-%DATE%.log'),
            datePattern: config.logging.rotation.datePattern,
            level: 'error',
            maxFiles: config.logging.rotation.maxFiles,
            maxSize: config.logging.rotation.maxSize,
            zippedArchive: config.logging.rotation.zippedArchive,
            handleExceptions: true,
            handleRejections: true
        }),
        // All logs with daily rotation
        new DailyRotateFile({
            filename: path.join(logsDir, 'app-%DATE%.log'),
            datePattern: config.logging.rotation.datePattern,
            maxFiles: config.logging.rotation.maxFiles,
            maxSize: config.logging.rotation.maxSize,
            zippedArchive: config.logging.rotation.zippedArchive,
            handleExceptions: true,
            handleRejections: true
        })
    ]
});

// Add event listeners for log rotation
logger.transports.forEach(transport => {
    if (transport instanceof DailyRotateFile) {
        transport.on('rotate', (oldFilename, newFilename) => {
            console.log(`Log rotated: ${oldFilename} -> ${newFilename}`);
        });

        transport.on('archive', (zipFilename) => {
            console.log(`Log archived: ${zipFilename}`);
        });

        transport.on('logRemoved', (removedFilename) => {
            console.log(`Old log removed: ${removedFilename}`);
        });
    }
});

// Add console transport for development
if (config.server.nodeEnv !== 'production') {
    logger.add(new winston.transports.Console({
        format: winston.format.combine(
            winston.format.colorize(),
            winston.format.simple()
        )
    }));
}

export default logger; 