import puppeteer from 'puppeteer-extra';
import StealthPlugin from 'puppeteer-extra-plugin-stealth';
import UserPreferencesPlugin from 'puppeteer-extra-plugin-user-preferences';
import UserAgent from 'user-agents';
import logger from '../utils/logger.js';
import config from '../../config/config.js';
import ProxyManager from './ProxyManager.js';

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
        this.browsers = new Map(); // Map of browser instances by browser ID
        this.maxBrowsers = 2; // Small pool of browsers without fixed proxy
        this.maxTabsPerBrowser = 10;
        this.browserTabs = new Map(); // Track tabs per browser
        this.isShuttingDown = false;
        this.userAgentGenerator = new UserAgent({ deviceCategory: 'desktop', vendor: 'Google Inc.' });
        this.nextBrowserId = 0;
        this.proxyManager = new ProxyManager();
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
            { width: 1600, height: 900 }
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
            '--disable-http2',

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
     * Create a new browser instance with optional proxy
     * @param {Object} proxy - Proxy configuration (null for no proxy)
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
            userDataDir: null, // Don't persist user data
            protocolTimeout: 20000
        };

        // Add proxy configuration if provided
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

                logger.info(`Setting up browser with proxy: ${proxyHost}:${port}${proxy.username ? ` (user: ${proxy.username})` : ''}`);

            } catch (error) {
                logger.error(`Proxy configuration error: ${error.message}`);
                throw error;
            }
        } else {
            logger.info('Creating browser without proxy');
        }

        logger.debug('Browser options:', {
            headless: browserOptions.headless,
            argsCount: browserOptions.args.length,
            userAgent: randomUserAgent,
            proxyHandling: proxy ? 'browser-level' : 'none'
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
            logger.warn(`Browser disconnected: ${proxyKey}`);
        });

        // Test proxy connection if configured
        if (proxy) {
            await this.testProxyConnection(browser, proxy);
        }

        return browser;
    }

    /**
     * Test proxy connection
     * @param {Object} browser - Browser instance
     * @param {Object} proxy - Proxy configuration
     */
    async testProxyConnection(browser, proxy) {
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
                try {
                    const content = await testPage.content();
                    const ipMatch = content.match(/"origin":\s*"([^"]+)"/);
                    const proxyIP = ipMatch ? ipMatch[1] : 'unknown';

                    logger.info(`✅ Proxy connection successful: ${proxy.host}:${proxy.port}`);
                    logger.info(`🌍 Proxy IP: ${proxyIP}`);

                    // Record successful proxy test
                    this.proxyManager.recordProxySuccess(proxy);
                } catch (parseError) {
                    logger.info(`✅ Proxy connection successful: ${proxy.host}:${proxy.port} (IP not parsed)`);
                    this.proxyManager.recordProxySuccess(proxy);
                }
            } else {
                const status = response ? response.status() : 'no response';
                logger.warn(`❌ Proxy test returned status ${status} for: ${proxy.host}:${proxy.port}`);

                if (response && response.status() === 407) {
                    logger.error(`❌ Proxy authentication failed during test`);
                    this.proxyManager.recordProxyFailure(proxy, 'Authentication failed during test');
                    throw new Error(`Proxy authentication failed for ${proxy.host}:${proxy.port}`);
                } else {
                    this.proxyManager.recordProxyFailure(proxy, `Test returned status ${status}`);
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

            // Record proxy failure
            this.proxyManager.recordProxyFailure(proxy, error.message);

            // For critical errors (authentication), throw to prevent using invalid proxy
            if (error.message.includes('407') || error.message.includes('authentication')) {
                logger.error(`❌ CRITICAL: Proxy authentication is invalid for ${proxy.id}`);
                throw error;
            }

            // For other errors, log but don't throw - let actual crawling handle it
            logger.warn(`⚠️  Proxy test failed but will continue - error might be temporary`);
        }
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
     * Get available browser from pool (creates new if needed) with intelligent proxy handling  
     * @param {Object} proxy - Proxy configuration for this session
     * @returns {Promise<Object>} Browser instance with browser ID
     */
    async getBrowser(proxy) {
        const proxyKey = proxy ? `${proxy.host}:${proxy.port}` : 'no-proxy';

        // First, try to find existing browser with this proxy
        if (this.browsers.has(proxyKey)) {
            const browser = this.browsers.get(proxyKey);
            console.log("has browser", this.browsers.has(proxyKey));

            if (browser && browser.isConnected()) {
                const tabCount = this.browserTabs.get(proxyKey)?.size || 0;
                if (tabCount < this.maxTabsPerBrowser) {
                    return { browser, browserId: proxyKey };
                }
            } else {
                // Clean up dead browser
                this.browsers.delete(proxyKey);
                this.browserTabs.delete(proxyKey);
            }
        }

        // If we can create more browsers, create new one with this proxy
        if (this.browsers.size < this.maxBrowsers) {
            const browser = await this.createBrowser(proxy);
            this.browsers.set(proxyKey, browser);
            this.browserTabs.set(proxyKey, new Set());

            logger.info(`Created new browser with proxy: ${proxyKey} (total browsers: ${this.browsers.size})`);
            return { browser, browserId: proxyKey };
        }

        // Find the least busy browser and replace it with new proxy
        let leastBusyKey = null;
        let minTabs = Infinity;

        for (const [browserKey, browser] of this.browsers) {
            if (browser.isConnected()) {
                const tabCount = this.browserTabs.get(browserKey)?.size || 0;
                if (tabCount < minTabs) {
                    minTabs = tabCount;
                    leastBusyKey = browserKey;
                }
            }
        }

        if (leastBusyKey && leastBusyKey !== proxyKey) {
            // Close the least busy browser and create new one with required proxy
            const oldBrowser = this.browsers.get(leastBusyKey);

            // Close all tabs first
            const tabs = this.browserTabs.get(leastBusyKey);
            if (tabs) {
                for (const page of tabs) {
                    try {
                        if (!page.isClosed()) {
                            await page.close();
                        }
                    } catch (error) {
                        logger.debug(`Error closing tab: ${error.message}`);
                    }
                }
            }

            // Close old browser
            try {
                if (oldBrowser && oldBrowser.isConnected()) {
                    await oldBrowser.close();
                }
            } catch (error) {
                logger.debug(`Error closing browser: ${error.message}`);
            }

            // Clean up old browser
            this.browsers.delete(leastBusyKey);
            this.browserTabs.delete(leastBusyKey);

            // Create new browser with required proxy
            const browser = await this.createBrowser(proxy);
            this.browsers.set(proxyKey, browser);
            this.browserTabs.set(proxyKey, new Set());

            logger.info(`Replaced browser ${leastBusyKey} with ${proxyKey} for better proxy distribution`);
            return { browser, browserId: proxyKey };
        }

        // If we reach here, return existing browser (fallback)
        const fallbackKey = Array.from(this.browsers.keys())[0];
        const fallbackBrowser = this.browsers.get(fallbackKey);

        return { browser: fallbackBrowser, browserId: fallbackKey };
    }

    /**
     * Handle Runtime.callFunctionOn timeout error by recreating browser
     * @param {Object} proxy - Proxy configuration
     * @returns {Promise<Object>} New browser instance and ID
     */
    async handleRuntimeError(proxy) {
        const proxyKey = proxy ? `${proxy.host}:${proxy.port}` : 'no-proxy';
        logger.warn(`Handling Runtime.callFunctionOn timeout for browser with proxy ${proxyKey}`);

        // Get the old browser
        const oldBrowser = this.browsers.get(proxyKey);

        // Close all tabs first
        const tabs = this.browserTabs.get(proxyKey);
        if (tabs) {
            for (const page of tabs) {
                try {
                    if (!page.isClosed()) {
                        await page.close();
                    }
                } catch (error) {
                    logger.debug(`Error closing tab: ${error.message}`);
                }
            }
        }

        // Close and cleanup old browser
        try {
            if (oldBrowser && oldBrowser.isConnected()) {
                await oldBrowser.close();
            }
        } catch (error) {
            logger.debug(`Error closing browser: ${error.message}`);
        }

        // Remove from pool
        this.browsers.delete(proxyKey);
        this.browserTabs.delete(proxyKey);

        // Create new browser with same proxy
        const browser = await this.createBrowser(proxy);
        this.browsers.set(proxyKey, browser);
        this.browserTabs.set(proxyKey, new Set());

        logger.info(`Recreated browser with proxy ${proxyKey} after Runtime.callFunctionOn timeout`);
        return { browser, browserId: proxyKey };
    }

    /**
     * Get a new tab with dynamic proxy support
     * @param {Object} proxy - Proxy configuration for this specific tab
     * @returns {Promise<Object>} Page instance with browser ID
     */
    async getTab(proxy) {
        try {
            const { browser, browserId } = await this.getBrowser(proxy);
            const page = await browser.newPage();

            // Add tab to tracking
            if (!this.browserTabs.has(browserId)) {
                this.browserTabs.set(browserId, new Set());
            }
            this.browserTabs.get(browserId).add(page);

            // Hide webdriver properties
            await this.hideWebDriverProperties(page);

            // Configure page with dynamic proxy handling
            await this.configurePage(page, proxy);

            logger.debug(`Created new tab in browser ${browserId} with dynamic proxy: ${proxy ? `${proxy.host}:${proxy.port}` : 'no-proxy'}`);
            return { page, browserId };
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

        // Set comprehensive proxy authentication (proxy is already set at browser level)
        if (proxy && proxy.username && proxy.password) {
            try {
                // Method 1: Native Puppeteer authentication (for HTTP authentication)
                await page.authenticate({
                    username: proxy.username,
                    password: proxy.password
                });
                logger.debug(`Proxy authentication set for: ${proxy.host}:${proxy.port}`);
            } catch (error) {
                logger.warn(`Failed to set proxy authentication: ${error.message}`);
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

        // Enable request interception for monitoring and realistic behavior
        await page.setRequestInterception(true);

        // Store proxy reference for monitoring
        page._assignedProxy = proxy;

        // Request interception for monitoring and realistic timing
        page.on('request', (req) => {
            try {
                const headers = { ...req.headers() };

                // Remove HTTP/2 pseudo headers
                delete headers[':method'];
                delete headers[':scheme'];
                delete headers[':authority'];
                delete headers[':path'];

                // Add realistic timing delays for different resource types
                const resourceType = req.resourceType();
                const delay = resourceType === 'document' ? Math.random() * 100 : 0;

                const continueRequest = () => {
                    try {
                        req.continue({ headers });
                    } catch (continueError) {
                        logger.debug(`Request already handled: ${continueError.message}`);
                    }
                };

                if (delay > 0) {
                    setTimeout(continueRequest, delay);
                } else {
                    continueRequest();
                }

                // Log proxy usage for monitoring main documents
                if (proxy && resourceType === 'document') {
                    logger.debug(`Request through proxy: ${proxy.host}:${proxy.port} for ${req.url()}`);
                }

            } catch (error) {
                logger.error('Request interception error:', error);
                try {
                    req.continue();
                } catch (continueError) {
                    logger.debug(`Failed to continue request after error: ${continueError.message}`);
                }
            }
        });

        // Enhanced response handling for proxy monitoring
        page.on('response', response => {
            const status = response.status();
            const url = response.url();
            const resourceType = response.request().resourceType();

            // Monitor proxy performance for main documents
            if (proxy && resourceType === 'document') {
                if (status >= 200 && status < 400) {
                    // Success - proxy is working well
                    this.proxyManager.recordProxySuccess(proxy);
                } else if (status === 407) {
                    // Proxy authentication failed
                    logger.error(`Proxy authentication failed (407) for: ${url}`);
                    this.proxyManager.recordProxyFailure(proxy, `Authentication failed (407)`);
                } else if (status === 502 || status === 503) {
                    // Proxy server error
                    logger.error(`Proxy server error (${status}) for: ${url}`);
                    this.proxyManager.recordProxyFailure(proxy, `Server error (${status})`);
                } else if (status === 429) {
                    // Rate limited
                    logger.warn(`Rate limited (429) for: ${url}`);
                    this.proxyManager.recordProxyFailure(proxy, `Rate limited (429)`);
                }
            }

            // Log errors for debugging
            if (status >= 400 && resourceType === 'document') {
                logger.debug(`HTTP ${status} for document: ${url}`);
            }
        });

        // Monitor page errors that might be proxy-related
        page.on('pageerror', error => {
            logger.debug(`Page error: ${error.message}`);
            if (proxy && (error.message.includes('net::') || error.message.includes('ERR_'))) {
                this.proxyManager.recordProxyFailure(proxy, `Page error: ${error.message}`);
            }
        });

        // Monitor request failures
        page.on('requestfailed', request => {
            const failure = request.failure();
            if (failure && proxy) {
                logger.debug(`Request failed: ${failure.errorText} for ${request.url()}`);

                // Record proxy failure for network-related errors
                if (failure.errorText.includes('net::') ||
                    failure.errorText.includes('ERR_PROXY') ||
                    failure.errorText.includes('ERR_TUNNEL')) {
                    this.proxyManager.recordProxyFailure(proxy, `Request failed: ${failure.errorText}`);
                }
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

        logger.debug(`Page configured with viewport: ${viewport.width}x${viewport.height}, UA: ${randomUserAgent.substring(0, 50)}..., Proxy: ${proxy ? `${proxy.host}:${proxy.port}` : 'none'}`);
    }

    /**
     * Release a tab back to the pool
     * @param {Object} page - Page instance to release
     * @param {string} browserId - Browser ID
     */
    async releaseTab(page, browserId) {
        try {
            // Remove from tracking
            if (this.browserTabs.has(browserId)) {
                this.browserTabs.get(browserId).delete(page);
            }

            // Clean up proxy references
            if (page._assignedProxy) {
                delete page._assignedProxy;
            }

            // Close the tab
            if (!page.isClosed()) {
                await page.close();
            }

            logger.debug(`Released tab from browser ${browserId}`);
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
            maxBrowsers: this.maxBrowsers,
            proxyHandling: 'intelligent-browser-level',
            browsers: {}
        };

        for (const [browserId, browser] of this.browsers) {
            const tabCount = this.browserTabs.get(browserId)?.size || 0;
            stats.browsers[browserId] = {
                connected: browser.isConnected(),
                tabCount: tabCount,
                maxTabs: this.maxTabsPerBrowser,
                proxy: browserId !== 'no-proxy' ? browserId : 'none'
            };
        }

        return stats;
    }

    /**
     * Clean up idle browsers
     */
    async cleanupIdleBrowsers() {
        if (this.isShuttingDown) return;

        for (const [browserId, browser] of this.browsers) {
            const tabCount = this.browserTabs.get(browserId)?.size || 0;

            if (tabCount === 0) {
                try {
                    await browser.close();
                    this.browsers.delete(browserId);
                    this.browserTabs.delete(browserId);
                    logger.info(`Closed idle browser: ${browserId}`);
                } catch (error) {
                    logger.error(`Failed to close idle browser ${browserId}:`, error);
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
        for (const [browserId, tabs] of this.browserTabs) {
            for (const page of tabs) {
                try {
                    if (!page.isClosed()) {
                        await page.close();
                    }
                } catch (error) {
                    logger.error(`Failed to close tab in browser ${browserId}:`, error);
                }
            }
        }

        // Close all browsers
        for (const [browserId, browser] of this.browsers) {
            try {
                if (browser.isConnected()) {
                    await browser.close();
                }
            } catch (error) {
                logger.error(`Failed to close browser ${browserId}:`, error);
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
            maxBrowsers: stats.maxBrowsers,
            healthyBrowsers: healthyBrowsers,
            proxyHandling: stats.proxyHandling,
            stats: stats
        };
    }
}

// Create singleton instance
const browserPoolManager = new BrowserPoolManager();

export default browserPoolManager; 