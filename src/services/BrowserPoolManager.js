import puppeteer from 'puppeteer-extra';
import StealthPlugin from 'puppeteer-extra-plugin-stealth';
import UserPreferencesPlugin from 'puppeteer-extra-plugin-user-preferences';
import UserAgent from 'user-agents';
import logger from '../utils/logger.js';
import config from '../../config/config.js';

// Add stealth plugin to hide automation
puppeteer.use(StealthPlugin());

// Add user preferences plugin for more realistic behavior
puppeteer.use(UserPreferencesPlugin({
    userPrefs: {
        webkit: {
            webprefs: {
                default_encoding: "UTF-8"
            }
        }
    }
}));

class BrowserPoolManager {
    constructor() {
        this.browsers = new Map(); // Map of browser instances by proxy
        this.maxBrowsersPerProxy = 2;
        this.maxTabsPerBrowser = 3;
        this.browserTabs = new Map(); // Track tabs per browser
        this.isShuttingDown = false;
        this.userAgentGenerator = new UserAgent({ deviceCategory: 'desktop', platform: 'Win32' });
    }

    /**
     * Generate random viewport dimensions
     * @returns {Object} Viewport configuration
     */
    generateRandomViewport() {
        const commonViewports = [
            { width: 1920, height: 1080 },
            { width: 1366, height: 768 },
            { width: 1440, height: 900 },
            { width: 1536, height: 864 },
            { width: 1600, height: 900 },
            { width: 1280, height: 720 }
        ];

        const randomViewport = commonViewports[Math.floor(Math.random() * commonViewports.length)];

        // Add some variation
        randomViewport.width += Math.floor(Math.random() * 100) - 50;
        randomViewport.height += Math.floor(Math.random() * 100) - 50;

        return randomViewport;
    }

