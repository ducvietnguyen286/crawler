import cluster from 'cluster';
import os from 'os';

import config from '../config/config.js';
import logger from './utils/logger.js';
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
        this.browser = null; // Single browser instance for this worker
        this.proxy = null; // Single proxy for this worker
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
            const proxyAvailable = this.proxyManager.getAvailableProxiesByCountry(["KR", "JP", "VN"], ["brightdata-proxy"]);
            if (proxyAvailable.length === 0) {
                throw new Error('No proxy available for worker');
            }

            // Assign a proxy to this worker
            const proxy = this.proxyManager.selectProxy(proxyAvailable);
            if (!proxy) {
                throw new Error('No proxy available for worker');
            }

            // Create browser instance for this worker
            const browser = await this.browserPoolManager.getBrowser(proxy);

            this.browser = browser;
            this.proxy = proxy;

            logger.info(`Worker ${process.pid} initialized with browser and proxy ${proxy.id}`);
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
        if (!this.browser || !this.proxy) {
            logger.error(`Worker ${process.pid} has no browser or proxy assigned`);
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
                logger.info(`Worker ${process.pid} processing job: ${job.request_id} (browser ready)`);

                // Process job using pre-initialized browser
                const result = await this.processJob(job, this.browser, this.proxy);

                if (result.success) {
                    this.processedJobs++;
                    logger.info(`Worker ${process.pid} completed job: ${job.request_id}`);
                } else {
                    this.failedJobs++;
                    logger.error(`Worker ${process.pid} failed job: ${job.request_id} - ${result.error}`);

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
                logger.error(`Worker process ${process.pid} error:`, error);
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
            if (this.browser) {
                try {
                    await this.browser.close();
                } catch (error) {
                    logger.error(`Failed to close old browser for worker ${process.pid}:`, error);
                }
            }

            const proxyAvailable = this.proxyManager.getAvailableProxiesByCountry(["KR", "JP", "VN"], ["brightdata-proxy"]);
            if (proxyAvailable.length === 0) {
                throw new Error('No proxy available for worker');
            }

            // Get new proxy
            const proxy = this.proxyManager.selectProxy(proxyAvailable);
            if (!proxy) {
                logger.warn(`No proxy available for worker ${process.pid} reinitializing`);
                return;
            }

            // Create new browser
            const browser = await this.browserPoolManager.getBrowser(proxy);

            this.browser = browser;
            this.proxy = proxy;

            logger.info(`Worker ${process.pid} browser reinitialized successfully`);
        } catch (error) {
            logger.error(`Failed to reinitialize browser for worker ${process.pid}:`, error);
        }
    }

    /**
     * Process a single job
     * @param {Object} job - Job data
     * @param {Object} browser - Pre-initialized browser instance
     * @param {Object} proxy - Proxy configuration
     * @returns {Promise<Object>} Processing result
     */
    async processJob(job, browser, proxy) {
        try {
            // Use the pre-initialized browser to process the job
            const result = await this.processJobWithBrowser(job, browser, proxy);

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
            logger.error(`Job processing error in worker ${process.pid}:`, error);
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
     * @param {Object} browser - Browser instance
     * @param {Object} proxy - Proxy configuration
     * @returns {Promise<Object>} Processing result
     */
    async processJobWithBrowser(job, browser, proxy) {
        const { request_id, url, home_url } = job;

        try {
            // Check if browser is still connected
            if (!browser.isConnected()) {
                logger.warn(`Browser disconnected for worker ${process.pid}, will reinitialize`);
                return {
                    success: false,
                    error: 'Browser disconnected',
                    browserError: true
                };
            }

            // Use the crawler service to process the job with browser-only crawling
            const result = await this.crawlerService.processQueuedJobWithBrowser(job, proxy);

            if (result.success) {
                logger.info(`Worker ${process.pid} successfully processed job ${request_id} using browser crawling`);
                return {
                    success: true,
                    data: result.data
                };
            } else {
                logger.error(`Worker ${process.pid} failed to process job ${request_id}: ${result.error}`);
                return {
                    success: false,
                    error: result.error
                };
            }
        } catch (error) {
            logger.error(`Worker ${process.pid} browser processing error:`, error);
            return {
                success: false,
                error: error.message,
                browserError: true
            };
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
            proxyId: this.proxy?.id,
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
        if (this.browser) {
            try {
                if (this.browser.isConnected()) {
                    await this.browser.close();
                    logger.info(`Closed browser for worker ${process.pid}`);
                }
            } catch (error) {
                logger.error(`Failed to close browser for worker ${process.pid}:`, error);
            }
        }

        this.browser = null;
        this.proxy = null;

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