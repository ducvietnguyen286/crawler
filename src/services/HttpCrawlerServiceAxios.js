import axios from 'axios';
import * as cheerio from 'cheerio';
import UserAgent from 'user-agents';
import logger from '../utils/logger.js';
import FileUtils from '../utils/file.js';
import CloudscraperUtils from "../utils/CloudscraperUtils.cjs";


class HttpCrawlerServiceAxios {
    constructor(proxyManager, availableProxies) {
        this.userAgent = new UserAgent();
        this.desktopUserAgentString = this.userAgent.random().toString(); // Cache desktop UserAgent
        this.mobileUserAgentString = null; // Cache mobile UserAgent
        this.currentUserAgentString = this.desktopUserAgentString; // Current session UserAgent
        this.timeout = 10000;
        this.maxRedirects = 5;
        // Cache for maintaining session consistency
        this.cachedAxiosConfig = null;
        this.cachedProxy = null;
        this.cachedProxyAgent = null;
        // ProxyManager instance for reuse
        this.proxyManager = proxyManager;
        this.availableProxies = availableProxies;
        this.axiosInstance = axios.create();
        // Request counter to track requests
        this.requestCounter = 0;
        // CloudScraper utility for JavaScript challenges
        this.cloudscraperUtils = new CloudscraperUtils();
    }

    /**
     * Get or create mobile UserAgent string
     * @returns {string} Mobile UserAgent string
     */
    getMobileUserAgent() {
        if (!this.mobileUserAgentString) {
            // Create mobile UserAgent
            const mobileUserAgent = new UserAgent({ deviceCategory: 'mobile' });
            this.mobileUserAgentString = mobileUserAgent.random().toString();
        }
        return this.mobileUserAgentString;
    }

    /**
     * Set UserAgent based on strategy mobile flag
     * @param {Object} strategy - Crawler strategy
     */
    setUserAgentForStrategy(strategy) {
        if (strategy && strategy.isMobile) {
            this.currentUserAgentString = this.getMobileUserAgent();
        } else {
            this.currentUserAgentString = this.desktopUserAgentString;
        }
    }

    /**
     * Attempt to crawl URL using HTTP request without data extraction
     * @param {string} url - URL to crawl
     * @param {Object} proxy - Proxy configuration
     * @param {Object} logObject - Log object for tracking
     * @param {Object} strategy - Crawler strategy (optional)
     * @returns {Promise<Object>} Crawling result
     */
    async crawlNotExtractData(url, proxy, logObject, strategy = null) {
        try {
            logObject.addStep('http_attempt_start_api_2', { url, proxy: proxy?.id });

            // Set appropriate UserAgent based on strategy if provided
            if (strategy) {
                this.setUserAgentForStrategy(strategy);
                logObject.addStep('api_user_agent_set', {
                    userAgent: this.currentUserAgentString,
                    isMobile: strategy.isMobile || false
                });
            }

            // Create axios config specifically for API calls
            const axiosConfig = this.createAxiosConfig(proxy, 'json');

            const response = await this.makeHttpRequest(url, axiosConfig, logObject);

            logObject.addStep('http_request_success_api_2', {
                statusCode: response.status,
                contentType: response.headers['content-type'],
                contentLength: response.headers['content-length']
            });

            return response;
        } catch (error) {
            logObject.addStep('http_crawl_error_api_2', {
                error: error.message,
                code: error.code,
                status: error.response?.status
            });

            // Mark proxy as failed if error is due to proxy issues
            if (proxy && this.isProxyFailure(error)) {
                this.markProxyAsFailed(proxy, logObject);
            }

            throw error;
        }
    }

