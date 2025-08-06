const winston = require('winston');
const path = require('path');

// Define log levels
const logLevels = {
    error: 0,
    warn: 1,
    info: 2,
    debug: 3
};

// Create logger configuration
const loggerConfig = {
    levels: logLevels,
    format: winston.format.combine(
        winston.format.timestamp({
            format: 'YYYY-MM-DD HH:mm:ss'
        }),
        winston.format.errors({ stack: true }),
        winston.format.json()
    ),
    defaultMeta: { service: 'toktak-crawler-cjs' },
    transports: [
        // Console transport
        new winston.transports.Console({
            format: winston.format.combine(
                winston.format.colorize(),
                winston.format.simple(),
                winston.format.printf(({ timestamp, level, message, ...meta }) => {
                    return `${timestamp} [${level}]: ${message} ${Object.keys(meta).length ? JSON.stringify(meta, null, 2) : ''}`;
                })
            )
        }),

        // File transport for errors
        new winston.transports.File({
            filename: path.join(process.cwd(), 'logs', 'error-cjs.log'),
            level: 'error',
            maxsize: 5242880, // 5MB
            maxFiles: 5
        }),

        // File transport for all logs
        new winston.transports.File({
            filename: path.join(process.cwd(), 'logs', 'combined-cjs.log'),
            maxsize: 5242880, // 5MB
            maxFiles: 5
        })
    ]
};

// Create logger instance
const logger = winston.createLogger(loggerConfig);

// Add colors for custom levels
winston.addColors({
    error: 'red',
    warn: 'yellow',
    info: 'green',
    debug: 'blue'
});

// Helper methods
/**
 * Ghi log chuẩn hóa cho toàn bộ hệ thống
 * @param {Object} params
 * @param {'info'|'error'|'warn'|'debug'} params.level
 * @param {string} params.message
 * @param {string} params.service
 * @param {string} params.processId
 * @param {string} [params.action]
 * @param {Object} [params.details]
 * @param {Object} [params.error]
 * @param {string} [params.jobType]
 * @param {string} [params.userId]
 * @param {string} [params.parentProcessId]
 */
logger.logEvent = function({
    level = 'info',
    message = '',
    service = 'toktak-crawler-cjs',
    processId = null,
    action = null,
    details = null,
    error = null,
    jobType = null,
    userId = null,
    parentProcessId = null
}) {
    const logObj = {
        timestamp: new Date().toISOString(),
        level,
        service,
        processId,
        action,
        message,
        details,
        error,
        jobType,
        userId,
        parentProcessId
    };
    // Xóa các trường null để log gọn hơn
    Object.keys(logObj).forEach(key => {
        if (logObj[key] === null) delete logObj[key];
    });
    this.log(level, logObj);
};

// Các hàm helper cũ vẫn giữ lại nếu cần
logger.logWithContext = function (level, message, context = {}) {
    this.log(level, message, context);
};

logger.errorWithStack = function (message, error) {
    this.error(message, {
        error: error.message,
        stack: error.stack,
        timestamp: new Date().toISOString()
    });
};

logger.debugRequest = function (url, options = {}) {
    this.debug('HTTP Request', {
        url,
        method: options.method || 'GET',
        headers: options.headers || {},
        timestamp: new Date().toISOString()
    });
};

logger.debugResponse = function (url, statusCode, contentLength = 0) {
    this.debug('HTTP Response', {
        url,
        statusCode,
        contentLength,
        timestamp: new Date().toISOString()
    });
};

// Export logger
module.exports = logger; 