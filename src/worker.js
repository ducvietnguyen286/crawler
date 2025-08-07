import cluster from 'cluster';
import os from 'os';

import config from '../config/config.js';
import logger from './utils/loggerCJS.cjs';
import CrawlerService from './services/CrawlerService.js';
import browserPoolManager from './services/BrowserPoolManager.js';
import ProxyManager from './services/ProxyManager.js';

class WorkerCrawler {
    constructor() {
        this.crawlerService = new CrawlerService();
        this.browserPoolManager = browserPoolManager;
        this.proxyManager = new ProxyManager();
        this.isRunning = false;
        this.activeJobs = 0;
        this.processedJobs = 0;
        this.failedJobs = 0;
        this.startTime = new Date();
        this.browser = null; // Browser instance
        this.browserId = null; // Browser ID for tracking
    }

    /**
     * Initialize the worker
     */
    async initialize() {
        try {
            await this.crawlerService.initialize();
            await this.initializeWorkerBrowser();
            this.isRunning = true;
            logger.info(`Worker crawler initialized successfully (PID: ${process.pid})`);
        } catch (error) {
            logger.error('Failed to initialize worker crawler:', error);
            throw error;
        }
    }

    /**
     * Initialize single browser instance for this worker
     */
    async initializeWorkerBrowser() {
        logger.info(`Pre-initializing browser instance for worker ${process.pid}...`);

        try {
            // Get available proxies
            const availableProxies = this.proxyManager.getAvailableProxiesByCountry(["KR", "JP", "VN"], ["brightdata-proxy"]);
            if (availableProxies.length === 0) {
                throw new Error('No available proxies');
            }

            const proxy = this.proxyManager.selectProxy(availableProxies);
            if (!proxy) {
                throw new Error('No suitable proxy found');
            }
            // Create browser instance without fixed proxy - proxy will be chosen per tab
            const { browser, browserId } = await this.browserPoolManager.getBrowser(proxy);
            this.browser = browser;
            this.browserId = browserId;

            logger.info(`Worker ${process.pid} initialized with browser ${browserId} (proxy will be chosen per tab)`);
        } catch (error) {
            logger.error(`Failed to initialize browser for worker ${process.pid}:`, error);
            throw error;
        }
    }

    /**
     * Start processing jobs
     */
    async start() {
        logger.info(`Starting worker crawler process ${process.pid} with single browser instance`);

        // Start the main processing loop
        await this.processJobs();
    }

    /**
     * Main job processing loop
     */
    async processJobs() {
        logger.info(`Worker process ${process.pid} started and waiting for jobs...`);

        // Check if browser is initialized
        if (!this.browser) {
            logger.error(`Worker ${process.pid} has no browser assigned`);
            return;
        }

        while (this.isRunning) {
            try {
                // Check if we can process more jobs (limit to 1 concurrent job per worker)
                if (this.activeJobs >= 1) {
                    await this.delay(1000);
                    continue;
                }

                // Get job from queue (blocking with timeout)
                const job = await this.crawlerService.redisService.getJobFromQueue(5);

                if (!job) {
                    // No job available, browser stays in standby
                    continue;
                }

                this.activeJobs++;
                logger.logEvent({
                    level: 'info',
                    service: 'WorkerCrawler',
                    processId: job.request_id,
                    action: 'job_processing',
                    message: `Worker ${process.pid} processing job`,
                    details: { jobId: job.request_id, browserId: this.browserId }
                });

                // Process job using pre-initialized browser
                const result = await this.processJob(job);

                if (result.success) {
                    this.processedJobs++;
                    logger.logEvent({
                        level: 'info',
                        service: 'WorkerCrawler',
                        processId: job.request_id,
                        action: 'job_completed',
                        message: `Worker ${process.pid} completed job`,
                        details: { jobId: job.request_id, browserId: this.browserId }
                    });
                } else {
                    this.failedJobs++;
                    logger.logEvent({
                        level: 'error',
                        service: 'WorkerCrawler',
                        processId: job.request_id,
                        action: 'job_failed',
                        message: `Worker ${process.pid} failed job`,
                        details: { jobId: job.request_id, error: result.error, browserId: this.browserId }
                    });
                    // If browser failed, try to reinitialize
                    if (result.browserError) {
                        await this.reinitializeBrowser();
                    }
                }

                this.activeJobs--;

                // Log statistics periodically
                if ((this.processedJobs + this.failedJobs) % 10 === 0) {
                    this.logStatistics();
                }

            } catch (error) {
                logger.logEvent({
                    level: 'error',
                    service: 'WorkerCrawler',
                    action: 'worker_error',
                    message: `Worker process ${process.pid} error`,
                    error: { message: error.message, stack: error.stack }
                });
                this.activeJobs--;
                await this.delay(5000); // Wait before retrying
            }
        }

        logger.info(`Worker process ${process.pid} stopped`);
    }

    /**
     * Reinitialize browser for this worker
     */
    async reinitializeBrowser() {
        try {
            logger.info(`Reinitializing browser for worker ${process.pid}...`);

            // Close old browser if exists
            if (this.browser && this.browser.isConnected()) {
                try {
                    await this.browser.close();
                } catch (error) {
                    logger.error(`Failed to close old browser for worker ${process.pid}:`, error);
                }
            }

            // Create new browser without fixed proxy
            const { browser, browserId } = await this.browserPoolManager.getBrowser(null);
            this.browser = browser;
            this.browserId = browserId;

            logger.info(`Worker ${process.pid} browser reinitialized successfully (${browserId})`);
        } catch (error) {
            logger.error(`Failed to reinitialize browser for worker ${process.pid}:`, error);
        }
    }

