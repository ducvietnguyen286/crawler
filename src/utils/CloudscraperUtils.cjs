const cloudscraper = require('cloudscraper');
const UserAgent = require('user-agents');
const { CookieJar } = require('tough-cookie');
const logger = require('./loggerCJS.cjs');

class CloudscraperUtils {
    constructor() {
        this.timeout = 45000; // Even longer timeout for auto-reload challenges
        this.maxRetries = 4; // More retries for complex challenges
        this.userAgent = new UserAgent();
        this.cookieJar = new CookieJar();
    }

    /**
     * Get or create mobile UserAgent string
     * @returns {string} Mobile UserAgent string
     */
    getMobileUserAgent() {
        const mobileUserAgent = new UserAgent({ deviceCategory: 'mobile' });
        return mobileUserAgent.toString();
    }

    /**
     * Get desktop UserAgent string
     * @returns {string} Desktop UserAgent string
     */
    getDesktopUserAgent() {
        return this.userAgent.toString();
    }

    /**
 * Bypass JavaScript challenge using cloudscraper
 * @param {string} url - URL to access
 * @param {Object} options - Request options
 * @param {Object} proxy - Proxy configuration (optional)
 * @returns {Promise<Object>} Response with bypassed challenge
 */
    async bypassJavaScriptChallenge(url, options = {}, proxy = null) {
        const userAgent = options.userAgent || this.getDesktopUserAgent();

        const config = {
            url,
            method: 'GET',
            jar: this.cookieJar,
            timeout: this.timeout,
            headers: {
                'User-Agent': userAgent,
                'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
                'Accept-Language': 'ko-KR,ko;q=0.9,en;q=0.8',
                'Accept-Encoding': 'gzip, deflate, br',
                'Upgrade-Insecure-Requests': '1',
                'Cache-Control': 'max-age=0',
                'Connection': 'keep-alive',
                ...options.headers
            },
            resolveWithFullResponse: true,
            // CloudScraper specific options for better challenge handling
            challengesToSolve: 3, // Allow up to 3 challenges
            delay: 5000, // Wait 5 seconds between challenges
            ...options
        };

        // Add proxy if provided
        if (proxy) {
            if (proxy.username && proxy.password) {
                config.proxy = `http://${proxy.username}:${proxy.password}@${proxy.host}:${proxy.port}`;
            } else {
                config.proxy = `http://${proxy.host}:${proxy.port}`;
            }
        }

        try {
            logger.debug(`CloudScraper: Attempting to bypass JavaScript challenge for ${url}`);
            const response = await cloudscraper(config);

            logger.debug(`CloudScraper: Successfully bypassed challenge for ${url}`, {
                statusCode: response.statusCode,
                contentLength: response.body ? response.body.length : 0,
                hasContent: response.body && response.body.length > 1000
            });

            return {
                success: true,
                statusCode: response.statusCode,
                headers: response.headers,
                body: response.body,
                cookies: await this.getCookiesFromJar(url)
            };
        } catch (error) {
            logger.error(`CloudScraper: Failed to bypass challenge for ${url}:`, error.message);
            throw error;
        }
    }

    /**
     * Get cookies from cookie jar for a specific URL
     * @param {string} url - URL to get cookies for
     * @returns {Promise<Array>} Array of cookies
     */
    async getCookiesFromJar(url) {
        try {
            const cookies = await this.cookieJar.getCookies(url);
            return cookies.map(cookie => ({
                name: cookie.key,
                value: cookie.value,
                domain: cookie.domain,
                path: cookie.path,
                expires: cookie.expires,
                httpOnly: cookie.httpOnly,
                secure: cookie.secure
            }));
        } catch (error) {
            logger.error('Error getting cookies from jar:', error.message);
            return [];
        }
    }

    /**
     * Set cookies in cookie jar
     * @param {Array} cookies - Array of cookie objects
     * @param {string} url - URL to set cookies for
     */
    async setCookiesInJar(cookies, url) {
        try {
            for (const cookie of cookies) {
                await this.cookieJar.setCookie(`${cookie.name}=${cookie.value}`, url);
            }
        } catch (error) {
            logger.error('Error setting cookies in jar:', error.message);
        }
    }

