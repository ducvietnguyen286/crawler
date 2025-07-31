import UserAgent from 'user-agents';
import axios from 'axios';
import logger from '../utils/logger.js';
import browserPoolManager from '../services/BrowserPoolManager.js';
import HttpCrawlerServiceAxios from '../services/HttpCrawlerServiceAxios.js';
import BehaviorExecutor from '../services/BehaviorExecutor.js';
import FileUtils from '../utils/file.js';
import config from '../../config/config.js';

class BaseCrawlerStrategy {
    constructor(proxyManager, availableProxies) {
        this.domain = '';
        this.host = '';
        this.isMobile = false; // Flag to determine if mobile link should be used
        this.isGet2Api = false; // Flag to determine if isGet2Api should be used
        this.api2Url = ''; // API2 URL
        this.userAgent = new UserAgent();
        this.proxyManager = proxyManager;
        this.availableProxies = availableProxies;
        this.httpCrawler = new HttpCrawlerServiceAxios(proxyManager, availableProxies);
        this.behaviorExecutor = new BehaviorExecutor();
    }

    /**
     * Determine if this strategy can handle the given URL
     * @param {string} url - URL to check
     * @returns {boolean} True if this strategy can handle the URL
     */
    canHandle(url) {
        throw new Error('canHandle method must be implemented by subclass');
    }

    /**
     * Get the home URL for this domain
     * @returns {string} Home URL
     */
    getHomeUrl(isHeadless = false) {
        throw new Error('getHomeUrl method must be implemented by subclass');
    }

    /**
     * Get selectors for this domain (now primarily for JSON-LD parsing)
     * @returns {Object} Selectors object
     */
    getSelectors() {
        throw new Error('getSelectors method must be implemented by subclass');
    }

    /**
     * Get JSON-LD mapping for this domain
     * @returns {Object} JSON-LD field mapping
     */
    getJsonLdMapping() {
        throw new Error('getJsonLdMapping method must be implemented by subclass');
    }

    /**
     * Get API2 URL for this domain
     * @param {Object} params - Parameters for the API
     * @returns {string} API2 URL
     */
    getApi2Url(params = {}) {
        throw new Error('getApi2Url method must be implemented by subclass');
    }

    getApi2Response(url, proxy, logObject, retry = 0) {
        throw new Error('getApi2Response method must be implemented by subclass');
    }

    getCategories(jsonLdData) {
        throw new Error('getCategories method must be implemented by subclass');
    }

    getMetadata($, productInfo, url, baseUrl) {
        throw new Error('getMetadata method must be implemented by subclass');
    }

    convertToMobileUrl(url) {
        throw new Error('convertToMobileUrl method must be implemented by subclass');
    }

    getPrice(price) {
        return price;
    }

    /**
     * Wait for a random amount of time to simulate human behavior
     * @param {number} min - Minimum wait time in milliseconds
     * @param {number} max - Maximum wait time in milliseconds
     */
    async randomWait(min = 1000, max = 3000) {
        const waitTime = Math.floor(Math.random() * (max - min + 1)) + min;
        await new Promise(resolve => setTimeout(resolve, waitTime));
    }

    /**
     * Scroll to element slowly
     * @param {Object} page - Puppeteer page
     * @param {string} selector - CSS selector
     */
    async scrollToElement(page, selector) {
        await page.evaluate((sel) => {
            const element = document.querySelector(sel);
            if (element) {
                element.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }
        }, selector);
        await this.randomWait(500, 1500);
    }

    /**
     * Click element with human-like behavior
     * @param {Object} page - Puppeteer page
     * @param {string} selector - CSS selector
     */
    async clickElement(page, selector) {
        await page.waitForSelector(selector, { timeout: 10000 });
        await this.scrollToElement(page, selector);
        await page.click(selector);
        await this.randomWait(1000, 2000);
    }

