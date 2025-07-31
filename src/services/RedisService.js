import redis from 'redis';
import config from '../../config/config.js';
import logger from '../utils/logger.js';

class RedisService {
    constructor() {
        this.client = null;
        this.isConnected = false;
        this.prefix = 'toktak_crawler';
    }

    /**
     * Initialize Redis connection
     */
    async connect() {
        try {
            this.client = redis.createClient({
                url: config.redis.url,
                database: 0
            });

            this.client.on('error', (err) => {
                logger.error('Redis Client Error:', err);
                this.isConnected = false;
            });

            this.client.on('connect', () => {
                logger.info('Redis Client Connected');
                this.isConnected = true;
            });

            this.client.on('disconnect', () => {
                logger.warn('Redis Client Disconnected');
                this.isConnected = false;
            });

            await this.client.connect();
            logger.info('Redis connection established');
            // --- BỔ SUNG CÁC DÒNG LOG NÀY ---
        try {
            const infoServer = await this.client.info('server'); // Lấy thông tin server
            const redisServerIdMatch = infoServer.match(/run_id:([a-zA-Z0-9]+)/);
            const redisServerId = redisServerIdMatch ? redisServerIdMatch[1] : 'unknown';
            logger.info(`DEBUG: Redis Server RUN ID (from Node.js): ${redisServerId}`);
        } catch (infoError) {
            logger.error(`DEBUG: Failed to get Redis Server Info (from Node.js): ${infoError.message}`);
        }
        // --- KẾT THÚC BỔ SUNG ---
            // --- BỔ SUNG CÁC DÒNG LOG NÀY ---
            logger.info(`DEBUG: Redis Client connected to URL: ${this.client.options.url}`);
            if (this.client.options.socket) {
                logger.info(`DEBUG: Redis Client connected to Host: ${this.client.options.socket.host}, Port: ${this.client.options.socket.port}`);
            } else if (this.client.options.legacyMode === true) {
                logger.info(`DEBUG: Redis Client is in legacy mode. URL: ${config.redis.url}`);
            }
            logger.info(`DEBUG: Redis Client using Database: ${this.client.options.database}`);
            // --- KẾT THÚC BỔ SUNG ---
        } catch (error) {
            logger.error('Failed to connect to Redis:', error);
            throw error;
        }
    }

    /**
     * Close Redis connection
     */
    async disconnect() {
        if (this.client) {
            await this.client.disconnect();
            this.isConnected = false;
            logger.info('Redis connection closed');
        }
    }

    /**
     * Set a key-value pair with optional TTL
     * @param {string} key - Redis key
     * @param {any} value - Value to store
     * @param {number} ttl - Time to live in seconds
     */
    async set(key, value, ttl = null) {
        try {
            const serializedValue = JSON.stringify(value);

            if (ttl) {
                await this.client.setEx(key, ttl, serializedValue);
            } else {
                await this.client.set(key, serializedValue);
            }

            logger.debug(`Redis SET: ${key}`);
        } catch (error) {
            logger.error(`Redis SET error for key ${key}:`, error);
            throw error;
        }
    }

    /**
     * Get a value by key
     * @param {string} key - Redis key
     * @returns {any} Parsed value or null if not found
     */
    async get(key) {
        try {
            const value = await this.client.get(key);
            if (value === null) {
                return null;
            }

            logger.debug(`Redis GET: ${key}`);
            return JSON.parse(value);
        } catch (error) {
            logger.error(`Redis GET error for key ${key}:`, error);
            throw error;
        }
    }

    /**
     * Delete a key
     * @param {string} key - Redis key
     * @returns {boolean} True if key was deleted
     */
    async del(key) {
        try {
            const result = await this.client.del(key);
            logger.debug(`Redis DEL: ${key}`);
            return result === 1;
        } catch (error) {
            logger.error(`Redis DEL error for key ${key}:`, error);
            throw error;
        }
    }

    /**
     * Check if a key exists
     * @param {string} key - Redis key
     * @returns {boolean} True if key exists
     */
    async exists(key) {
        try {
            const result = await this.client.exists(key);
            return result === 1;
        } catch (error) {
            logger.error(`Redis EXISTS error for key ${key}:`, error);
            throw error;
        }
    }

    /**
     * Push an item to the right of a list
     * @param {string} key - List key
     * @param {any} value - Value to push
     */
    async rpush(key, value) {
        try {
            const serializedValue = JSON.stringify(value);
            await this.client.rPush(key, serializedValue);
            logger.debug(`Redis RPUSH: ${key}`);
        } catch (error) {
            logger.error(`Redis RPUSH error for key ${key}:`, error);
            throw error;
        }
    }

    /**
     * Blocking pop from the left of a list
     * @param {string} key - List key
     * @param {number} timeout - Timeout in seconds
     * @returns {any} Parsed value or null if timeout
     */
    async blpop(key, timeout = 0) {
        try {
            const result = await this.client.blPop(key, timeout);
            if (result === null) {
                return null;
            }

            logger.debug(`Redis BLPOP: ${key}`);
            return JSON.parse(result.element);
        } catch (error) {
            logger.error(`Redis BLPOP error for key ${key}:`, error);
            throw error;
        }
    }

