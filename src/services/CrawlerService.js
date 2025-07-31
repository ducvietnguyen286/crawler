import ProxyManager from './ProxyManager.js';
import StrategyFactory from '../strategies/StrategyFactory.js';
import RedisService from './RedisService.js';
import LoggingService from './LoggingService.js';
import LogObject from '../utils/LogObject.js';
import browserPoolManager from './BrowserPoolManager.js';
import config from '../../config/config.js';
import logger from '../utils/logger.js';

class CrawlerService {
    constructor() {
        this.proxyManager = new ProxyManager();
        this.strategyFactory = new StrategyFactory();
        this.redisService = new RedisService();
        this.loggingService = new LoggingService();
        this.maxRetries = config.worker.maxRetries;
        this.retryDelay = config.worker.retryDelay;
    }

    /**
     * Initialize the crawler service
     */
    async initialize() {
        try {
            await this.redisService.connect();
            logger.info('CrawlerService initialized successfully');
        } catch (error) {
            logger.error('Failed to initialize CrawlerService:', error);
            throw error;
        }
    }

    /**
     * Main crawling method (HTTP retry is handled internally by strategy)
     * @param {string} requestId - Request ID
     * @param {string} url - URL to crawl
     * @returns {Promise<Object>} Crawling result
     */
    async crawl(requestId, url) {
        const logObject = new LogObject(requestId, url);
        const proxyManager = new ProxyManager();

        try {
            // Set initial status
            await this.redisService.setJobStatus(requestId, 'in_progress');
            logObject.addStep('job_started', { requestId, url });

            // Get appropriate strategy
            const availableProxies = proxyManager.getAvailableProxiesByCountry(["KR", "JP", "VN"]);
            const strategy = this.strategyFactory.getStrategy(url, proxyManager, availableProxies);
            if (!strategy) {
                throw new Error(`No strategy found for URL: ${url}`);
            }

            logObject.addStep('strategy_selected', { strategy: strategy.domain });

            // Perform crawling (strategy handles HTTP retry internally)
            const result = await strategy.crawl(url, logObject);

            if (result.success) {
                // Success
                await this.redisService.setJobStatus(requestId, 'completed', { data: result.data });
                await this.redisService.storeResult(requestId, result.data);

                logObject.complete('success', result.data);
                this.loggingService.sendLogAsync(logObject);

                return {
                    success: true,
                    data: result.data,
                    status: 'completed'
                };
            } else {
                // Mark proxy as failed if it was a proxy issue
                // this.proxyManager.markProxyAsFailed(proxy.id);

                // Crawling failed - add to queue for potential worker processing
                logObject.addStep('crawl_failed', { error: result.error });

                const queueJob = {
                    request_id: requestId,
                    url: url,
                    home_url: strategy.getHomeUrl(),
                    retries: 0, // Worker will handle separately
                    timestamp: new Date()
                };

                this.redisService.addJobToQueue(queueJob);
                await this.redisService.setJobStatus(requestId, 'queued');

                logObject.complete('queued', { error: result.error });
                this.loggingService.sendLogAsync(logObject);

                return {
                    success: false,
                    status: 'queued',
                    error: result.error
                };
            }

        } catch (error) {
            logger.error('Crawling failed:', error);

            await this.redisService.setJobStatus(requestId, 'failed', { error: error.message });

            logObject.error({ error: error.message, stack: error.stack });
            this.loggingService.sendLogAsync(logObject);

            return {
                success: false,
                status: 'error',
                error: error.message
            };
        }
    }

    /**
     * Get job status
     * @param {string} requestId - Request ID
     * @returns {Promise<Object>} Job status
     */
    async getJobStatus(requestId) {
        try {
            const status = await this.redisService.getJobStatus(requestId);
            if (!status) {
                return { status: 'not_found' };
            }

            const result = await this.redisService.getResult(requestId);
            return {
                ...status,
                data: result
            };
        } catch (error) {
            logger.error('Failed to get job status:', error);
            return { status: 'error', error: error.message };
        }
    }