    /**
     * Extract product information from the page using JSON-LD
     * @param {Object} page - Puppeteer page
     * @param {string} url - Product URL
     * @returns {Promise<Object>} Product data
     */
    async extractProductData(page, url) {
        const selectors = this.getSelectors();
        const jsonLdMapping = this.getJsonLdMapping();

        const productData = await page.evaluate((selectors, url, domain, jsonLdMapping) => {

            // Helper function to get value from nested object path
            const getNestedValue = (obj, path) => {
                return path.split('.').reduce((current, key) => {
                    if (current && typeof current === 'object') {
                        // Handle array access like image[0]
                        if (key.includes('[') && key.includes(']')) {
                            const arrayKey = key.split('[')[0];
                            const index = parseInt(key.split('[')[1].split(']')[0]);
                            return current[arrayKey] && current[arrayKey][index];
                        }
                        if (key.includes('%')) {
                            const [key1, key2] = key.split('%');
                            return current[key1] && current[key1].includes(key2);
                        }
                        return current[key];
                    }
                    return null;
                }, obj);
            };

            // Extract JSON-LD data
            const extractJsonLd = () => {
                const jsonLdScripts = document.querySelectorAll('script[type="application/ld+json"]');
                const jsonLdData = [];

                jsonLdScripts.forEach(script => {
                    try {
                        const data = JSON.parse(script.textContent);
                        if (Array.isArray(data)) {
                            jsonLdData.push(...data);
                        } else {
                            jsonLdData.push(data);
                        }
                    } catch (error) {
                        console.error('Error parsing JSON-LD:', error);
                    }
                });

                return jsonLdData;
            };

            // Fallback CSS selector extraction
            const getText = (selector) => {
                if (!selector) return '';
                const match = selector.match(/^(.*?)@([\w-]+)$/);
                let base = selector, attr = null;
                if (match) {
                    base = match[1];
                    attr = match[2];
                }
                const el = document.querySelector(base);
                if (!el) return '';
                if (attr) return el.getAttribute(attr) || '';
                if (base.startsWith('meta')) return el.getAttribute('content') || '';
                return el.textContent ? el.textContent.trim() : '';
            };

            const getImages = (selector) => {
                const elements = document.querySelectorAll(selector);
                return Array.from(elements)
                    .map(img => img.src || img.dataset.src)
                    .filter(src => src && !src.toLowerCase().endsWith('.gif'));
            };

            const getGifs = (selector) => {
                if (!selector) return [];
                const elements = document.querySelectorAll(selector);
                return Array.from(elements)
                    .map(img => img.src || img.dataset.src)
                    .filter(src => src && src.toLowerCase().endsWith('.gif'));
            };

            const getUrl = () => {
                try {
                    return new URL(window.location.href);
                } catch (error) {
                    return null;
                }
            };

            const urlObj = getUrl();
            const jsonLdData = extractJsonLd();

            // Find product data from JSON-LD
            const productJsonLd = jsonLdData.find(data =>
                data['@type'] === 'Product' ||
                data['@type'] === 'ItemPage' ||
                (data['@graph'] && data['@graph'].find(item => item['@type'] === 'Product'))
            );

            let productInfo = {};

            if (productJsonLd) {
                // Extract from JSON-LD
                const product = productJsonLd['@type'] === 'Product' ? productJsonLd :
                    productJsonLd['@graph'] ? productJsonLd['@graph'].find(item => item['@type'] === 'Product') : null;

                if (product) {
                    Object.keys(jsonLdMapping).forEach(key => {
                        const value = getNestedValue(product, jsonLdMapping[key]);
                        if (value !== null && value !== undefined) {
                            productInfo[key] = value;
                        }
                    });
                }
            }

            const pageThumbnails = getImages(selectors.thumbnails);

            let price = productInfo.price || getText(selectors.price) || '';

            // Fallback to CSS selectors if JSON-LD data is incomplete
            return {
                name: productInfo.name || getText(selectors.name) || '',
                description: productInfo.description || getText(selectors.description) || '',
                stock: productInfo.availability ? (productInfo.availability.includes('InStock') ? 1 : 0) : (getText(selectors.stock) ? 1 : 0),
                domain: domain,
                sku: productInfo.sku || getText(selectors.sku) || '',
                brand: productInfo.brand || getText(selectors.brand) || '',
                image: productInfo.image || pageThumbnails[0] || '',
                sku_images: getImages(selectors.skuImages) || [],
                thumbnails: productInfo.thumbnails || getImages(selectors.thumbnails) || [],
                price: price,
                currency: productInfo.currency || 'KRW',
                url: url,
                url_crawl: url,
                base_url: urlObj ? `${urlObj.protocol}//${urlObj.host}` : '',
                store_name: domain,
                show_free_shipping: getText(selectors.freeShipping) ? 1 : 0,
                images: getImages(selectors.images) || [],
                text: getText(selectors.text) || '',
                iframes: [],
                gifs: getGifs(selectors.gifs) || [],
                item_id: productInfo.itemId || getText(selectors.itemId) || '',
                vendor_id: productInfo.vendorId || getText(selectors.vendorId) || '',
                jsonLdData: jsonLdData // Return jsonLdData to process outside
            };
        }, selectors, url, this.domain, jsonLdMapping);

        // Process categories and metadata outside page.evaluate() where class methods are available
        const categories = this.getCategories(productData.jsonLdData);
        const metadata = this.getMetadata(null, productData, url, url);

        // Clean up and add processed data
        delete productData.jsonLdData; // Remove temporary jsonLdData
        productData.categories = categories;
        productData.meta_url = metadata.metaUrl;
        productData.product_id = metadata.productId;
        productData.item_id = metadata.itemId;
        productData.vendor_id = metadata.vendorItemId;
        productData.price = this.getPrice(productData.price);

        function isValidProductData(productData) {
            return productData.name && productData.name.length > 0 && (productData.price && productData.price.length > 0 || productData.thumbnails && productData.thumbnails.length > 0);
        }

        const validProductData = isValidProductData(productData);

        if (!validProductData) {
            return null;
        }

        return productData;
    }