    /**
     * Attempt to crawl URL using HTTP request
     * @param {string} url - URL to crawl
     * @param {Object} proxy - Proxy configuration
     * @param {Object} strategy - Crawler strategy
     * @param {Object} logObject - Log object for tracking
     * @param {number} attempt - Current attempt number (used as request counter)
     * @returns {Promise<Object>} Crawling result
     */
    async crawl(url, proxy, strategy, logObject, attempt) {
        try {
            logObject.addStep('http_attempt_start', { url, proxy: proxy?.id });

            this.requestCounter = attempt;

            // Set appropriate UserAgent based on strategy
            this.setUserAgentForStrategy(strategy);

            const axiosConfig = this.createAxiosConfig(proxy);

            // Log the session setup
            logObject.addStep('session_setup', {
                proxyId: proxy?.id,
                proxyIP: proxy ? `${proxy.host}:${proxy.port}` : 'no-proxy',
                userAgent: this.currentUserAgentString,
                isMobile: strategy?.isMobile || false,
                proxyAvailable: proxy ? this.isProxyAvailable(proxy) : false,
                attemptNumber: attempt,
                reason: 'Caching proxy and config for session consistency'
            });

            // Make HTTP request with proper error handling
            let response = await this.makeHttpRequest(url, axiosConfig, logObject);

            // FileUtils.saveHtmlToFile('crawl', response, logObject);

            logObject.addStep('http_request_success', {
                statusCode: response.status,
                contentType: response.headers['content-type'],
                contentLength: response.headers['content-length']
            });

            // Validate response data
            if (!response.data || typeof response.data !== 'string') {
                logObject.addStep('http_invalid_response', {
                    reason: 'Response data is not valid HTML string'
                });
                return {
                    success: false,
                    error: 'Invalid response data format',
                    method: 'http'
                };
            }

            // Check for JavaScript redirect pages
            if (this.isJavaScriptRedirectPage(response.data)) {
                logObject.addStep('js_redirect_detected', {
                    reason: 'Page contains JavaScript redirect or anti-bot protection'
                });

                const isChallenge = this.cloudscraperUtils.isJavaScriptChallenge(response.data, response.status);
                if (isChallenge) {
                    const challengeResponse = await this.bypassJavaScriptChallengeWithCloudscraper(url, axiosConfig, logObject);
                    if (challengeResponse.success) {
                        response = challengeResponse.response;
                    }
                }

                if (this.isJavaScriptRedirectPage(response.data)) {

                    // Try to handle the redirect using cached session
                    const redirectResult = await this.handleJavaScriptRedirect(url, response.data, strategy, logObject);

                    if (redirectResult.success) {
                        return redirectResult;
                    } else {
                        // If redirect handling fails, continue with original data
                        logObject.addStep('js_redirect_failed', {
                            reason: 'Could not handle JavaScript redirect, continuing with original data'
                        });
                    }
                }
            }

            // Parse HTML content
            const $ = cheerio.load(response.data);

            // Extract data using strategy selectors and JSON-LD mapping
            logObject.addStep('start_data_extraction');

            const productData = this.extractDataFromHtml($, strategy, url, logObject);

            logObject.addStep('data_extraction_done', {
                productData: productData
            });

            // Check if we got meaningful data
            if (this.isValidProductData(productData)) {

                this.cachedProxy = proxy;
                this.cachedAxiosConfig = axiosConfig;

                logObject.addStep('http_crawl_success', { method: 'http' });
                return {
                    success: true,
                    data: productData,
                    method: 'http'
                };
            } else {
                logObject.addStep('http_insufficient_data', {
                    reason: 'Insufficient or invalid product data'
                });
                this.proxyManager.markProxyAsFailed(proxy?.id);
                return {
                    success: false,
                    error: 'Insufficient product data from HTTP request',
                    method: 'http'
                };
            }
        } catch (error) {
            logObject.addStep('http_crawl_error', {
                error: error.message,
                code: error.code,
                status: error.response?.status,
                errorType: this.getErrorType(error)
            });

            // Mark proxy as failed if error is due to proxy issues
            if (proxy && this.isProxyFailure(error)) {
                this.markProxyAsFailed(proxy, logObject);
            }

            // Check if this is a blocking/protection error
            if (this.isBlockingError(error)) {
                return {
                    success: false,
                    error: 'Request blocked or protected',
                    blocked: true,
                    method: 'http'
                };
            }

            return {
                success: false,
                error: error.message,
                method: 'http'
            };
        } finally {
            // Clear cache after request is complete
            this.clearSessionCache();
        }
    }

    /**
     * Cache proxy agent after successful request
     * @param {Object} axiosConfig - Axios configuration used for request
     */
    cacheProxyAgentAfterSuccess(axiosConfig) {
        // Only cache if we have a proxy agent, cached proxy info, and no existing cached agent for this proxy
        if ((axiosConfig.httpsAgent || axiosConfig.httpAgent) && this.cachedProxy &&
            (!this.cachedProxyAgent || this.cachedProxyAgent !== (axiosConfig.httpsAgent || axiosConfig.httpAgent))) {
            this.cachedProxyAgent = axiosConfig.httpsAgent || axiosConfig.httpAgent;
            logger.debug(`Cached proxy agent after successful request for: ${this.cachedProxy.id}`);
        }
    }

    /**
     * Mark proxy as failed to prevent reuse
     * @param {Object} proxy - Proxy configuration that failed
     * @param {Object} logObject - Log object for tracking
     */
    markProxyAsFailed(proxy, logObject) {
        if (proxy && proxy.id) {
            this.proxyManager.markProxyAsFailed(proxy.id);

            // Clear cached proxy agent if it matches failed proxy
            if (this.cachedProxy && this.cachedProxy.id === proxy.id) {
                this.cachedProxyAgent = null;
                this.cachedProxy = null;
                logger.debug(`Cleared cached proxy agent for failed proxy: ${proxy.id}`);
            }

            logObject.addStep('proxy_marked_failed', {
                proxyId: proxy.id,
                reason: 'Proxy failed and will be avoided in future requests'
            });
        }
    }

    /**
     * Check if proxy is available for use (not failed)
     * @param {Object} proxy - Proxy configuration to check
     * @returns {boolean} True if proxy is available
     */
    isProxyAvailable(proxy) {
        if (!proxy || !proxy.id) {
            return false;
        }

        // Check if proxy is in available proxies list (not failed)
        return this.availableProxies.some(availableProxy => availableProxy.id === proxy.id);
    }