    /**
     * Process a single job
     * @param {Object} job - Job data
     * @returns {Promise<Object>} Processing result
     */
    async processJob(job) {
        try {
            // Use the pre-initialized browser to process the job
            const result = await this.processJobWithBrowser(job);

            if (result.success) {
                return {
                    success: true,
                    data: result.data
                };
            } else {
                return {
                    success: false,
                    error: result.error,
                    browserError: result.browserError
                };
            }
        } catch (error) {
            logger.logEvent({
                level: 'error',
                service: 'WorkerCrawler',
                processId: job.request_id,
                action: 'job_processing_error',
                message: `Job processing error in worker ${process.pid}`,
                error: { message: error.message, stack: error.stack }
            });
            return {
                success: false,
                error: error.message,
                browserError: error.message.includes('browser') || error.message.includes('page')
            };
        }
    }

    /**
     * Process job using pre-initialized browser
     * @param {Object} job - Job data
     * @returns {Promise<Object>} Processing result
     */
    async processJobWithBrowser(job) {
        try {
            if (!this.browser || !this.browser.isConnected()) {
                await this.reinitializeBrowser();
            }

            const result = await this.crawlerService.processQueuedJobWithBrowser(job);
            return result;
        } catch (error) {
            // Check for Runtime.callFunctionOn timeout
            if (error.message.includes('Runtime.callFunctionOn timed out')) {
                logger.warn(`Runtime.callFunctionOn timeout detected, recreating browser...`);

                // Get current proxy from job or use null
                const proxy = job.proxy || null;

                // Recreate browser
                const { browser, browserId } = await this.browserPoolManager.handleRuntimeError(proxy);

                // Update worker's browser
                this.browser = browser;
                this.browserId = browserId;

                // Retry job with new browser
                logger.info(`Retrying job with new browser ${browserId}`);
                const result = await this.crawlerService.processQueuedJobWithBrowser(job);
                return result;
            }

            throw error;
        }
    }

    /**
     * Log worker statistics
     */
    logStatistics() {
        const uptime = new Date() - this.startTime;
        const uptimeMinutes = Math.floor(uptime / 60000);
        const browserConnected = this.browser?.isConnected() || false;

        logger.info(`Worker ${process.pid} Statistics:`, {
            processedJobs: this.processedJobs,
            failedJobs: this.failedJobs,
            activeJobs: this.activeJobs,
            browserConnected: browserConnected,
            browserId: this.browserId,
            uptimeMinutes: uptimeMinutes,
            successRate: this.processedJobs / (this.processedJobs + this.failedJobs) * 100 || 0
        });
    }

    /**
     * Stop the worker
     */
    async stop() {
        logger.info(`Stopping worker crawler ${process.pid}...`);
        this.isRunning = false;

        // Wait for active jobs to complete
        while (this.activeJobs > 0) {
            logger.info(`Waiting for ${this.activeJobs} active jobs to complete...`);
            await this.delay(1000);
        }

        // Close browser instance
        if (this.browser && this.browser.isConnected()) {
            try {
                await this.browser.close();
                logger.info(`Closed browser ${this.browserId} for worker ${process.pid}`);
            } catch (error) {
                logger.error(`Failed to close browser for worker ${process.pid}:`, error);
            }
        }

        this.browser = null;
        this.browserId = null;

        await this.crawlerService.cleanup();
        logger.info(`Worker crawler ${process.pid} stopped`);
    }

    /**
     * Delay helper function
     * @param {number} ms - Milliseconds to delay
     */
    delay(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }
}

/**
 * Graceful shutdown handlers
 */
async function gracefulShutdown(signal) {
    logger.info(`${signal} received, shutting down gracefully...`);

    if (global.workerCrawler) {
        await global.workerCrawler.stop();
    }

    process.exit(0);
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

/**
 * Start the worker
 */
async function startWorker() {
    try {
        const worker = new WorkerCrawler();
        global.workerCrawler = worker;

        await worker.initialize();
        await worker.start();
    } catch (error) {
        logger.error('Failed to start worker:', error);
        process.exit(1);
    }
}

// Check if running in cluster mode
if (cluster.isMaster) {
    const numCPUs = os.cpus().length;
    const workerThreads = config.worker.threads || 3;
    const numWorkers = Math.min(numCPUs * workerThreads); // Scale up workers since each only has 1 browser

    logger.info(`Master process ${process.pid} is running`);
    logger.info(`Starting ${numWorkers} worker processes (each with 1 browser instance)`);

    // Fork workers
    for (let i = 0; i < 4; i++) {
        cluster.fork();
    }

    cluster.on('exit', (worker, code, signal) => {
        logger.warn(`Worker ${worker.process.pid} died with code ${code} and signal ${signal}`);
        logger.info('Starting a new worker');
        cluster.fork();
    });

    // Graceful shutdown for master
    process.on('SIGTERM', () => {
        logger.info('Master received SIGTERM, shutting down workers...');
        for (const id in cluster.workers) {
            cluster.workers[id].kill();
        }
    });

    process.on('SIGINT', () => {
        logger.info('Master received SIGINT, shutting down workers...');
        for (const id in cluster.workers) {
            cluster.workers[id].kill();
        }
    });
} else {
    // Worker process
    logger.info(`Worker process ${process.pid} starting...`);
    startWorker();
}

export default WorkerCrawler; 