    /**
     * Main crawling method (HTTP only with retries)
     * @param {string} url - URL to crawl
     * @param {Object} logObject - Log object for tracking
     * @returns {Promise<Object>} Crawling result
     */
    async crawl(url, logObject) {
        try {
            logObject.addStep('crawl_start', { url, strategy: this.domain });

            // Check if URL is a shortlink and resolve it
            let unshortedUrl = url;
            let processUrl = url;
            if (this.isShortlink(url)) {
                logObject.addStep('shortlink_detected', { originalUrl: url });
                unshortedUrl = processUrl = await this.resolveShortlink(url);
                logObject.addStep('shortlink_resolved', { originalUrl: url, resolvedUrl: unshortedUrl });
            }
            if (this.isMobile) {
                logObject.addStep('mobile_url_conversion', { originalUrl: unshortedUrl });
                processUrl = this.convertToMobileUrl(processUrl);
                logObject.addStep('mobile_url_converted', { originalUrl: unshortedUrl, convertedUrl: processUrl });
            } else {
                processUrl = unshortedUrl;
            }

            // Only try HTTP request with retries (no browser fallback)
            const httpResult = await this.crawlWithHttpRetry(processUrl, logObject);

            if (httpResult.success) {
                logObject.addStep('crawl_success', { method: 'http' });

                let result = httpResult.data;

                if (this.isGet2Api) {
                    const api2Url = this.getApi2Url({ productId: httpResult.data.product_id, itemId: httpResult.data.item_id, vendorId: httpResult.data.vendor_id, baseUrl: processUrl });
                    if (api2Url) {
                        logObject.addStep('api2_request_start', { url: api2Url });
                        const api2Response = await this.getApi2Response(api2Url, httpResult.proxy, logObject);
                        result.images = api2Response.data.images;
                        result.text = api2Response.data.text;
                        result.iframes = api2Response.data.iframes;
                        result.gifs = api2Response.data.gifs;
                        logObject.addStep('api2_response', { api2Url, api2Response: api2Response.data });
                    }
                }

                return {
                    success: true,
                    data: result,
                    method: 'http'
                };
            }

            // HTTP failed after retries - return failure (will be queued for browser crawl)
            logObject.addStep('crawl_failed', {
                httpError: httpResult.error,
                blocked: httpResult.blocked
            });

            return {
                success: false,
                error: `HTTP failed after retries: ${httpResult.error}`,
                method: 'http_failed'
            };

        } catch (error) {
            logger.error('Crawling failed:', error);
            logObject.addStep('crawl_error', { error: error.message, stack: error.stack });

            return {
                success: false,
                error: error.message,
                method: 'error'
            };
        }
    }