    /**
     * Make HTTP request with proper error handling
     * @param {string} url - URL to request
     * @param {Object} axiosConfig - Axios configuration
     * @param {Object} logObject - Log object for tracking
     * @returns {Promise<Object>} Response object
     */
    async makeHttpRequest(url, axiosConfig, logObject) {
        try {
            logObject.addStep('http_request_attempt', {
                requestNumber: this.requestCounter,
                usingProxy: !!(axiosConfig.httpsAgent || axiosConfig.httpAgent),
                url: url
            });

            // First attempt with original config
            const response = await this.axiosInstance.get(url, axiosConfig);

            console.log("makeHttpRequestURL", url);

            // Cache proxy agent after successful request
            this.cacheProxyAgentAfterSuccess(axiosConfig);

            return response;
        } catch (error) {
            console.log("makeHttpRequest error", error.message);

            // Handle redirect errors specifically
            if (error.message.includes('Maximum number of redirects exceeded') ||
                (error.response && error.response.status >= 300 && error.response.status < 400)) {
                logObject.addStep('http_redirect_error_retry', {
                    originalError: error.message,
                    retryReason: 'Too many redirects, disabling redirects'
                });

                // Retry with no redirects to get the final URL
                const noRedirectConfig = {
                    ...axiosConfig,
                    maxRedirects: 0, // Disable redirects
                    validateStatus: (status) => status < 400 || (status >= 300 && status < 400), // Accept redirects as valid
                };

                try {
                    const response = await this.axiosInstance.get(url, noRedirectConfig);

                    // If we get a redirect response, follow it manually
                    if (response.status >= 300 && response.status < 400 && response.headers.location) {
                        const redirectUrl = response.headers.location;
                        logObject.addStep('http_manual_redirect', {
                            from: url,
                            to: redirectUrl,
                            statusCode: response.status
                        });

                        // Follow the redirect manually with limited redirects
                        const redirectConfig = {
                            ...axiosConfig,
                            maxRedirects: 2, // Very limited redirects
                        };

                        const redirectResponse = await this.axiosInstance.get(redirectUrl, redirectConfig);
                        this.cacheProxyAgentAfterSuccess(redirectConfig);
                        return redirectResponse;
                    }

                    this.cacheProxyAgentAfterSuccess(axiosConfig);
                    return response;
                } catch (redirectError) {
                    // If manual redirect also fails, throw the original error
                    throw error;
                }
            }

            // Handle connection errors specifically
            if (error.message.includes('ECONNRESET') ||
                error.message.includes('socket hang up') ||
                error.code === 'ECONNRESET') {

                logObject.addStep('http_connection_error_retry', {
                    originalError: error.message,
                    retryReason: 'Connection error, retrying without proxy'
                });

                // Retry with modified config (disable proxy for this attempt)
                const retryConfig = {
                    ...axiosConfig,
                    httpAgent: null,
                    httpsAgent: null,
                    timeout: 10000, // Reduce timeout
                    maxRedirects: 3, // Reduce redirects
                };

                const retryResponse = await this.axiosInstance.get(url, retryConfig);
                // Note: No need to cache proxy agent here since proxy was disabled for this retry
                return retryResponse;
            }

            // Re-throw other errors
            throw error;
        }
    }

    /**
     * Bypass JavaScript challenge using CloudScraper
     * @param {string} url - URL to bypass
     * @param {Object} axiosConfig - Original axios configuration
     * @param {Object} logObject - Log object for tracking
     * @returns {Promise<Object>} Bypass result
     */
    async bypassJavaScriptChallengeWithCloudscraper(url, axiosConfig, logObject) {
        try {
            // Extract proxy configuration for CloudScraper
            let proxy = null;
            if (this.cachedProxy) {
                proxy = this.cachedProxy;
            }

            // Create options for CloudScraper
            const options = {
                userAgent: this.currentUserAgentString,
                headers: axiosConfig.headers,
                timeout: 30000 // Longer timeout for challenges
            };

            logObject.addStep('cloudscraper_bypass_attempt', {
                url: url,
                proxy: proxy?.id,
                userAgent: this.currentUserAgentString
            });

            // Use CloudScraper to bypass the challenge
            const cloudscraperResponse = await this.cloudscraperUtils.bypassWithRetry(url, options, proxy);

            logObject.addStep('cloudscraper_bypass_success', {
                statusCode: cloudscraperResponse.statusCode,
                contentLength: cloudscraperResponse.body ? cloudscraperResponse.body.length : 0
            });

            // Convert CloudScraper response to Axios-like response format
            const axiosLikeResponse = {
                status: cloudscraperResponse.statusCode,
                statusText: 'OK',
                headers: cloudscraperResponse.headers,
                data: cloudscraperResponse.body,
                config: axiosConfig,
                request: {}
            };

            return {
                success: true,
                response: axiosLikeResponse
            };

        } catch (error) {
            logObject.addStep('cloudscraper_bypass_error', {
                error: error.message,
                url: url
            });

            return {
                success: false,
                error: error.message
            };
        }
    }