    /**
     * Check if a response indicates a JavaScript challenge
     * @param {string} html - HTML content to check
     * @param {number} statusCode - HTTP status code
     * @returns {boolean} True if challenge detected
     */
    isJavaScriptChallenge(html, statusCode = 200) {
        // Common Cloudflare challenge indicators
        const challengePatterns = [
            /checking your browser/i,
            /cloudflare/i,
            /ray id/i,
            /cf-browser-verification/i,
            /ddos protection/i,
            /bot protection/i,
            /please wait/i,
            /redirecting/i,
            /challenge/i,
            /security check/i,
            /attention required/i,
            /just a moment/i
        ];

        // Check for challenge-specific status codes
        const challengeStatusCodes = [503, 403, 429];
        if (challengeStatusCodes.includes(statusCode)) {
            return true;
        }

        // Check for very short pages with challenge patterns
        if (html && html.length < 5000) {
            const challengeMatches = challengePatterns.filter(pattern => pattern.test(html));
            if (challengeMatches.length >= 1) {
                return true;
            }
        }

        // Check for minimal HTML with script tags (common in challenge pages)
        const minimalHtmlPattern = /^\s*<html[^>]*>\s*<head[^>]*>[\s\S]*?<script[^>]*>/i;
        if (html && minimalHtmlPattern.test(html) && html.length < 3000) {
            return true;
        }

        // Check for specific challenge patterns like the one shown
        if (html && this.isSpecificChallengePattern(html)) {
            return true;
        }

        // Check for Cloudflare-specific patterns
        if (html && (html.includes('cf-ray') || html.includes('cloudflare'))) {
            return true;
        }

        return false;
    }

    /**
     * Check for specific challenge patterns
     * @param {string} html - HTML content to check
     * @returns {boolean} True if specific challenge pattern detected
     */
    isSpecificChallengePattern(html) {
        // Pattern 1: Auto-reload challenge with XMLHttpRequest monitoring
        const autoReloadPattern = /location\.reload\(true\)/i;
        const xmlHttpRequestPattern = /XMLHttpRequest\.prototype\.send/i;
        const intervalPattern = /setInterval/i;

        if (autoReloadPattern.test(html) && xmlHttpRequestPattern.test(html) && intervalPattern.test(html)) {
            return true;
        }

        // Pattern 2: Challenge with script src containing specific parameters
        const challengeScriptPattern = /<script\s+src="[^"]*\/[a-zA-Z0-9]+\/[a-zA-Z0-9]+\/[^"]*\?v=[^"]*&t=[^"]*"/i;
        if (challengeScriptPattern.test(html)) {
            return true;
        }

        // Pattern 3: Very minimal HTML with only script tags
        const minimalWithScriptPattern = /^\s*<html>\s*<body>\s*<script[^>]*>/i;
        if (minimalWithScriptPattern.test(html) && html.length < 2000) {
            return true;
        }

        // Pattern 4: Challenge ID extraction pattern
        const challengeIdPattern = /var chlgeId = '';[\s\S]*scripts\[i\]\.src\.match/i;
        if (challengeIdPattern.test(html)) {
            return true;
        }

        return false;
    }

    /**
 * Attempt to bypass challenge with retry logic
 * @param {string} url - URL to access
 * @param {Object} options - Request options
 * @param {Object} proxy - Proxy configuration (optional)
 * @param {number} attempt - Current attempt number
 * @returns {Promise<Object>} Response with bypassed challenge
 */
    async bypassWithRetry(url, options = {}, proxy = null, attempt = 1) {
        try {
            const response = await this.bypassJavaScriptChallenge(url, options, proxy);

            // Check if we still got a challenge page
            if (this.isJavaScriptChallenge(response.body, response.statusCode)) {
                if (attempt < this.maxRetries) {
                    logger.warn(`CloudScraper: Still got challenge page, retrying (${attempt}/${this.maxRetries})`, {
                        statusCode: response.statusCode,
                        contentLength: response.body ? response.body.length : 0,
                        challengeType: this.getChallengeType(response.body)
                    });

                    // Use longer delay for auto-reload challenges
                    const isAutoReloadChallenge = this.isAutoReloadChallenge(response.body);
                    const delayTime = isAutoReloadChallenge ? 8000 * attempt : 2000 * attempt;

                    await this.delay(delayTime);
                    return await this.bypassWithRetry(url, options, proxy, attempt + 1);
                } else {
                    logger.error(`CloudScraper: Failed to bypass challenge after ${this.maxRetries} attempts`, {
                        finalStatusCode: response.statusCode,
                        finalContentLength: response.body ? response.body.length : 0,
                        challengeType: this.getChallengeType(response.body)
                    });
                    throw new Error('Failed to bypass JavaScript challenge after maximum retries');
                }
            }

            // Validate that we got meaningful content
            if (!response.body || response.body.length < 500) {
                if (attempt < this.maxRetries) {
                    logger.warn(`CloudScraper: Got minimal content, retrying (${attempt}/${this.maxRetries})`);
                    await this.delay(3000 * attempt);
                    return await this.bypassWithRetry(url, options, proxy, attempt + 1);
                }
            }

            return response;
        } catch (error) {
            if (attempt < this.maxRetries) {
                logger.warn(`CloudScraper: Error on attempt ${attempt}, retrying:`, error.message);
                await this.delay(1000 * attempt);
                return await this.bypassWithRetry(url, options, proxy, attempt + 1);
            }
            throw error;
        }
    }