    /**
     * Browser-only crawling method for worker processes
     * @param {string} url - URL to crawl
     * @param {Object} proxy - Proxy configuration
     * @param {Object} logObject - Log object for tracking
     * @returns {Promise<Object>} Crawling result
     */
    async crawlWithBrowserOnly(url, proxy, logObject) {
        try {
            logObject.addStep('browser_crawl_start', { url, proxy: proxy?.id, strategy: this.domain });

            // Check if URL is a shortlink and resolve it
            let processUrl = url;
            if (this.isShortlink(url)) {
                logObject.addStep('shortlink_detected', { originalUrl: url });
                processUrl = await this.resolveShortlink(url, proxy);
                logObject.addStep('shortlink_resolved', { originalUrl: url, resolvedUrl: processUrl });
            }

            // Only use browser crawl (no HTTP fallback)
            // Lệnh gọi hàm crawlWithBrowser (nơi externalProxyIp được lấy và trả về)
            const browserResult = await this.crawlWithBrowser(processUrl, proxy, logObject);

            if (browserResult.success) {
                logObject.addStep('browser_crawl_success', { method: 'browser' });
                return {
                    success: true,
                    data: browserResult.data,
                    method: 'browser',
                    // ĐẢM BẢO externalProxyIp TỪ browserResult ĐƯỢC TRUYỀN LÊN ĐÂY
                    externalProxyIp: browserResult.externalProxyIp // <-- ĐIỀU CHỈNH CHỦ YẾU TẠI ĐÂY
                };
            } else {
                // Browser failed - return failure
                logObject.addStep('browser_crawl_failed', {
                    browserError: browserResult.error
                });

                return {
                    success: false,
                    error: `Browser crawl failed: ${browserResult.error}`,
                    method: 'browser_failed',
                    // ĐẢM BẢO externalProxyIp TỪ browserResult ĐƯỢC TRUYỀN LÊN ĐÂY KỂ CẢ KHI THẤT BẠI
                    externalProxyIp: browserResult.externalProxyIp // <-- ĐIỀU CHỈNH CHỦ YẾU TẠI ĐÂY
                };
            }

        } catch (error) {
            logger.error('Browser crawling failed:', error);
            logObject.addStep('browser_crawl_error', { error: error.message, stack: error.stack });

            return {
                success: false,
                error: error.message,
                method: 'browser_error',
                externalProxyIp: 'unknown' // <-- Nếu lỗi xảy ra ở đây (trước khi gọi crawlWithBrowser), thì IP là unknown
            };
        }
    }