    /**
     * Get the length of a list
     * @param {string} key - List key
     * @returns {number} List length
     */
    async llen(key) {
        try {
            const length = await this.client.lLen(key);
            return length;
        } catch (error) {
            logger.error(`Redis LLEN error for key ${key}:`, error);
            throw error;
        }
    }

    /**
     * Set job status
     * @param {string} requestId - Request ID
     * @param {string} status - Job status
     * @param {Object} data - Additional data
     */
    async setJobStatus(requestId, status, data = {}) {
        const jobData = {
            status,
            timestamp: new Date(),
            ...data
        };

        await this.set(`${this.prefix}:job:${requestId}`, jobData, config.redis.ttl);
    }

    /**
     * Get job status
     * @param {string} requestId - Request ID
     * @returns {Object|null} Job status data or null if not found
     */
    async getJobStatus(requestId) {
        return await this.get(`${this.prefix}:job:${requestId}`);
    }

    /**
     * Store crawling result
     * @param {string} requestId - Request ID
     * @param {Object} result - Crawling result
     */
    async storeResult(requestId, result) {
        await this.set(`${this.prefix}:result:${requestId}`, result, config.redis.ttl);
    }

    /**
     * Get crawling result
     * @param {string} requestId - Request ID
     * @returns {Object|null} Crawling result or null if not found
     */
    async getResult(requestId) {
        return await this.get(`${this.prefix}:result:${requestId}`);
    }

    /**
     * Add job to queue
     * @param {Object} job - Job data
     */
    async addJobToQueue(job) {
        await this.rpush(`${this.prefix}:queue:${config.rabbitmq.queueName}`, job);
    }

    /**
     * Get job from queue (blocking)
     * @param {number} timeout - Timeout in seconds
     * @returns {Object|null} Job data or null if timeout
     */
    async getJobFromQueue(timeout = 0) {
        return await this.blpop(`${this.prefix}:queue:${config.rabbitmq.queueName}`, timeout);
    }

    /**
     * Get queue length
     * @returns {number} Queue length
     */
    async getQueueLength() {
        return await this.llen(`${this.prefix}:queue:${config.rabbitmq.queueName}`);
    }

    /**
     * Cancel/remove job from queue by request_id
     * @param {string} requestId - Request ID to cancel
     * @returns {Promise<Object>} Cancel result
     */
    async cancelJob(requestId) {
        try {
            // Get current job status
            const status = await this.getJobStatus(requestId);

            if (!status) {
                return {
                    success: false,
                    error: 'Job not found',
                    status: 'not_found'
                };
            }

            // Only cancel if job is queued
            if (status.status !== 'queued') {
                return {
                    success: false,
                    error: `Cannot cancel job with status: ${status.status}`,
                    status: status.status
                };
            }

            // Remove from queue
            const queueKey = `${this.prefix}:queue:${config.rabbitmq.queueName}`;
            const jobs = await this.client.lrange(queueKey, 0, -1);

            let removed = false;
            for (let i = 0; i < jobs.length; i++) {
                const job = JSON.parse(jobs[i]);
                if (job.request_id === requestId) {
                    // Remove this specific job from queue
                    await this.client.lrem(queueKey, 1, jobs[i]);
                    removed = true;
                    break;
                }
            }

            if (removed) {
                // Update job status to cancelled
                await this.setJobStatus(requestId, 'cancelled', {
                    cancelledAt: new Date().toISOString(),
                    reason: 'Cancelled by API call'
                });

                return {
                    success: true,
                    message: 'Job cancelled successfully',
                    status: 'cancelled'
                };
            } else {
                return {
                    success: false,
                    error: 'Job not found in queue',
                    status: 'not_in_queue'
                };
            }

        } catch (error) {
            logger.error('Failed to cancel job:', error);
            return {
                success: false,
                error: error.message,
                status: 'error'
            };
        }
    }

    /**
     * Health check
     * @returns {boolean} True if Redis is healthy
     */
    async healthCheck() {
        try {
            await this.client.ping();
            return true;
        } catch (error) {
            logger.error('Redis health check failed:', error);
            return false;
        }
    }

    /**
     * Log proxy performance (working or banned) to a dedicated Redis list.
     * @param {Object} data - Object containing proxy info, status, domain, and timestamp.
     */
    async logProxyPerformance(data) {
        try {
            const listKey = `${this.prefix}:proxy_timelife_log`;
            const serializedData = JSON.stringify(data);
            await this.client.rPush(listKey, serializedData);
            logger.info(`Redis RPUSH to timelife_log: ${listKey}`);
        } catch (error) {
            logger.error(`Redis RPUSH to timelife_log error:`, error);
            // Optionally, you might want to re-throw or handle differently if logging is critical
        }
    }
}

export default RedisService; 