import puppeteer from 'puppeteer-extra';
import StealthPlugin from 'puppeteer-extra-plugin-stealth';
import logger from '../utils/logger.js';
import config from '../../config/config.js';

// Add stealth plugin
puppeteer.use(StealthPlugin());

class BrowserPoolManager {
    constructor() {
        this.browsers = new Map(); // Map of browser instances by proxy
        this.maxBrowsersPerProxy = 2;
        this.maxTabsPerBrowser = 3;
        this.browserTabs = new Map(); // Track tabs per browser
        this.isShuttingDown = false;
    }

    /**
     * Get or create a browser instance for a proxy
     * @param {Object} proxy - Proxy configuration
     * @returns {Promise<Object>} Browser instance
     */
    async getBrowser(proxy) {
        const proxyKey = proxy ? `${proxy.host}:${proxy.port}` : 'no-proxy';

        if (this.browsers.has(proxyKey)) {
            const browser = this.browsers.get(proxyKey);

            // Check if browser is still connected
            if (browser.isConnected()) {
                return browser;
            } else {
                // Remove dead browser
                this.browsers.delete(proxyKey);
                this.browserTabs.delete(proxyKey);
            }
        }

        // Create new browser
        const browser = await this.createBrowser(proxy);
        this.browsers.set(proxyKey, browser);
        this.browserTabs.set(proxyKey, new Set());

        logger.info(`Created new browser for proxy: ${proxyKey}`);
        return browser;
    }

    /**
     * Create a new browser instance
     * @param {Object} proxy - Proxy configuration
     * @returns {Promise<Object>} Browser instance
     */
    async createBrowser(proxy) {
        const browserOptions = {
            headless: config.puppeteer.headless, // Now supports 'new' headless mode
            args: [
                '--no-sandbox',
                '--disable-setuid-sandbox',
                '--disable-dev-shm-usage',
                '--disable-accelerated-2d-canvas',
                '--no-first-run',
                '--no-zygote',
                '--disable-gpu',
                '--disable-extensions',
                '--disable-plugins',
                '--disable-images',
                '--disable-javascript-harmony-shipping',
                '--disable-background-timer-throttling',
                '--disable-renderer-backgrounding',
                // '--disable-backgrounding-occluded-windows',
                // '--disable-ipc-flooding-protection',
                // '--memory-pressure-off',
                // '--disable-web-security',
                // '--disable-features=VizDisplayCompositor'
            ]
        };

        if (proxy) {
            browserOptions.args.push(`--proxy-server=${proxy.host}:${proxy.port}`);
        }

        const browser = await puppeteer.launch(browserOptions);

        // Handle browser disconnection
        browser.on('disconnected', () => {
            const proxyKey = proxy ? `${proxy.host}:${proxy.port}` : 'no-proxy';
            this.browsers.delete(proxyKey);
            this.browserTabs.delete(proxyKey);
            logger.warn(`Browser disconnected for proxy: ${proxyKey}`);
        });

        return browser;
    }

    /**
     * Get a new tab from browser pool
     * @param {Object} proxy - Proxy configuration
     * @returns {Promise<Object>} Page instance
     */
    async getTab(proxy) {
        try {
            const browser = await this.getBrowser(proxy);
            const proxyKey = proxy ? `${proxy.host}:${proxy.port}` : 'no-proxy';

            const page = await browser.newPage();

            // Add tab to tracking
            if (!this.browserTabs.has(proxyKey)) {
                this.browserTabs.set(proxyKey, new Set());
            }
            this.browserTabs.get(proxyKey).add(page);

            // Configure page
            await this.configurePage(page, proxy);

            logger.debug(`Created new tab for proxy: ${proxyKey}`);
            return page;
        } catch (error) {
            logger.error('Failed to get tab:', error);
            throw error;
        }
    }