    /**
     * Try HTTP crawling with retry logic
     * @param {string} url - URL to crawl
     * @param {Object} logObject - Log object for tracking
     * @returns {Promise<Object>} HTTP crawling result
     */
    async crawlWithHttpRetry(url, logObject) {
        const maxRetries = config.worker.maxRetries;
        const retryDelay = config.worker.retryDelay;

        let lastError = null;
        let lastBlocked = false;

        for (let attempt = 0; attempt <= maxRetries; attempt++) {
            try {
                logObject.addStep('http_attempt', {
                    method: 'axios',
                    attempt: attempt + 1,
                    maxRetries: maxRetries + 1
                });

                let proxy = {};

                if (attempt >= 1) {
                    proxy = this.proxyManager.selectProxy(this.availableProxies);
                    if (!proxy) {
                        throw new Error('No available proxies');
                    }
                }

                logObject.addStep('proxy_selected', { proxyId: proxy?.id, country: proxy?.country });

                const httpResult = await this.httpCrawler.crawl(url, proxy, this, logObject, attempt + 1);

                if (httpResult.success) {
                    return {
                        success: true,
                        data: httpResult.data,
                        method: 'http',
                        proxy: proxy
                    };
                }

                // Store error info for final response
                lastError = httpResult.error;
                lastBlocked = httpResult.blocked;

                // If blocked, no point in retrying with same proxy
                if (httpResult.blocked) {
                    logObject.addStep('http_blocked', {
                        attempt: attempt + 1,
                        error: httpResult.error
                    });
                    break;
                }

                // If not the last attempt, wait before retry
                if (attempt < maxRetries) {
                    logObject.addStep('http_retry_delay', {
                        attempt: attempt + 1,
                        delay: retryDelay
                    });
                    await this.delay(retryDelay);
                }

            } catch (error) {
                lastError = error.message;
                logger.error(`HTTP crawl attempt ${attempt + 1} failed:`, error);

                // If not the last attempt, wait before retry  
                if (attempt < maxRetries) {
                    logObject.addStep('http_retry_delay', {
                        attempt: attempt + 1,
                        delay: retryDelay,
                        error: error.message
                    });
                    await this.delay(retryDelay);
                }
            }
        }

        // All HTTP attempts failed
        logObject.addStep('http_max_retries_reached', {
            attempts: maxRetries + 1,
            finalError: lastError,
            blocked: lastBlocked
        });

        return {
            success: false,
            error: lastError,
            blocked: lastBlocked,
            method: 'http'
        };
    }