    /**
     * Process queued job from Redis (for browser-only crawling with intelligent proxy routing)
     * @param {Object} job - Job data from queue
     * @returns {Promise<Object>} Processing result
     */
    async processQueuedJobWithBrowser(job) {
        const { request_id, url, home_url } = job;
        const logObject = new LogObject(request_id, url);

        // KHAI BÁO externalProxyIp Ở ĐÂY, ĐỂ NÓ CÓ PHẠM VI TRÊN TOÀN BỘ HÀM
        let externalProxyIp = 'unknown'; // Đảm bảo dòng này CÓ MẶT ở đây

        try {
            logObject.addStep('queued_job_started', { requestId: request_id, url, home_url });

            // Update status
            await this.redisService.setJobStatus(request_id, 'in_progress');

            // Get strategy
            const strategy = this.strategyFactory.getStrategy(url);
            if (!strategy) {
                throw new Error(`No strategy found for URL: ${url}`);
            }

            logObject.addStep('strategy_selected', { strategy: strategy.domain });

            // Get available proxies
            const availableProxies = this.proxyManager.getAvailableProxiesByCountry(["KR", "JP", "VN"], ["brightdata-proxy"]);
            if (availableProxies.length === 0) {
                throw new Error('No available proxies');
            }

            // Use ProxyManager intelligent routing to select best proxy for this request
            const proxy = this.proxyManager.selectProxyForRequest(availableProxies, url);
            if (!proxy) {
                throw new Error('No suitable proxy found');
            }

            logObject.addStep('proxy_selected', {
                proxyId: proxy.id,
                country: proxy.country,
                host: `${proxy.host}:${proxy.port}`,
                selectionMethod: 'intelligent_routing'
            });

            try {
                // Perform browser-only crawling with selected proxy
                const result = await strategy.crawlWithBrowserOnly(url, proxy, logObject);
                logger.info(`DEBUG_CRWSRVC: Result from crawlWithBrowserOnly for ${request_id}: success=${result.success}, externalProxyIp=${result.externalProxyIp}`);
                // --- ĐIỀU CHỈNH CHỦ YẾU TẠI ĐÂY ---
                // GÁN GIÁ TRỊ externalProxyIp TỪ KẾT QUẢ CỦA crawlWithBrowserOnly
                externalProxyIp = result.externalProxyIp || 'unknown'; 
                // --- KẾT THÚC ĐIỀU CHỈNH ---

                if (result.success) {
                    // Record proxy success
                    this.proxyManager.recordProxySuccess(proxy);

                    const entryData = {
                        status: "working",
                        requestId: request_id,
                        url: url,
                        domain: strategy.domain,
                        proxyId: proxy.id,
                        proxyHost: proxy.host,
                        proxyPort: proxy.port,
                        externalProxyIp: externalProxyIp, // Dòng này giờ sẽ dùng giá trị đúng
                        timestamp: new Date().toISOString(),
                        productDataSummary: result.data ? { name: result.data.name, price: result.data.price } : null
                    };
                    logger.info(`DEBUG_CRWSRVC: Preparing WORKING entry for ${request_id}. IP at this point: ${externalProxyIp}`);
                    await this.redisService.logProxyPerformance(entryData);

                    // Success
                    await this.redisService.setJobStatus(request_id, 'completed', { data: result.data });
                    await this.redisService.storeResult(request_id, result.data);

                    logObject.complete('success', result.data);
                    this.loggingService.sendLogAsync(logObject);

                    return {
                        success: true,
                        data: result.data
                    };
                } else {
                    // Record proxy failure
                    this.proxyManager.recordProxyFailure(proxy, result.error);

                    const entryData = {
                        status: "banned",
                        requestId: request_id,
                        url: url,
                        domain: strategy.domain,
                        proxyId: proxy.id,
                        proxyHost: proxy.host,
                        proxyPort: proxy.port,
                        externalProxyIp: externalProxyIp, // Dòng này giờ sẽ dùng giá trị đúng
                        timestamp: new Date().toISOString(),
                        error: result.error
                    };
                    logger.info(`DEBUG_CRWSRVC: Preparing BANNED entry for ${request_id}. IP at this point: ${externalProxyIp}`);
                    await this.redisService.logProxyPerformance(entryData);

                    // Browser crawl failed - mark as failed
                    await this.redisService.setJobStatus(request_id, 'failed', { error: result.error });

                    logObject.error({ error: result.error });
                    this.loggingService.sendLogAsync(logObject);

                    return {
                        success: false,
                        error: result.error
                    };
                }
            } catch (error) {
                // Check if it's a Runtime.callFunctionOn error
                if (error.message.includes('Runtime.callFunctionOn timed out')) {
                    // Add proxy info to error for worker to use
                    error.proxy = proxy;
                    throw error; // Re-throw to let worker handle it
                }

                // For other errors, record proxy failure and return error result
                this.proxyManager.recordProxyFailure(proxy, error.message); // proxy object is available here

                const entryData = {
                    status: "banned", // Cũng coi là banned nếu có lỗi khác
                    requestId: request_id,
                    url: url,
                    domain: strategy.domain,
                    proxyId: proxy.id,
                    proxyHost: proxy.host,
                    proxyPort: proxy.port,
                    externalProxyIp: externalProxyIp, // Dòng này giờ sẽ dùng giá trị đúng (hoặc 'unknown' nếu không lấy được)
                    timestamp: new Date().toISOString(),
                    error: error.message
                };
                logger.info(`DEBUG_CRWSRVC: Preparing BANNED entry (catch block) for ${request_id}. IP at this point: ${externalProxyIp}`);
                await this.redisService.logProxyPerformance(entryData);

                // Mark as failed
                await this.redisService.setJobStatus(request_id, 'failed', { error: error.message });

                logObject.error({ error: error.message });
                this.loggingService.sendLogAsync(logObject);

                return {
                    success: false,
                    error: error.message
                };
            }

        } catch (error) { // KHỐI CATCH CẤP CAO NHẤT CỦA processQueuedJobWithBrowser
            // If it's Runtime.callFunctionOn error, let it propagate up
            if (error.message.includes('Runtime.callFunctionOn timed out')) {
                throw error;
            }

            logger.error('Failed to process queued job with browser:', error);

            // If we have a selected proxy, record the failure
            if (error.proxy) {
                this.proxyManager.recordProxyFailure(error.proxy, error.message);
            } else if (proxy) {
                this.proxyManager.recordProxyFailure(proxy, error.message);
            }
            const domainName = strategy ? strategy.domain : 'unknown_domain';
            const entryData = {
                status: "banned",
                requestId: request_id,
                url: url,
                domain: domainName , // Đảm bảo 'strategy' được định nghĩa ở đây, nếu không sẽ gây lỗi
                proxyId: proxy ? proxy.id : 'unknown',
                proxyHost: proxy ? proxy.host : 'unknown',
                proxyPort: proxy ? proxy.port : 'unknown',
                externalProxyIp: externalProxyIp, // Dòng này giờ sẽ dùng giá trị đúng (hoặc 'unknown')
                timestamp: new Date().toISOString(),
                error: error.message
            };
            logger.info(`DEBUG_CRWSRVC: Preparing BANNED entry (top-level catch) for ${request_id}. IP at this point: ${externalProxyIp}`);
            await this.redisService.logProxyPerformance(entryData);

            // Mark as failed
            await this.redisService.setJobStatus(request_id, 'failed', { error: error.message });

            logObject.error({ error: error.message });
            this.loggingService.sendLogAsync(logObject);

            return {
                success: false,
                error: error.message
            };
        }
    }