    /**
     * Configure page with proxy authentication and settings
     * @param {Object} page - Puppeteer page
     * @param {Object} proxy - Proxy configuration
     */
    async configurePage(page, proxy) {
        // Clear cookies and storage
        await page.deleteCookie(...(await page.cookies()));
        await page.evaluateOnNewDocument(() => {
            localStorage.clear();
            sessionStorage.clear();
        });

        // Set viewport
        await page.setViewport({
            width: config.puppeteer.viewport.width,
            height: config.puppeteer.viewport.height,
            deviceScaleFactor: 1,
            hasTouch: false,
            isLandscape: false,
            isMobile: false,
        });

        // Set proxy authentication if provided
        if (proxy && proxy.username && proxy.password) {
            await page.authenticate({
                username: proxy.username,
                password: proxy.password
            });
        }

        // Set extra headers
        await page.setExtraHTTPHeaders({
            'Accept-Language': 'ko-KR,ko;q=0.9,en;q=0.8',
            'Accept-Encoding': 'gzip, deflate, br',
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
            'Connection': 'keep-alive',
            'Upgrade-Insecure-Requests': '1'
        });

        // Set timeout
        page.setDefaultTimeout(config.puppeteer.timeout);
        page.setDefaultNavigationTimeout(config.puppeteer.timeout);
    }

    /**
     * Release a tab back to the pool
     * @param {Object} page - Page instance to release
     * @param {Object} proxy - Proxy configuration
     */
    async releaseTab(page, proxy) {
        try {
            const proxyKey = proxy ? `${proxy.host}:${proxy.port}` : 'no-proxy';

            // Remove from tracking
            if (this.browserTabs.has(proxyKey)) {
                this.browserTabs.get(proxyKey).delete(page);
            }

            // Close the tab
            if (!page.isClosed()) {
                await page.close();
            }

            logger.debug(`Released tab for proxy: ${proxyKey}`);
        } catch (error) {
            logger.error('Failed to release tab:', error);
        }
    }

    /**
     * Get pool statistics
     * @returns {Object} Pool statistics
     */
    getStats() {
        const stats = {
            totalBrowsers: this.browsers.size,
            browsers: {}
        };

        for (const [proxyKey, browser] of this.browsers) {
            const tabCount = this.browserTabs.get(proxyKey)?.size || 0;
            stats.browsers[proxyKey] = {
                connected: browser.isConnected(),
                tabCount: tabCount
            };
        }

        return stats;
    }

    /**
     * Clean up idle browsers
     */
    async cleanupIdleBrowsers() {
        if (this.isShuttingDown) return;

        for (const [proxyKey, browser] of this.browsers) {
            const tabCount = this.browserTabs.get(proxyKey)?.size || 0;

            if (tabCount === 0) {
                try {
                    await browser.close();
                    this.browsers.delete(proxyKey);
                    this.browserTabs.delete(proxyKey);
                    logger.info(`Closed idle browser for proxy: ${proxyKey}`);
                } catch (error) {
                    logger.error(`Failed to close idle browser for ${proxyKey}:`, error);
                }
            }
        }
    }

    /**
     * Shutdown all browsers
     */
    async shutdown() {
        this.isShuttingDown = true;
        logger.info('Shutting down browser pool...');

        // Close all tabs first
        for (const [proxyKey, tabs] of this.browserTabs) {
            for (const page of tabs) {
                try {
                    if (!page.isClosed()) {
                        await page.close();
                    }
                } catch (error) {
                    logger.error(`Failed to close tab for ${proxyKey}:`, error);
                }
            }
        }

        // Close all browsers
        for (const [proxyKey, browser] of this.browsers) {
            try {
                if (browser.isConnected()) {
                    await browser.close();
                }
            } catch (error) {
                logger.error(`Failed to close browser for ${proxyKey}:`, error);
            }
        }

        this.browsers.clear();
        this.browserTabs.clear();
        logger.info('Browser pool shutdown completed');
    }

    /**
     * Health check
     * @returns {Object} Health status
     */
    async healthCheck() {
        const stats = this.getStats();
        const healthyBrowsers = Object.values(stats.browsers).filter(b => b.connected).length;

        return {
            healthy: healthyBrowsers > 0 || stats.totalBrowsers === 0,
            totalBrowsers: stats.totalBrowsers,
            healthyBrowsers: healthyBrowsers,
            stats: stats
        };
    }
}

// Create singleton instance
const browserPoolManager = new BrowserPoolManager();

// Start cleanup interval
setInterval(() => {
    browserPoolManager.cleanupIdleBrowsers().catch(error => {
        logger.error('Browser cleanup failed:', error);
    });
}, 60000); // Clean every minute

export default browserPoolManager; 