    /**
     * Get error type for better debugging
     * @param {Error} error - Error object
     * @returns {string} Error type
     */
    getErrorType(error) {
        // Handle Axios-specific errors
        if (error.response) {
            return 'AXIOS_RESPONSE_ERROR'; // Server responded with error status
        }
        if (error.request) {
            return 'AXIOS_REQUEST_ERROR'; // Request was made but no response received
        }
        if (error.config) {
            return 'AXIOS_CONFIG_ERROR'; // Error in request configuration
        }

        // Network/connection errors
        if (error.message.includes('ECONNRESET')) {
            return 'CONNECTION_RESET';
        }
        if (error.message.includes('socket hang up')) {
            return 'SOCKET_HANG_UP';
        }
        if (error.message.includes('timeout')) {
            return 'TIMEOUT';
        }
        if (error.code === 'ECONNREFUSED') {
            return 'CONNECTION_REFUSED';
        }
        if (error.code === 'ENOTFOUND') {
            return 'DNS_ERROR';
        }
        return 'UNKNOWN';
    }

    /**
     * Create axios configuration with proxy and headers
     * @param {Object} proxy - Proxy configuration
     * @returns {Object} Axios configuration
     */
    createAxiosConfig(proxy, responseType = 'text') {
        const options = {
            timeout: this.timeout,
            withCredentials: true,
            headers: {
                'User-Agent': this.currentUserAgentString,
                'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
                'Accept-Language': 'ko-KR,ko;q=0.9,en;q=0.8',
                'Accept-Encoding': 'gzip, deflate, br',
                'Upgrade-Insecure-Requests': '1',
                'Cache-Control': 'max-age=0'
            },
            maxRedirects: 10,
            decompress: true,
            validateStatus: (status) => status < 400, // Only reject 4xx and 5xx
            responseType: responseType // Ensure we get text response
        };

        // Only use proxy from the second attempt onwards (attempt > 1)
        if (this.requestCounter > 1 && proxy && this.isProxyAvailable(proxy)) {
            const agent = this.proxyManager.createProxyAgent(proxy);
            options.httpAgent = agent;
            options.httpsAgent = agent;
            options.proxy = false;
            logger.debug(`Axios config with proxy agent for: ${proxy.id} (attempt #${this.requestCounter})`);
        } else if (this.requestCounter === 1) {
            logger.debug(`First attempt - no proxy used (attempt #${this.requestCounter})`);
        } else {
            logger.debug(`No proxy available for attempt #${this.requestCounter}`);
        }

        return options;
    }