    /**
     * Process queued job from Redis (legacy - HTTP + Browser fallback)
     * @param {Object} job - Job data from queue
     * @returns {Promise<Object>} Processing result
     */
    async processQueuedJob(job) {
        const { request_id, url, home_url } = job;
        const logObject = new LogObject(request_id, url);

        try {
            logObject.addStep('queued_job_started', { requestId: request_id, url, home_url });

            // Update status
            await this.redisService.setJobStatus(request_id, 'in_progress');

            // Get strategy
            const strategy = this.strategyFactory.getStrategy(url);
            if (!strategy) {
                throw new Error(`No strategy found for URL: ${url}`);
            }

            logObject.addStep('strategy_selected', { strategy: strategy.domain });

            const proxyAvailable = this.proxyManager.getAvailableProxies(["brightdata-proxy"]);
            if (proxyAvailable.length === 0) {
                throw new Error('No proxy available for worker');
            }

            // Select proxy
            const proxy = this.proxyManager.selectProxy(proxyAvailable);
            if (!proxy) {
                throw new Error('No available proxies');
            }

            logObject.addStep('proxy_selected', { proxyId: proxy.id, country: proxy.country });

            // Perform crawling (HTTP only now)
            const result = await strategy.crawl(url, proxy, logObject);

            if (result.success) {
                // Success
                await this.redisService.setJobStatus(request_id, 'completed', { data: result.data });
                await this.redisService.storeResult(request_id, result.data);

                logObject.complete('success', result.data);
                this.loggingService.sendLogAsync(logObject);

                return {
                    success: true,
                    data: result.data
                };
            } else {
                // Mark proxy as failed
                this.proxyManager.markProxyAsFailed(proxy.id);

                await this.redisService.setJobStatus(request_id, 'failed', { error: result.error });

                logObject.error({ error: result.error });
                this.loggingService.sendLogAsync(logObject);

                return {
                    success: false,
                    error: result.error
                };
            }
        } catch (error) {
            logger.error('Failed to process queued job:', error);

            await this.redisService.setJobStatus(request_id, 'failed', { error: error.message });

            logObject.error({ error: error.message });
            this.loggingService.sendLogAsync(logObject);

            return {
                success: false,
                error: error.message
            };
        }
    }