    /**
     * Get comprehensive Chrome arguments for stealth
     * @returns {Array} Chrome arguments
     */
    getStealthChromeArgs() {
        return [
            // Basic stealth arguments
            '--no-sandbox',
            '--disable-setuid-sandbox',
            '--disable-dev-shm-usage',
            '--disable-gpu',
            '--disable-web-security',
            '--ignore-certificate-errors',
            '--ignore-ssl-errors',
            '--disable-background-timer-throttling',

            // Advanced anti-detection arguments
            '--disable-blink-features=AutomationControlled',
            '--disable-features=VizDisplayCompositor',
            '--disable-automation',
            '--disable-plugins-discovery',
            '--disable-plugins',
            '--disable-sync',
            '--disable-translate',
            '--disable-default-apps',
            '--disable-extensions',
            '--disable-component-extensions-with-background-pages',
            '--disable-background-networking',
            '--disable-component-update',
            '--disable-client-side-phishing-detection',
            '--disable-hang-monitor',
            '--disable-popup-blocking',
            '--disable-prompt-on-repost',
            '--disable-domain-reliability',
            '--disable-features=TranslateUI',
            '--disable-features=BlinkGenPropertyTrees',
            '--disable-ipc-flooding-protection',
            '--disable-renderer-backgrounding',
            '--disable-backgrounding-occluded-windows',
            '--disable-field-trial-config',

            // Language and locale
            '--lang=ko-KR',
            '--accept-lang=ko-KR,ko;q=0.9,en;q=0.8',

            // Memory and performance
            '--memory-pressure-off',
            '--max_old_space_size=4096',

            // Additional stealth
            '--no-first-run',
            '--no-service-autorun',
            '--password-store=basic',
            '--use-mock-keychain',
            '--no-default-browser-check',
            '--disable-dev-tools',
            '--disable-canvas-aa',
            '--disable-2d-canvas-clip-aa',
            '--disable-gl-drawing-for-tests',
            '--disable-dev-profile'
        ];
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
        // Get comprehensive stealth Chrome arguments
        const stealthArgs = this.getStealthChromeArgs();

        // Generate random user agent
        const randomUserAgent = this.userAgentGenerator.random().toString();

        const browserOptions = {
            headless: config.puppeteer.headless,
            args: [...stealthArgs],
            ignoreDefaultArgs: ['--enable-automation'],
            ignoreHTTPSErrors: true,
            defaultViewport: null, // Use actual viewport
            // Additional options for stealth
            userDataDir: null // Don't persist user data
        };

        if (proxy) {
            try {
                // Validate proxy configuration
                if (!proxy.host || !proxy.port) {
                    throw new Error(`Invalid proxy configuration: host=${proxy.host}, port=${proxy.port}`);
                }

                // Ensure port is a valid number
                const port = parseInt(proxy.port, 10);
                if (isNaN(port) || port < 1 || port > 65535) {
                    throw new Error(`Invalid proxy port: ${proxy.port}`);
                }

                // Validate proxy host format
                if (typeof proxy.host !== 'string' || proxy.host.trim().length === 0) {
                    throw new Error(`Invalid proxy host: ${proxy.host}`);
                }

                const proxyHost = proxy.host.trim();

                // Add proxy configuration (without http:// prefix)
                browserOptions.args.push(`--proxy-server=${proxyHost}:${port}`);

                logger.info(`Setting up proxy: ${proxyHost}:${port}${proxy.username ? ` (user: ${proxy.username})` : ''}`);

            } catch (error) {
                logger.error(`Proxy configuration error: ${error.message}`);
                throw error;
            }
        }

        logger.debug('Browser options:', {
            headless: browserOptions.headless,
            argsCount: browserOptions.args.length,
            userAgent: randomUserAgent
        });

        const browser = await puppeteer.launch(browserOptions);

        // Hide webdriver property immediately after launch
        const pages = await browser.pages();
        if (pages.length > 0) {
            await this.hideWebDriverProperties(pages[0]);
        }

        // Handle browser disconnection
        browser.on('disconnected', () => {
            const proxyKey = proxy ? `${proxy.host}:${proxy.port}` : 'no-proxy';
            this.browsers.delete(proxyKey);
            this.browserTabs.delete(proxyKey);
            logger.warn(`Browser disconnected for proxy: ${proxyKey}`);
        });

        // Enhanced proxy connection testing
        if (proxy) {
            let testPage = null;
            try {
                testPage = await browser.newPage();

                // Apply stealth and proxy configuration
                await this.hideWebDriverProperties(testPage);
                await this.configurePage(testPage, proxy);

                logger.info(`Testing proxy connection: ${proxy.host}:${proxy.port} (${proxy.username})`);

                // Test with a lightweight endpoint that shows proxy IP
                const response = await testPage.goto('https://httpbin.org/ip', {
                    waitUntil: 'domcontentloaded',
                    timeout: 20000
                });

                if (response && response.ok()) {
                    // Try to get the IP from response to verify proxy is working
                    try {
                        const content = await testPage.content();
                        const ipMatch = content.match(/"origin":\s*"([^"]+)"/);
                        const proxyIP = ipMatch ? ipMatch[1] : 'unknown';

                        logger.info(`✅ Proxy connection successful: ${proxy.host}:${proxy.port}`);
                        logger.info(`🌍 Proxy IP: ${proxyIP}`);
                    } catch (parseError) {
                        logger.info(`✅ Proxy connection successful: ${proxy.host}:${proxy.port} (IP not parsed)`);
                    }
                } else {
                    const status = response ? response.status() : 'no response';
                    logger.warn(`❌ Proxy test returned status ${status} for: ${proxy.host}:${proxy.port}`);

                    if (response && response.status() === 407) {
                        logger.error(`❌ Proxy authentication failed during test`);
                        throw new Error(`Proxy authentication failed for ${proxy.host}:${proxy.port}`);
                    }
                }

                await testPage.close();
                testPage = null;

            } catch (error) {
                if (testPage) {
                    try {
                        await testPage.close();
                    } catch (closeError) {
                        logger.debug(`Error closing test page: ${closeError.message}`);
                    }
                }

                logger.error(`❌ Proxy connection test failed for ${proxy.host}:${proxy.port}: ${error.message}`);

                // If it's a 407 error, this is critical - proxy credentials are wrong
                if (error.message.includes('407') || error.message.includes('Proxy authentication failed')) {
                    logger.error(`❌ CRITICAL: Proxy authentication is invalid for ${proxy.id}`);
                    throw error; // Throw error for 407 to prevent using invalid proxy
                }

                // For other errors, log but don't throw - let actual crawling handle it
                logger.warn(`⚠️  Proxy test failed but will continue - error might be temporary`);
            }
        }