    /**
     * Utility method to add delay
     * @param {number} ms - Milliseconds to wait
     */
    delay(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    /**
     * Crawl using browser with user behavior simulation
     * @param {string} url - URL to crawl
     * @param {Object} proxy - Proxy configuration
     * @param {Object} logObject - Log object for tracking
     * @returns {Promise<Object>} Crawling result
     */
    async crawlWithBrowser(url, proxy, logObject) {
        let page;
        let browserId;
        let externalProxyIp = 'unknown'; // Khai báo và khởi tạo mặc định
        try {
            logObject.addStep('browser_tab_request', { proxy: proxy?.id });
            // Configure page with dynamic proxy handling
            // NOTE: configurePage is a method of browserPoolManager, but called on 'page'
            // and setup in BrowserPoolManager.js itself.
            // So this line should actually be handled by browserPoolManager.getTab where page is configured.
            // For now, let's assume it's implicitly done or we need to call it here.
            // If it's done by getTab, we don't need this line here.

            // Get a tab from the browser pool
            const tabResult = await browserPoolManager.getTab(proxy);
            page = tabResult.page;
            browserId = tabResult.browserId;
            // --- THÊM ĐOẠN CODE NÀY VÀO ĐÂY (VỊ TRÍ MỚI) ---
            try {
                // Đi đến một trang kiểm tra IP. Đặt timeout ngắn hơn cho việc này.
                logger.info(`DEBUG_IP: Attempting to get external IP via api.ipify.org`);
                const ipResponse = await page.goto('https://api.ipify.org?format=json', { waitUntil: 'networkidle0', timeout: 20000 }); // Đổi timeout thành 5000ms
                if (ipResponse) {
                    // Kiểm tra trạng thái phản hồi
                    logger.info(`DEBUG_IP: api.ipify.org response status: ${ipResponse.status()}`);
                    if (ipResponse.ok()) {
                        const ipText = await ipResponse.text(); 
                        try {
                            const ipData = JSON.parse(ipText); // Cố gắng parse JSON
                            externalProxyIp = ipData.ip; // <--- GÁN GIÁ TRỊ VÀO BIẾN ĐÃ KHAI BÁO
                            logObject.addStep('proxy_external_ip_check', { ip: externalProxyIp });
                            logger.info(`DEBUG_IP: Successfully obtained external IP: ${externalProxyIp}`);
                        } catch (parseError) {
                            logger.warn(`DEBUG_IP: Failed to parse ipify.org response: ${parseError.message}, Raw: ${ipText}`);
                        }
                    } else {
                        logObject.warn(`DEBUG_IP: api.ipify.org returned non-OK status: ${ipResponse.status()}`);
                    }
                } else {
                    logObject.warn(`DEBUG_IP: api.ipify.org returned no response.`);
                }
            } catch (ipError) {
                // Log lỗi khi không thể lấy IP, nhưng không dừng quá trình crawl chính
                logger.error(`DEBUG_IP: Critical error getting external proxy IP: ${ipError.message}, stack: ${ipError.stack}`);
                // externalProxyIp vẫn là 'unknown' như mặc định
            }
            // --- KẾT THÚC ĐOẠN CODE BỔ SUNG ---
            // Set appropriate user agent based on isMobile flag
            let userAgentString = this.userAgent.toString();

            await page.setUserAgent(userAgentString);
            logObject.addStep('user_agent_set', {
                userAgent: userAgentString,
                isMobile: this.isMobile,
                browserId: browserId
            });

            // Execute behavior sequence
            const homeUrl = this.getHomeUrl(true);
            logObject.addStep('behavior_execution_start', { domain: this.domain, browserId: browserId });

            const behaviorResult = await this.behaviorExecutor.executeBehaviorSequence(
                page,
                this.domain,
                url,
                homeUrl,
                logObject
            );

            if (behaviorResult.success) {
                const behaviorData = behaviorResult.data;

                const lastKeyBehaviorData = Object.keys(behaviorData)[Object.keys(behaviorData).length - 1];
                const productData = behaviorData[lastKeyBehaviorData];

                logObject.addStep('behavior_execution_success', {
                    data: behaviorResult.data,
                    browserId: browserId
                });

                return {
                    success: true,
                    data: productData,
                    method: 'behavior',
                    externalProxyIp: externalProxyIp
                };
            } else {
                logObject.addStep('behavior_execution_failed', {
                    error: behaviorResult.error,
                    browserId: browserId
                });

                // const pageContent = await page.content();
                // FileUtils.saveHtmlToFile('page-2', pageContent || '', logObject);

                // Fallback to traditional crawling
                const productData = await this.extractProductData(page, url);

                if (!productData) {
                    return {
                        success: false,
                        error: 'Invalid product data',
                        externalProxyIp: externalProxyIp
                    };
                }

                return {
                    success: true,
                    data: productData,
                    method: 'fallback',
                    externalProxyIp: externalProxyIp
                };
            }

        } catch (error) {
            logger.error('Browser crawling failed:', error);
            logObject.addStep('browser_crawl_error', {
                error: error.message,
                browserId: browserId
            });

            return {
                success: false,
                error: error.message,
                externalProxyIp: externalProxyIp
            };
        } finally {
            // Release the tab back to the pool
            if (page && browserId) {
                await browserPoolManager.releaseTab(page, browserId);
            }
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
     * Check if URL is a shortlink
     * @param {string} url - URL to check
     * @returns {boolean} True if URL is likely a shortlink
     */
    isShortlink(url) {
        try {
            const urlObj = new URL(url);
            const hostname = urlObj.hostname.toLowerCase();

            // Common shortlink domains
            const shortlinkDomains = [
                'bit.ly', 'tinyurl.com', 'short.link', 'shorturl.at',
                'cutt.ly', 'tiny.one', 'rebrand.ly', 'is.gd',
                'goo.gl', 'ow.ly', 't.co', 'buff.ly',
                'bitly.com', 'shortened.link', 'short.io',
                // Korean specific
                'me2.do', 'han.gl', 'vo.la', 'zip.net',
                // Platform specific
                'youtu.be', 'fb.me', 'amzn.to', 'ebay.to',
                // Coupang shortlinks
                'link.coupang.com', 'coupa.ng',
                // Naver shortlinks
                'naver.me', 'me2.kr',
                // 11st shortlinks
                '11st.co.kr/short'
            ];

            // Check if hostname matches known shortlink domains
            const isKnownShortlink = shortlinkDomains.some(domain =>
                hostname === domain || hostname.endsWith('.' + domain)
            );

            // Check for short path (less than 10 characters after domain)
            const path = urlObj.pathname;
            const isShortPath = path.length < 10 && path.match(/^\/[a-zA-Z0-9_-]+$/);

            return isKnownShortlink || isShortPath;
        } catch (error) {
            logger.error('Error checking shortlink:', error);
            return false;
        }
    }

    /**
     * Resolve shortlink to full URL
     * @param {string} shortUrl - Short URL to resolve
     * @param {Object} proxy - Proxy configuration
     * @returns {Promise<string>} Resolved full URL
     */
    async resolveShortlink(shortUrl, proxy = null) {
        try {
            logger.info(`Resolving shortlink: ${shortUrl}`);

            // Use appropriate UserAgent based on isMobile flag
            let userAgentString;
            if (this.isMobile) {
                const mobileUserAgent = new UserAgent({ deviceCategory: 'mobile' });
                userAgentString = mobileUserAgent.toString();
            } else {
                userAgentString = this.userAgent.toString();
            }

            // Create axios config for following redirects
            const axiosConfig = {
                method: 'HEAD',
                timeout: 10000,
                maxRedirects: 10,
                validateStatus: (status) => status < 400,
                headers: {
                    'User-Agent': userAgentString,
                    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                    'Accept-Language': 'ko-KR,ko;q=0.9,en;q=0.8',
                    'Cache-Control': 'no-cache'
                }
            };

            // Add proxy if provided
            if (proxy) {
                const httpsAgent = this.proxyManager.createProxyAgent(proxy);
                if (httpsAgent) {
                    axiosConfig.httpsAgent = httpsAgent;
                    axiosConfig.httpAgent = httpsAgent;
                }
            }

            // Make HEAD request to follow redirects
            const response = await axios(shortUrl, axiosConfig);

            // Get the final URL from response
            const finalUrl = response.request.res.responseUrl || response.config.url || shortUrl;

            logger.info(`Shortlink resolved: ${shortUrl} -> ${finalUrl}`);
            return finalUrl;

        } catch (error) {
            logger.error(`Failed to resolve shortlink ${shortUrl}:`, error);

            // If HEAD request fails, try GET request
            try {
                // Use appropriate UserAgent based on isMobile flag
                let userAgentString;
                if (this.isMobile) {
                    const mobileUserAgent = new UserAgent({ deviceCategory: 'mobile' });
                    userAgentString = mobileUserAgent.toString();
                } else {
                    userAgentString = this.userAgent.toString();
                }

                const axiosConfig = {
                    method: 'GET',
                    timeout: 10000,
                    maxRedirects: 10,
                    validateStatus: (status) => status < 400,
                    headers: {
                        'User-Agent': userAgentString,
                        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                        'Accept-Language': 'ko-KR,ko;q=0.9,en;q=0.8',
                        'Cache-Control': 'no-cache'
                    }
                };

                if (proxy) {
                    const httpsAgent = this.proxyManager.createProxyAgent(proxy);
                    if (httpsAgent) {
                        axiosConfig.httpsAgent = httpsAgent;
                        axiosConfig.httpAgent = httpsAgent;
                    }
                }

                const response = await axios(shortUrl, axiosConfig);
                const finalUrl = response.request.res.responseUrl || response.config.url || shortUrl;

                logger.info(`Shortlink resolved via GET: ${shortUrl} -> ${finalUrl}`);
                return finalUrl;

            } catch (getError) {
                logger.error(`Failed to resolve shortlink via GET ${shortUrl}:`, getError);
                // Return original URL if resolution fails
                return shortUrl;
            }
        }
    }
}

export default BaseCrawlerStrategy;