    /**
     * Get crawler service statistics including proxy routing stats
     * @returns {Object} Service statistics
     */
    async getStats() {
        try {
            const proxyStats = this.proxyManager.getProxyStats();
            const browserStats = await browserPoolManager.healthCheck();

            return {
                proxyManagement: proxyStats,
                browserPool: browserStats,
                timestamp: new Date().toISOString()
            };
        } catch (error) {
            logger.error('Failed to get crawler service stats:', error);
            return {
                error: error.message,
                timestamp: new Date().toISOString()
            };
        }
    }

    /**
     * Reset proxy routing statistics
     */
    resetProxyStats() {
        this.proxyManager.resetIntelligentRoutingStats();
        this.proxyManager.resetProxyFailures();
        logger.info('Proxy statistics reset');
    }

    /**
     * Health check
     * @returns {Object} Health status
     */
    async healthCheck() {
        try {
            const redisHealth = await this.redisService.healthCheck();
            const loggingHealth = await this.loggingService.healthCheck();
            const browserPoolHealth = await browserPoolManager.healthCheck();

            return {
                redis: redisHealth,
                logging: loggingHealth,
                browserPool: browserPoolHealth,
                proxies: this.proxyManager.getProxyStats(),
                overall: redisHealth && loggingHealth && browserPoolHealth.healthy
            };
        } catch (error) {
            logger.error('Health check failed:', error);
            return {
                redis: false,
                logging: false,
                browserPool: null,
                proxies: null,
                overall: false,
                error: error.message
            };
        }
    }

    /**
     * Cleanup service
     */
    async cleanup() {
        try {
            await this.redisService.disconnect();
            logger.info('CrawlerService cleanup completed');
        } catch (error) {
            logger.error('CrawlerService cleanup failed:', error);
        }
    }

    /**
     * Delay helper function
     * @param {number} ms - Milliseconds to delay
     */
    delay(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    /**
     * Cancel job by request_id
     * @param {string} requestId - Request ID to cancel
     * @returns {Promise<Object>} Cancel result
     */
    async cancelJob(requestId) {
        try {
            const result = await this.redisService.cancelJob(requestId);

            if (result.success) {
                logger.info(`Job ${requestId} cancelled successfully`);
            } else {
                logger.warn(`Failed to cancel job ${requestId}: ${result.error}`);
            }

            return result;
        } catch (error) {
            logger.error('Failed to cancel job:', error);
            return {
                success: false,
                error: error.message,
                status: 'error'
            };
        }
    }
}

export default CrawlerService; 