    /**
     * Extract product data from HTML using JSON-LD and selectors
     * @param {Object} $ - Cheerio instance
     * @param {Object} strategy - Strategy object
     * @param {string} url - Original URL
     * @param {Object} logObject - Log object for tracking
     * @param {string} responseHost - Response host
     * @returns {Object} Extracted product data
     */
    extractDataFromHtml($, strategy, url, logObject) {
        const selectors = strategy.getSelectors();
        const domain = strategy.domain;
        const jsonLdMapping = strategy.getJsonLdMapping();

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

        // Extract JSON-LD data from script tags
        const extractJsonLd = () => {
            const jsonLdData = [];
            $('script[type="application/ld+json"]').each((i, elem) => {
                try {
                    const data = JSON.parse($(elem).text());
                    if (Array.isArray(data)) {
                        jsonLdData.push(...data);
                    } else {
                        jsonLdData.push(data);
                    }
                } catch (error) {
                    logger.error('Error parsing JSON-LD:', error);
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
            const images = [];
            $(selector).each((i, elem) => {
                const src = $(elem).attr('src') || $(elem).attr('data-src') || $(elem).attr('data-lazy-src');
                if (src) {
                    images.push(src.startsWith('//') ? `https:${src}` : src);
                }
            });
            return images;
        };

        const getUrl = () => {
            try {
                const urlObj = new URL(url);
                return urlObj;
            } catch (error) {
                logger.error('Invalid URL:', url);
                return null;
            }
        };

        const urlObj = getUrl();
        const jsonLdData = extractJsonLd();

        logObject.addStep('json_ld_data', {
            jsonLdData: jsonLdData
        });


        logObject.addStep('start_product_data_extraction');
        // Find product data from JSON-LD
        const productJsonLd = jsonLdData.find(data =>
            data['@type'] === 'Product' ||
            data['@type'] === 'ItemPage' ||
            (data['@graph'] && data['@graph'].find(item => item['@type'] === 'Product'))
        );

        let productInfo = {};

        if (productJsonLd && Object.keys(jsonLdMapping).length > 0) {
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

        logObject.addStep('product_data_extraction_done', {
            productInfo: productInfo
        });

        logObject.addStep('start_categories_extraction');
        let categories = strategy.getCategories(jsonLdData);
        logObject.addStep('categories_extraction_done', {
            categories: categories
        });

        logObject.addStep('start_metadata_extraction', {
            productInfo: productInfo
        });
        const metadata = strategy.getMetadata($, productInfo, url, url);

        logObject.addStep('metadata_extraction_done', {
            metadata: metadata
        });

        // Fallback to CSS selectors if JSON-LD data is incomplete
        return {
            name: productInfo.name || getText(selectors.name) || '',
            description: productInfo.description || getText(selectors.description) || '',
            stock: productInfo.availability ? (productInfo.availability.includes('InStock') ? 1 : 0) : (getText(selectors.stock) ? 1 : 0),
            domain: domain,
            sku: productInfo.sku || getText(selectors.sku) || '',
            brand: productInfo.brand || getText(selectors.brand) || '',
            image: productInfo.image || getImages(selectors.mainImage)[0] || '',
            sku_images: getImages(selectors.skuImages) || [],
            thumbnails: productInfo.thumbnails || getImages(selectors.thumbnails) || [],
            price: strategy.getPrice(productInfo.price || getText(selectors.price) || ''),
            currency: productInfo.currency || 'KRW',
            url: url,
            url_crawl: url,
            base_url: urlObj ? `${urlObj.protocol}//${urlObj.host}` : '',
            store_name: domain,
            show_free_shipping: getText(selectors.freeShipping) ? 1 : 0,
            meta_url: metadata.metaUrl,
            product_id: metadata.productId,
            item_id: metadata.itemId,
            vendor_id: metadata.vendorItemId,
            images: [],
            text: '',
            iframes: [],
            gifs: [],
            categories: categories
        };
    }

    /**
     * Check if product data is valid and meaningful
     * @param {Object} productData - Extracted product data
     * @returns {boolean} True if data is valid
     */
    isValidProductData(productData) {
        // Check if we have at least name and price
        const hasName = productData.name && productData.name.length > 0;
        const hasPrice = productData.price && productData.price.length > 0;

        // Check if content is not just error messages or empty
        const hasImages = productData.thumbnails && productData.thumbnails.length > 0;

        return hasName && (hasPrice || hasImages);
    }

    /**
     * Check if error indicates blocking or protection
     * @param {Error} error - Error object
     * @returns {boolean} True if error indicates blocking
     */
    isBlockingError(error) {
        const blockingStatuses = [403, 406, 429, 503];
        const blockingMessages = ['blocked', 'captcha', 'cloudflare', 'rate limit', 'access denied', 'bot detection'];

        // Check status code (Axios response error)
        if (error.response && blockingStatuses.includes(error.response.status)) {
            return true;
        }

        // Check error message
        const errorMessage = error.message.toLowerCase();
        const isBlocked = blockingMessages.some(msg => errorMessage.includes(msg));

        // Connection errors might indicate proxy/network issues, not blocking
        const isConnectionError = errorMessage.includes('econnreset') ||
            errorMessage.includes('socket hang up') ||
            error.code === 'ECONNRESET';

        return isBlocked && !isConnectionError;
    }

    /**
     * Check if error indicates proxy failure (not website issue)
     * @param {Error} error - Error object
     * @returns {boolean} True if error indicates proxy failure
     */
    isProxyFailure(error) {
        const proxyFailureStatuses = [407, 502, 503, 504]; // Proxy auth, bad gateway, service unavailable, gateway timeout
        const proxyFailureMessages = [
            'proxy authentication required',
            'bad gateway',
            'proxy error',
            'tunnel connection failed',
            'econnrefused',
            'enotfound',
            'etimedout',
            'econnreset',
            'socket hang up',
            'network error',
            'connection refused',
            'timeout'
        ];

        // Handle Axios-specific error types
        if (error.request && !error.response) {
            return true; // Request was made but no response received (likely proxy issue)
        }

        // Check status code (Axios response error)
        if (error.response && proxyFailureStatuses.includes(error.response.status)) {
            return true;
        }

        // Check error code
        if (error.code && ['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'ECONNRESET'].includes(error.code)) {
            return true;
        }

        // Check error message
        const errorMessage = error.message.toLowerCase();
        return proxyFailureMessages.some(msg => errorMessage.includes(msg));
    }

    /**
     * Check if URL is likely to need JavaScript rendering
     * @param {string} url - URL to check
     * @returns {boolean} True if likely needs JavaScript
     */
    likelyNeedsJavaScript(url) {
        const jsRequiredPatterns = [
            /spa\./,
            /app\./,
            /admin\./,
            /dashboard/,
            /ajax/,
            /api\./
        ];

        return jsRequiredPatterns.some(pattern => pattern.test(url));
    }

    /**
     * Get HTTP crawler statistics
     * @returns {Object} Statistics
     */
    getStats() {
        const proxyStats = this.proxyManager.getProxyStats();

        return {
            timeout: this.timeout,
            maxRedirects: this.maxRedirects,
            userAgent: this.userAgent.toString(),
            requestCounter: this.requestCounter,
            proxyStats: proxyStats,
            cachedProxy: this.cachedProxy?.id || null,
            hasCachedAgent: !!this.cachedProxyAgent
        };
    }

    /**
     * Check if HTML contains JavaScript redirect or anti-bot protection
     * @param {string} html - HTML content to check
     * @returns {boolean} True if contains JavaScript redirect
     */
    isJavaScriptRedirectPage(html) {
        // First check if this is likely a complete HTML page
        if (this.isCompleteHtmlPage(html)) {
            console.log("DEBUG: Detected complete HTML page, not a redirect");
            return false;
        }

        // Check for minimal HTML with script tags (common in anti-bot pages)
        const minimalHtmlPattern = /^\s*<html[^>]*>\s*<body[^>]*>\s*<script[^>]*>/i;

        // Check for anti-bot protection patterns (but be more specific)
        const antiBotPatterns = [
            /checking your browser/i,
            /cloudflare/i,
            /ddos.*protection/i,
            /bot.*protection/i,
            /please.*wait/i,
            /redirecting/i,
            /ray.*id/i, // Cloudflare ray ID
            /cf-browser-verification/i,
            /attention.*required/i
        ];

        // Check for redirect-specific patterns
        const redirectPatterns = [
            /window\.location\.href\s*=/i,
            /window\.location\.replace/i,
            /document\.location\s*=/i,
            /location\.href\s*=/i,
            /meta.*refresh/i
        ];

        // Check for minimal HTML structure (like the example provided)
        if (minimalHtmlPattern.test(html)) {
            console.log("DEBUG: Detected minimal HTML pattern");
            return true;
        }

        // Check for very short pages with scripts AND redirect patterns
        if (html.length < 2000 && html.includes('<script')) {
            const hasRedirectPattern = redirectPatterns.some(pattern => pattern.test(html));
            const hasAntiBotPattern = antiBotPatterns.some(pattern => pattern.test(html));

            if (hasRedirectPattern || hasAntiBotPattern) {
                console.log("DEBUG: Detected short page with redirect/anti-bot patterns");
                return true;
            }
        }

        // Check for anti-bot patterns only if they appear multiple times or with specific context
        const antiBotMatches = antiBotPatterns.filter(pattern => pattern.test(html));
        if (antiBotMatches.length >= 2) {
            console.log("DEBUG: Detected multiple anti-bot patterns");
            return true;
        }

        // Check for redirect patterns
        const redirectMatches = redirectPatterns.filter(pattern => pattern.test(html));
        if (redirectMatches.length > 0) {
            console.log("DEBUG: Detected redirect patterns");
            return true;
        }

        return false;
    }

    /**
     * Check if HTML is a complete page (not a redirect)
     * @param {string} html - HTML content to check
     * @returns {boolean} True if this is a complete HTML page
     */
    isCompleteHtmlPage(html) {
        // Check for typical product page indicators
        const productPageIndicators = [
            /<title>/i,
            /<meta.*description/i,
            /<meta.*keywords/i,
            /<h1>/i,
            /<h2>/i,
            /<div.*class/i,
            /<script.*type.*application\/ld\+json/i,
            /<img.*src/i,
            /<form/i,
            /<input/i,
            /<button/i
        ];

        // Nếu tồn tại thẻ <script> chứa window.location.href thì trả về false
        if (/<script[^>]*>[\s\S]*?window\.location\.href[\s\S]*?<\/script>/i.test(html)) {
            return false;
        }

        // Check for content length - complete pages are usually longer
        if (html.length > 5000) {
            return true;
        }

        // Check for multiple product page indicators
        const indicatorMatches = productPageIndicators.filter(pattern => pattern.test(html));
        if (indicatorMatches.length >= 3) {
            return true;
        }

        // Check for JSON-LD data (strong indicator of complete page)
        if (html.includes('application/ld+json')) {
            return true;
        }

        // Check for typical product page content
        const productContentPatterns = [
            /price/i,
            /product/i,
            /description/i,
            /reviews/i,
            /rating/i,
            /cart/i,
            /buy/i,
            /order/i
        ];

        const contentMatches = productContentPatterns.filter(pattern => pattern.test(html));
        if (contentMatches.length >= 3) {
            return true;
        }

        return false;
    }

    /**
     * Handle JavaScript redirect by extracting and following redirect URL
     * @param {string} originalUrl - Original URL
     * @param {string} html - HTML content
     * @param {Object} strategy - Crawler strategy
     * @param {Object} logObject - Log object for tracking
     * @returns {Promise<Object>} Redirect result
     */
    async handleJavaScriptRedirect(originalUrl, html, strategy, logObject) {
        try {
            // Use cached axios config to maintain same IP and UserAgent
            const axiosConfig = this.cachedAxiosConfig || this.createAxiosConfig(this.cachedProxy);

            logObject.addStep('js_redirect_maintaining_session', {
                userAgent: this.currentUserAgentString,
                isMobile: strategy?.isMobile || false,
                proxyId: this.cachedProxy?.id,
                proxyIP: this.cachedProxy ? `${this.cachedProxy.host}:${this.cachedProxy.port}` : 'no-proxy',
                reason: 'Using cached config to maintain same IP and UserAgent'
            });

            // Parse HTML to look for redirect clues
            const $ = cheerio.load(html);

            // Look for meta refresh tags
            const metaRefresh = $('meta[http-equiv="refresh"]').attr('content');
            if (metaRefresh) {
                const match = metaRefresh.match(/url=(.+)$/i);
                if (match) {
                    const redirectUrl = this.resolveUrl(originalUrl, match[1]);
                    logObject.addStep('meta_refresh_redirect', { redirectUrl });
                    return await this.followRedirect(redirectUrl, axiosConfig, strategy, logObject);
                }
            }

            // Look for script tags that might contain redirect URLs
            const scripts = $('script');
            for (let i = 0; i < scripts.length; i++) {
                const scriptContent = $(scripts[i]).html();
                if (scriptContent) {
                    const redirectUrl = this.extractRedirectUrlFromScript(scriptContent, originalUrl);
                    console.log("handleJavaScriptRedirectScriptRedirectUrl", redirectUrl);
                    if (redirectUrl) {
                        logObject.addStep('script_redirect_found', { redirectUrl });
                        return await this.followRedirect(redirectUrl, axiosConfig, strategy, logObject);
                    }
                }
            }

            // Try to make a request to the script sources to see if they contain redirect info
            const scriptSrcs = $('script[src]').map((i, el) => $(el).attr('src')).get();
            for (const src of scriptSrcs) {
                if (originalUrl.includes('coupang.com')) {
                    const isChallenge = this.cloudscraperUtils.isJavaScriptChallenge(originalUrl, 200);
                    console.log("handleJavaScriptRedirectIsChallenge", isChallenge);
                    if (isChallenge) {
                        console.log("handleJavaScriptRedirectJavaScriptChallenge", 1);
                        const challengeResponse = await this.bypassJavaScriptChallengeWithCloudscraper(originalUrl, html, strategy, logObject);
                        if (challengeResponse.success) {
                            console.log("handleJavaScriptRedirectJavaScriptChallengeSuccess", challengeResponse);
                            return challengeResponse;
                        }
                    }
                }
                const scriptUrl = this.resolveUrl(originalUrl, src);
                const scriptResponse = await this.makeHttpRequest(scriptUrl, axiosConfig, logObject);
                try {
                    const redirectUrl = this.extractRedirectUrlFromScript(scriptResponse.data, originalUrl);
                    if (redirectUrl) {
                        logObject.addStep('external_script_redirect', { scriptUrl, redirectUrl });
                        return await this.followRedirect(redirectUrl, axiosConfig, strategy, logObject);
                    } else {
                        const $ = cheerio.load(scriptResponse.data);
                        logObject.addStep('start_product_data_extraction_after_redirect');
                        const productData = this.extractDataFromHtml($, strategy, originalUrl, logObject);
                        logObject.addStep('product_data_extraction_after_redirect_done', {
                            productData: productData
                        });
                        if (this.isValidProductData(productData)) {
                            logObject.addStep('retry_success', { method: 'http' });
                            return {
                                success: true,
                                data: productData,
                                method: 'http'
                            };
                        }
                    }
                } catch (scriptError) {
                    // Continue to next script if this one fails
                    logObject.addStep('script_load_failed', { scriptUrl, error: scriptError.message });
                }
            }

            // If no redirect found, wait a bit and try the original URL again
            // This handles cases where the page might be loading content dynamically
            await this.delay(2000);
            logObject.addStep('retry_after_delay', { reason: 'No redirect found, retrying original URL' });

            const retryResponse = await this.makeHttpRequest(originalUrl, axiosConfig, logObject);
            if (retryResponse.data && !this.isJavaScriptRedirectPage(retryResponse.data)) {
                // Parse the new response
                const $ = cheerio.load(retryResponse.data);
                logObject.addStep('start_product_data_extraction_after_redirect');
                const productData = this.extractDataFromHtml($, strategy, originalUrl, logObject);
                logObject.addStep('product_data_extraction_after_redirect_done', {
                    productData: productData
                });

                if (this.isValidProductData(productData)) {
                    logObject.addStep('retry_success', { method: 'http' });
                    return {
                        success: true,
                        data: productData,
                        method: 'http'
                    };
                }
            }

            return {
                success: false,
                error: 'Could not handle JavaScript redirect',
                method: 'http'
            };

        } catch (error) {
            logObject.addStep('js_redirect_error', { error: error.message });
            return {
                success: false,
                error: `JavaScript redirect handling failed: ${error.message}`,
                method: 'http'
            };
        }
    }

    /**
     * Extract redirect URL from JavaScript code
     * @param {string} scriptContent - JavaScript code
     * @param {string} baseUrl - Base URL for resolving relative URLs
     * @returns {string|null} Redirect URL if found
     */
    extractRedirectUrlFromScript(scriptContent, baseUrl) {
        // Common redirect patterns in JavaScript
        const redirectPatterns = [
            /window\.location\.href\s*=\s*["']([^"']+)["']/i,
            /window\.location\.replace\s*\(\s*["']([^"']+)["']\s*\)/i,
            /document\.location\s*=\s*["']([^"']+)["']/i,
            /location\.href\s*=\s*["']([^"']+)["']/i,
            /top\.location\s*=\s*["']([^"']+)["']/i,
            /window\.location\s*=\s*["']([^"']+)["']/i,
            /location\.replace\s*\(\s*["']([^"']+)["']\s*\)/i,
            /window\.open\s*\(\s*["']([^"']+)["']/i
        ];

        const scriptSrcPattern = /<script[^>]+src=["']([^"']+)["']/i;
        const srcMatch = scriptContent.match(scriptSrcPattern);
        if (srcMatch && srcMatch[1]) {
            return this.resolveUrl(baseUrl, srcMatch[1]);
        }

        for (const pattern of redirectPatterns) {
            const match = scriptContent.match(pattern);
            if (match && match[1]) {
                return this.resolveUrl(baseUrl, match[1]);
            }
        }

        return null;
    }

    /**
     * Follow a redirect URL using cached axios config
     * @param {string} redirectUrl - URL to follow
     * @param {Object} axiosConfig - Cached axios configuration
     * @param {Object} strategy - Crawler strategy
     * @param {Object} logObject - Log object for tracking
     * @param {number} nestedCount - Number of nested redirects
     * @returns {Promise<Object>} Redirect result
     */
    async followRedirect(redirectUrl, axiosConfig, strategy, logObject, nestedCount = 0) {
        try {
            logObject.addStep('following_redirect', {
                redirectUrl,
                maintainedUserAgent: this.currentUserAgentString,
                isMobile: strategy?.isMobile || false,
                maintainedProxyId: this.cachedProxy?.id,
                maintainedProxyIP: this.cachedProxy ? `${this.cachedProxy.host}:${this.cachedProxy.port}` : 'no-proxy',
                maintainedProxy: (axiosConfig.httpsAgent || axiosConfig.httpAgent) ? 'yes' : 'no'
            });

            console.log("followRedirectURL", redirectUrl);

            // Make request to the redirect URL using the same config
            const response = await this.makeHttpRequest(redirectUrl, axiosConfig, logObject);

            // const filePath = FileUtils.saveHtmlToFile('follow-redirect', response, logObject);
            console.log("followRedirectFilePath", filePath);

            // Check if this is also a redirect page
            if (this.isJavaScriptRedirectPage(response.data)) {
                console.log("folledRedirectNestedCount", nestedCount);

                logObject.addStep('nested_redirect_detected', {
                    reason: 'Redirect URL also contains JavaScript redirect'
                });

                if (nestedCount > 3) {
                    logObject.addStep('nested_redirect_not_supported', {
                        reason: 'Nested JavaScript redirects not supported',
                        nestedCount: nestedCount
                    });
                    return {
                        success: false,
                        error: 'Nested JavaScript redirects not supported',
                        method: 'http'
                    };
                } else {
                    nestedCount++;
                    const scripts = $('script');
                    for (let i = 0; i < scripts.length; i++) {
                        const scriptContent = $(scripts[i]).html();
                        if (scriptContent) {
                            const redirectUrl = this.extractRedirectUrlFromScript(scriptContent, originalUrl);
                            console.log("script_redirect_found", redirectUrl);
                            if (redirectUrl) {
                                logObject.addStep('script_redirect_found', { redirectUrl });
                                return await this.followRedirect(redirectUrl, axiosConfig, strategy, logObject, nestedCount);
                            }
                        }
                    }
                    const scriptSrcs = $('script[src]').map((i, el) => $(el).attr('src')).get();
                    for (const src of scriptSrcs) {
                        const scriptUrl = this.resolveUrl(originalUrl, src);
                        console.log("followRedirectScriptSrc", scriptUrl);
                        const scriptResponse = await this.makeHttpRequest(scriptUrl, axiosConfig, logObject);
                        try {
                            const redirectUrl = this.extractRedirectUrlFromScript(scriptResponse.data, originalUrl);
                            console.log("followRedirectScriptSrcRedirectUrl", redirectUrl);
                            if (redirectUrl) {
                                logObject.addStep('external_script_redirect', { scriptUrl, redirectUrl });
                                return await this.followRedirect(redirectUrl, axiosConfig, strategy, logObject, nestedCount);
                            }
                        } catch (scriptError) {
                            // Continue to next script if this one fails
                            logObject.addStep('script_load_failed', { scriptUrl, error: scriptError.message });
                        }
                    }
                }
            }

            // Parse the redirected page
            const $ = cheerio.load(response.data);
            logObject.addStep('start_data_extraction_after_redirect');
            const productData = this.extractDataFromHtml($, strategy, redirectUrl, logObject);
            logObject.addStep('data_extraction_after_redirect_done', {
                productData: productData
            });

            if (this.isValidProductData(productData)) {
                logObject.addStep('redirect_success', { method: 'http' });
                return {
                    success: true,
                    data: productData,
                    method: 'http'
                };
            } else {
                return {
                    success: false,
                    error: 'No valid product data after redirect',
                    method: 'http'
                };
            }

        } catch (error) {
            logObject.addStep('redirect_error', { error: error.message });
            return {
                success: false,
                error: `Redirect failed: ${error.message}`,
                method: 'http'
            };
        }
    }

    /**
     * Resolve relative URL to absolute URL
     * @param {string} baseUrl - Base URL
     * @param {string} relativeUrl - Relative URL
     * @returns {string} Absolute URL
     */
    resolveUrl(baseUrl, relativeUrl) {
        try {
            return new URL(relativeUrl, baseUrl).href;
        } catch (error) {
            logger.error('Failed to resolve URL:', { baseUrl, relativeUrl, error: error.message });
            return relativeUrl;
        }
    }

    /**
     * Delay for specified milliseconds
     * @param {number} ms - Milliseconds to delay
     * @returns {Promise} Promise that resolves after delay
     */
    delay(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    /**
     * Clear session cache
     */
    clearSessionCache() {
        this.cachedAxiosConfig = null;
        this.cachedProxy = null;
        this.cachedProxyAgent = null;
        // Reset UserAgent to desktop as default
        this.currentUserAgentString = this.desktopUserAgentString;
    }

    /**
     * Reset proxy failures (give failed proxies another chance)
     */
    resetProxyFailures() {
        this.proxyManager.resetProxyFailures();
        logger.info('Proxy failures have been reset - all proxies are available again');
    }
}

export default HttpCrawlerServiceAxios; 