        return browser;
    }

    /**
     * Hide webdriver properties and add human-like properties
     * @param {Object} page - Puppeteer page instance
     */
    async hideWebDriverProperties(page) {
        // Remove webdriver property and other automation indicators
        await page.evaluateOnNewDocument(() => {
            // Remove webdriver property
            Object.defineProperty(navigator, 'webdriver', {
                get: () => undefined,
            });

            // Override the plugins property to use a fake value
            Object.defineProperty(navigator, 'plugins', {
                get: () => [1, 2, 3, 4, 5],  // fake plugins
            });

            // Override the languages property to use a fake value
            Object.defineProperty(navigator, 'languages', {
                get: () => ['ko-KR', 'ko', 'en-US', 'en'],
            });

            // Override the permissions query to return consistent results
            const originalQuery = window.navigator.permissions.query;
            window.navigator.permissions.query = (parameters) => (
                parameters.name === 'notifications' ?
                    Promise.resolve({ state: Cypress ? 'denied' : 'granted' }) :
                    originalQuery(parameters)
            );

            // Add realistic screen dimensions and color depth
            Object.defineProperty(screen, 'colorDepth', { get: () => 24 });
            Object.defineProperty(screen, 'pixelDepth', { get: () => 24 });

            // Mock chrome object for better compatibility
            if (!window.chrome) {
                window.chrome = {
                    runtime: {},
                    loadTimes: function () {
                        return {
                            connectionInfo: 'http/1.1',
                            finishDocumentLoadTime: Date.now() / 1000 - Math.random(),
                            finishLoadTime: Date.now() / 1000 - Math.random(),
                            firstPaintAfterLoadTime: 0,
                            firstPaintTime: Date.now() / 1000 - Math.random(),
                            navigationType: 'Other',
                            npnNegotiatedProtocol: 'unknown',
                            requestTime: Date.now() / 1000 - Math.random(),
                            startLoadTime: Date.now() / 1000 - Math.random(),
                            wasAlternateProtocolAvailable: false,
                            wasFetchedViaSpdy: false,
                            wasNpnNegotiated: false
                        };
                    },
                    csi: function () {
                        return {
                            pageT: Date.now() / 1000 - Math.random(),
                            startE: Date.now() / 1000 - Math.random(),
                            tran: Math.floor(Math.random() * 20)
                        };
                    }
                };
            }

            // Override toString methods
            window.chrome.loadTimes.toString = () => 'function loadTimes() { [native code] }';
            window.chrome.csi.toString = () => 'function csi() { [native code] }';

            // Mock WebGL vendor and renderer
            const getParameter = WebGLRenderingContext.getParameter;
            WebGLRenderingContext.prototype.getParameter = function (parameter) {
                if (parameter === 37445) {
                    return 'Intel Inc.';
                }
                if (parameter === 37446) {
                    return 'Intel Iris OpenGL Engine';
                }
                return getParameter(parameter);
            };

            // Add realistic timing values
            if (window.performance && window.performance.timing) {
                const startTime = Date.now() - Math.random() * 1000;
                Object.defineProperty(window.performance.timing, 'navigationStart', {
                    get: () => startTime
                });
            }
        });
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

            // Hide webdriver properties
            await this.hideWebDriverProperties(page);

            // Configure page with advanced stealth settings
            await this.configurePage(page, proxy);

            logger.debug(`Created new tab for proxy: ${proxyKey}`);
            return page;
        } catch (error) {
            logger.error('Failed to get tab:', error);
            throw error;
        }
    }

    /**
     * Configure page with proxy authentication and advanced stealth settings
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

        // Set random viewport
        const viewport = this.generateRandomViewport();
        await page.setViewport({
            width: viewport.width,
            height: viewport.height,
            deviceScaleFactor: 1 + (Math.random() * 0.5), // Random scale factor
            hasTouch: false,
            isLandscape: viewport.width > viewport.height,
            isMobile: false,
        });

        // Generate random user agent for this page
        const randomUserAgent = this.userAgentGenerator.random().toString();
        await page.setUserAgent(randomUserAgent);

        // Set comprehensive proxy authentication
        if (proxy && proxy.username && proxy.password) {
            try {
                // Method 1: Native Puppeteer authentication (for HTTP authentication)
                await page.authenticate({
                    username: proxy.username,
                    password: proxy.password
                });
                logger.debug(`Native proxy authentication set for: ${proxy.host}:${proxy.port}`);
            } catch (error) {
                logger.warn(`Failed to set native proxy authentication: ${error.message}`);
            }
        }

        // Set realistic extra headers with some randomization
        const acceptHeaders = [
            'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
            'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
            'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,image/apng,*/*;q=0.8'
        ];

        await page.setExtraHTTPHeaders({
            'Accept-Language': 'ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7',
            'Accept-Encoding': 'gzip, deflate, br',
            'Accept': acceptHeaders[Math.floor(Math.random() * acceptHeaders.length)],
            'Connection': 'keep-alive',
            'Upgrade-Insecure-Requests': '1',
            'Sec-Fetch-Dest': 'document',
            'Sec-Fetch-Mode': 'navigate',
            'Sec-Fetch-Site': 'none',
            'Sec-Fetch-User': '?1',
            'Cache-Control': 'max-age=0',
            'sec-ch-ua': '"Google Chrome";v="119", "Chromium";v="119", "Not?A_Brand";v="24"',
            'sec-ch-ua-mobile': '?0',
            'sec-ch-ua-platform': '"Windows"'
        });

        await page.setRequestInterception(true);

        // Advanced request interception with proxy authentication and realistic behavior
        page.on('request', req => {
            const headers = req.headers();

            // Remove HTTP/2 pseudo headers
            delete headers[':method'];
            delete headers[':scheme'];
            delete headers[':authority'];
            delete headers[':path'];

            // Add realistic timing delays for different resource types
            const resourceType = req.resourceType();
            if (resourceType === 'document') {
                // Slight delay for main documents
                setTimeout(() => {
                    req.continue({ headers });
                }, Math.random() * 100);
            } else {
                // Immediate continue for other resources
                req.continue({ headers });
            }
        });

        // Enhanced response handling for proxy errors
        page.on('response', response => {
            const status = response.status();
            const url = response.url();

            if (status === 407) {
                logger.error(`Proxy authentication failed (407) for: ${url}`);
                logger.error(`Check proxy credentials for: ${proxy ? `${proxy.host}:${proxy.port} (${proxy.username})` : 'no-proxy'}`);

                // Mark proxy as failed if authentication repeatedly fails
                if (proxy) {
                    logger.warn(`Proxy ${proxy.id} may have invalid credentials`);
                }
            } else if (status === 502 || status === 503) {
                logger.error(`Proxy server error (${status}) for: ${url}`);
                if (proxy) {
                    logger.warn(`Proxy ${proxy.id} may be down or overloaded`);
                }
            } else if (status === 429) {
                logger.warn(`Rate limited (429) for: ${url}`);
            } else if (status >= 400) {
                logger.debug(`HTTP ${status} for: ${url}`);
            }
        });

        // Set timeout with increased values for proxy usage and add randomness
        const baseTimeout = proxy ? config.puppeteer.timeout * 2 : config.puppeteer.timeout;
        const timeoutValue = baseTimeout + (Math.random() * 5000); // Add up to 5s random variation
        page.setDefaultTimeout(timeoutValue);
        page.setDefaultNavigationTimeout(timeoutValue);

        // Add mouse and keyboard behavior simulation
        await page.evaluateOnNewDocument(() => {
            // Override mouse and keyboard event timing
            ['mousedown', 'mouseup', 'mousemove', 'click'].forEach(eventType => {
                document.addEventListener(eventType, (e) => {
                    e.stopImmediatePropagation = () => { };
                }, true);
            });

            // Add realistic mouse movement patterns
            let mouseX = Math.random() * window.innerWidth;
            let mouseY = Math.random() * window.innerHeight;

            setInterval(() => {
                mouseX += (Math.random() - 0.5) * 10;
                mouseY += (Math.random() - 0.5) * 10;
                mouseX = Math.max(0, Math.min(window.innerWidth, mouseX));
                mouseY = Math.max(0, Math.min(window.innerHeight, mouseY));

                document.dispatchEvent(new MouseEvent('mousemove', {
                    clientX: mouseX,
                    clientY: mouseY,
                    bubbles: true
                }));
            }, 1000 + Math.random() * 2000);

            // Simulate realistic scroll behavior
            let scrollPosition = 0;
            setInterval(() => {
                if (Math.random() < 0.1) { // 10% chance to scroll
                    scrollPosition += (Math.random() - 0.5) * 100;
                    scrollPosition = Math.max(0, Math.min(document.body.scrollHeight, scrollPosition));
                    window.scrollTo(0, scrollPosition);
                }
            }, 2000 + Math.random() * 3000);
        });

        // Add human-like focus and blur events
        page.on('framenavigated', async () => {
            try {
                // Wait a random amount of time before simulating interaction
                await new Promise(resolve => setTimeout(resolve, 1000 + Math.random() * 2000));

                // Random focus on the page
                await page.evaluateOnNewDocument(() => {
                    setTimeout(() => {
                        if (document.body) {
                            document.body.focus();
                        }
                    }, Math.random() * 1000);
                });
            } catch (error) {
                // Ignore errors during human simulation
            }
        });

        logger.debug(`Page configured with viewport: ${viewport.width}x${viewport.height}, UA: ${randomUserAgent.substring(0, 50)}...`);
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

// // Start cleanup interval
// setInterval(() => {
//     browserPoolManager.cleanupIdleBrowsers().catch(error => {
//         logger.error('Browser cleanup failed:', error);
//     });
// }, 60000); // Clean every minute

export default browserPoolManager; 