    /**
     * Check if this is an auto-reload challenge
     * @param {string} html - HTML content
     * @returns {boolean} True if auto-reload challenge
     */
    isAutoReloadChallenge(html) {
        return html && html.includes('location.reload(true)') && html.includes('XMLHttpRequest.prototype.send');
    }

    /**
     * Get challenge type for logging
     * @param {string} html - HTML content
     * @returns {string} Challenge type
     */
    getChallengeType(html) {
        if (!html) return 'unknown';

        if (this.isAutoReloadChallenge(html)) {
            return 'auto-reload';
        }

        if (html.includes('cloudflare')) {
            return 'cloudflare';
        }

        if (html.includes('challenge')) {
            return 'generic-challenge';
        }

        if (html.length < 1000) {
            return 'minimal-page';
        }

        return 'unknown';
    }

    /**
     * Get cookies from a successful challenge bypass
     * @param {string} url - URL that was accessed
     * @param {Object} response - Response from cloudscraper
     * @returns {Array} Array of cookies
     */
    extractCookies(url, response) {
        if (response.cookies) {
            return response.cookies;
        }

        // Try to extract from headers
        const setCookieHeaders = response.headers['set-cookie'];
        if (setCookieHeaders) {
            return setCookieHeaders.map(cookie => {
                const [nameValue] = cookie.split(';');
                const [name, value] = nameValue.split('=');
                return { name: name.trim(), value: value.trim() };
            });
        }

        return [];
    }

    /**
     * Create a session with bypassed challenge
     * @param {string} url - URL to create session for
     * @param {Object} options - Request options
     * @param {Object} proxy - Proxy configuration (optional)
     * @param {boolean} isMobile - Whether to use mobile user agent
     * @returns {Promise<Object>} Session info with cookies and headers
     */
    async createBypassSession(url, options = {}, proxy = null, isMobile = false) {
        try {
            // Set appropriate user agent
            const userAgent = isMobile ? this.getMobileUserAgent() : this.getDesktopUserAgent();
            const sessionOptions = {
                ...options,
                userAgent: userAgent
            };

            const response = await this.bypassWithRetry(url, sessionOptions, proxy);
            const cookies = await this.getCookiesFromJar(url);

            return {
                success: true,
                cookies: cookies,
                userAgent: userAgent,
                headers: response.headers,
                cookieJar: this.cookieJar,
                sessionData: {
                    statusCode: response.statusCode,
                    finalUrl: url,
                    bypassed: true
                }
            };
        } catch (error) {
            return {
                success: false,
                error: error.message,
                sessionData: null
            };
        }
    }

    /**
     * Clear cookie jar
     */
    clearCookies() {
        this.cookieJar = new CookieJar();
    }

    /**
     * Get cookie jar instance
     * @returns {CookieJar} Cookie jar instance
     */
    getCookieJar() {
        return this.cookieJar;
    }

    /**
     * Set cookie jar instance
     * @param {CookieJar} cookieJar - Cookie jar to use
     */
    setCookieJar(cookieJar) {
        this.cookieJar = cookieJar;
    }

    /**
     * Get current user agent
     * @param {boolean} isMobile - Whether to get mobile user agent
     * @returns {string} User agent string
     */
    getCurrentUserAgent(isMobile = false) {
        return isMobile ? this.getMobileUserAgent() : this.getDesktopUserAgent();
    }

    /**
     * Delay utility
     * @param {number} ms - Milliseconds to delay
     * @returns {Promise} Promise that resolves after delay
     */
    delay(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    /**
     * Get statistics about the CloudScraper utility
     * @returns {Object} Statistics
     */
    getStats() {
        return {
            timeout: this.timeout,
            maxRetries: this.maxRetries,
            currentUserAgent: this.getDesktopUserAgent(),
            cookieCount: this.cookieJar.store ? Object.keys(this.cookieJar.store).length : 0
        };
    }
}

module.exports = CloudscraperUtils; 