import axios from 'axios';
import config from '../../config/config.js';
import logger from '../utils/logger.js';

class LoggingService {
    constructor() {
        this.serverUrl = config.logging.serverUrl;
        this.maxRetries = 3;
        this.retryDelay = 1000;
    }

    /**
     * Send log object to logging server
     * @param {Object} logObject - Log object to send
     */
    async sendLog(logObject) {
        try {
            const payload = {
                timestamp: new Date(),
                service: 'toktak-crawler',
                logData: logObject.getFullLog ? logObject.getFullLog() : logObject
            };

            const response = await axios.post(`${this.serverUrl}/api/logs`, payload, {
                headers: {
                    'Content-Type': 'application/json',
                    'x-api-key': config.logging.apiKey
                },
                timeout: 30000
            });

            if (response.status === 200) {
                logger.debug(`Log sent successfully for request ${payload.logData.requestId}`);
                return true;
            } else {
                throw new Error(`Logging server returned status ${response.status}`);
            }
        } catch (error) {
            logger.error(`Failed to send log: ${error.message}`);
            return false;
        }
    }

    /**
     * Send log object asynchronously (fire and forget)
     * @param {Object} logObject - Log object to send
     */
    sendLogAsync(logObject) {
        this.sendLog(logObject).catch(error => {
            logger.error('Async log send failed:', error);
        });
    }

    /**
     * Delay helper function
     * @param {number} ms - Milliseconds to delay
     */
    delay(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    /**
     * Send error log with additional context
     * @param {string} requestId - Request ID
     * @param {Error} error - Error object
     * @param {Object} context - Additional context
     */
    async sendErrorLog(requestId, error, context = {}) {
        const errorLog = {
            requestId,
            timestamp: new Date(),
            level: 'error',
            message: error.message,
            stack: error.stack,
            context
        };

        return this.sendLog(errorLog);
    }

    /**
     * Send success log
     * @param {string} requestId - Request ID
     * @param {Object} result - Success result
     * @param {Object} context - Additional context
     */
    async sendSuccessLog(requestId, result, context = {}) {
        const successLog = {
            requestId,
            timestamp: new Date(),
            level: 'info',
            message: 'Crawling completed successfully',
            result,
            context
        };

        return this.sendLog(successLog);
    }

    /**
     * Health check for logging server
     * @returns {boolean} True if logging server is healthy
     */
    async healthCheck() {
        try {
            const response = await axios.get(`${this.serverUrl}/health`, {
                timeout: 5000,
                headers: {
                    'x-api-key': config.logging.apiKey
                }
            });

            return response.status === 200;
        } catch (error) {
            logger.error('Logging server health check failed:', error.message);
            return false;
        }
    }
}

export default LoggingService; 