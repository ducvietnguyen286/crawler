import moment from 'moment-timezone';
import { HttpsProxyAgent } from 'hpagent';
import { SocksProxyAgent } from 'socks-proxy-agent';
// Removed ES module import for logger; using CommonJS require below
import ct from 'countries-and-timezones';
import fs from 'fs';
import { fileURLToPath } from 'url';
import path from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Import logger using require to get CommonJS export with logEvent
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const logger = require('../utils/loggerCJS.cjs');

class ProxyManager {
    constructor() {
        this.proxyConfig = this.loadProxyConfig();
        this.proxies = this.proxyConfig.proxies;
        this.usedProxies = new Set();
        this.proxyFailures = new Map();
        this.maxFailures = this.proxyConfig.proxy_settings.max_failures;

        // Intelligent routing properties (merged from ProxyRouter)
        this.proxyUsage = new Map(); // Track usage per proxy
        this.proxyRouterFailures = new Map(); // Track failures per proxy for intelligent routing
        this.lastUsed = new Map(); // Track last used time per proxy

        // Start cleanup interval
        setInterval(() => {
            this.cleanupStats();
        }, 60 * 60 * 1000); // Clean every hour
    }

    loadProxyConfig() {
        try {
            const configPath = path.join(__dirname, '../../config/proxy-config.json');
            const configData = fs.readFileSync(configPath, 'utf8');
            return JSON.parse(configData);
        } catch (error) {
            logger.logEvent({
                level: 'error',
                service: 'ProxyManager',
                action: 'load_proxy_config_failed',
                message: 'Failed to load proxy configuration',
                error: { message: error.message, stack: error.stack }
            });
            return {};
        }
    }

    /**
     * INTELLIGENT PROXY SELECTION METHODS (merged from ProxyRouter)
     */

    /**
     * Select best proxy for a request using intelligent routing
     * @param {Array} availableProxies - Available proxy list
     * @param {string} url - Target URL
     * @returns {Object} Selected proxy
     */
    selectProxyForRequest(availableProxies, url) {
        if (!availableProxies || availableProxies.length === 0) {
            return null;
        }

        // Filter out inactive and failed proxies
        const activeProxies = availableProxies.filter(proxy => {
            if (!proxy.active) return false;

            // Check traditional failure count
            const traditionalFailures = this.proxyFailures.get(proxy.id) || 0;
            if (traditionalFailures >= this.maxFailures) return false;

            return true;
        });

        if (activeProxies.length === 0) {
            logger.logEvent({
                level: 'warn',
                service: 'ProxyManager',
                action: 'no_active_proxies',
                message: 'No active proxies found for intelligent selection',
                details: {}
            });
            return null;
        }

        // If only one proxy, return it
        if (activeProxies.length === 1) {
            const selectedProxy = activeProxies[0];
            this.recordProxyUsage(selectedProxy);
            return selectedProxy;
        }

        // Score proxies based on various factors
        const scoredProxies = activeProxies.map(proxy => {
            const score = this.calculateProxyScore(proxy, url);
            return { proxy, score };
        });

        // Sort by score (higher is better)
        scoredProxies.sort((a, b) => b.score - a.score);

        const selectedProxy = scoredProxies[0].proxy;
        this.recordProxyUsage(selectedProxy);

        logger.debug(`Intelligently selected proxy ${selectedProxy.host}:${selectedProxy.port} (score: ${scoredProxies[0].score.toFixed(2)}) for ${url}`);
        logger.logEvent({
            level: 'debug',
            service: 'ProxyManager',
            action: 'proxy_selected',
            message: `Intelligently selected proxy ${selectedProxy.host}:${selectedProxy.port} (score: ${scoredProxies[0].score.toFixed(2)}) for ${url}`,
            details: { proxy: selectedProxy, score: scoredProxies[0].score, url }
        });
        return selectedProxy;
    }

    /**
     * Calculate proxy score based on usage, failures, and other factors
     * @param {Object} proxy - Proxy configuration
     * @param {string} url - Target URL
     * @returns {number} Proxy score (higher is better)
     */
    calculateProxyScore(proxy, url) {
        let score = 100; // Base score

        const proxyKey = `${proxy.host}:${proxy.port}`;

        // Factor 1: Usage count (less used = higher score)
        const usageCount = this.proxyUsage.get(proxyKey) || 0;
        score -= usageCount * 5; // Penalty for heavy usage

        // Factor 2: Intelligent routing failure rate (fewer failures = higher score)
        const routingFailures = this.proxyRouterFailures.get(proxyKey) || 0;
        score -= routingFailures * 10; // Heavy penalty for failures

        // Factor 3: Traditional failure count
        const traditionalFailures = this.proxyFailures.get(proxy.id) || 0;
        score -= traditionalFailures * 15; // Very heavy penalty for traditional failures

        // Factor 4: Time since last use (longer = higher score)
        const lastUsed = this.lastUsed.get(proxyKey) || 0;
        const timeSinceLastUse = Date.now() - lastUsed;
        score += Math.min(timeSinceLastUse / 1000, 50); // Up to 50 points for cooldown

        // Factor 5: Country preference for certain domains
        const domain = this.extractDomain(url);
        if (this.isCountryPreferred(domain, proxy.country)) {
            score += 20; // Bonus for country match
        }

        // Factor 6: Proxy id preference
        if (proxy.id === 'brightdata-proxy') {
            score += 10; // Preference for brightdata proxies
        }

        // Factor 7: Korean proxy preference (legacy behavior)
        if (proxy.country === 'KR') {
            score += 15; // Bonus for Korean proxies
        }

        return Math.max(score, 0); // Ensure non-negative score
    }

    /**
     * Record proxy usage for intelligent routing
     * @param {Object} proxy - Proxy configuration
     */
    recordProxyUsage(proxy) {
        const proxyKey = `${proxy.host}:${proxy.port}`;

        // Update usage count
        const currentUsage = this.proxyUsage.get(proxyKey) || 0;
        this.proxyUsage.set(proxyKey, currentUsage + 1);

        // Update last used time
        this.lastUsed.set(proxyKey, Date.now());

        // Also add to traditional used proxies set
        this.usedProxies.add(proxy.id);
    }

    /**
     * Record proxy failure for intelligent routing
     * @param {Object} proxy - Proxy configuration
     * @param {string} error - Error message
     */
    recordProxyFailure(proxy, error) {
        if (!proxy) return;

        const proxyKey = `${proxy.host}:${proxy.port}`;

        // Update intelligent routing failure count
        const currentFailures = this.proxyRouterFailures.get(proxyKey) || 0;
        this.proxyRouterFailures.set(proxyKey, currentFailures + 1);

        // Also record in traditional failure tracking
        this.markProxyAsFailed(proxy.id);

        logger.logEvent({
            level: 'warn',
            service: 'ProxyManager',
            action: 'proxy_routing_failure',
            message: `Recorded intelligent routing failure for proxy ${proxyKey}`,
            details: { proxy: proxyKey, error }
        });

        // Reset failure count after some time
        setTimeout(() => {
            const failures = this.proxyRouterFailures.get(proxyKey) || 0;
            if (failures > 0) {
                this.proxyRouterFailures.set(proxyKey, Math.max(0, failures - 1));
            }
        }, 300000); // Reset 1 failure every 5 minutes
    }

    /**
     * Record proxy success for intelligent routing
     * @param {Object} proxy - Proxy configuration
     */
    recordProxySuccess(proxy) {
        if (!proxy) return;

        const proxyKey = `${proxy.host}:${proxy.port}`;

        // Reduce intelligent routing failure count on success
        const currentFailures = this.proxyRouterFailures.get(proxyKey) || 0;
        if (currentFailures > 0) {
            this.proxyRouterFailures.set(proxyKey, currentFailures - 1);
        }
    }

    /**
     * Extract domain from URL
     * @param {string} url - URL
     * @returns {string} Domain
     */
    extractDomain(url) {
        try {
            return new URL(url).hostname.toLowerCase();
        } catch (error) {
            return '';
        }
    }

    /**
     * Check if country is preferred for a domain
     * @param {string} domain - Domain name
     * @param {string} country - Country code
     * @returns {boolean} True if country is preferred
     */
    isCountryPreferred(domain, country) {
        const countryPreferences = {
            'coupang.com': ['KR'],
            'naver.com': ['KR'],
            '11st.co.kr': ['KR'],
            'gmarket.co.kr': ['KR'],
            'auction.co.kr': ['KR'],
            'rakuten.co.jp': ['JP'],
            'amazon.co.jp': ['JP'],
            'yahoo.co.jp': ['JP'],
            'shopee.vn': ['VN'],
            'tiki.vn': ['VN'],
            'lazada.vn': ['VN']
        };

        // Check exact domain match
        if (countryPreferences[domain]) {
            return countryPreferences[domain].includes(country);
        }

        // Check if domain contains country-specific patterns
        if (domain.includes('.kr') || domain.includes('korea')) {
            return country === 'KR';
        }
        if (domain.includes('.jp') || domain.includes('japan')) {
            return country === 'JP';
        }
        if (domain.includes('.vn') || domain.includes('vietnam')) {
            return country === 'VN';
        }

        return false;
    }

    /**
     * Get intelligent routing statistics
     * @returns {Object} Proxy routing statistics
     */
    getIntelligentRoutingStats() {
        const stats = {
            totalProxies: this.proxyUsage.size,
            usage: {},
            routingFailures: {},
            lastUsed: {}
        };

        // Convert Maps to Objects for easier reading
        for (const [proxyKey, usage] of this.proxyUsage) {
            stats.usage[proxyKey] = usage;
        }

        for (const [proxyKey, failures] of this.proxyRouterFailures) {
            stats.routingFailures[proxyKey] = failures;
        }

        for (const [proxyKey, lastUsed] of this.lastUsed) {
            stats.lastUsed[proxyKey] = new Date(lastUsed).toISOString();
        }

        return stats;
    }

    /**
     * Reset intelligent routing statistics
     */
    resetIntelligentRoutingStats() {
        this.proxyUsage.clear();
        this.proxyRouterFailures.clear();
        this.lastUsed.clear();
        logger.logEvent({
            level: 'info',
            service: 'ProxyManager',
            action: 'intelligent_routing_stats_reset',
            message: 'Intelligent proxy routing statistics reset',
            details: {}
        });
    }

    /**
     * Clean up old statistics
     */
    cleanupStats() {
        const now = Date.now();
        const maxAge = 24 * 60 * 60 * 1000; // 24 hours

        // Clean up old last used entries
        for (const [proxyKey, lastUsed] of this.lastUsed) {
            if (now - lastUsed > maxAge) {
                this.lastUsed.delete(proxyKey);
                this.proxyUsage.delete(proxyKey);
                // Keep failures for longer to avoid reusing bad proxies
            }
        }
    }

    /**
     * EXISTING PROXY MANAGER METHODS (updated)
     */

    /**
     * Get current GMT hour
     * @returns {number} Current hour in GMT
     */
    getCurrentGMTHour() {
        return moment().utc().hour();
    }

    /**
     * Get available proxies by country
     * @param {Array} countries - List of countries
     * @param {Array} excludeProxyIds - List of proxy IDs to exclude
     * @returns {Array} List of available proxies
     */
    getAvailableProxiesByCountry(countries = [], excludeProxyIds = []) {
        const availableProxies = [];
        for (const proxy of this.proxies) {
            if (excludeProxyIds.includes(proxy.id)) {
                continue;
            }

            const proxySupportTimezone = this.proxyConfig.proxy_GMT_by_countries[proxy.provider];
            if (!proxySupportTimezone) {
                continue;
            }

            const proxysupportByGMT9 = proxySupportTimezone["GMT+09:00"] || [];
            const proxysupportByGMT8 = proxySupportTimezone["GMT+08:00"] || [];
            const proxysupportByGMT7 = proxySupportTimezone["GMT+07:00"] || [];

            const proxySupported = [...proxysupportByGMT9, ...proxysupportByGMT8, ...proxysupportByGMT7];

            for (const country of countries) {
                if (proxySupported.includes(country)) {
                    const newProxy = this.generateProxyByCountry(proxy, country);
                    availableProxies.push(newProxy);
                }
            }
        }

        if (availableProxies.length === 0) {
            const webshareProxy = this.proxies.find(proxy => proxy.provider === "webshare");

            const newProxy = Object.assign({}, webshareProxy);
            newProxy.id = newProxy.id + "-all";
            newProxy.username = newProxy.username + "-rotate";
            newProxy.country = "All";
            availableProxies.push(newProxy);
        }

        return availableProxies;
    }

    /**
     * Get available proxies based on business hours and failures
     * @returns {Array} List of available proxies
     */
    getAvailableProxies(excludeProxyIds = []) {
        function getHourByOffset(date, offsetMin) {
            const localMs = date.getTime() + offsetMin * 60 * 1000;
            return new Date(localMs).getUTCHours();
        }

        function inGolden(hour) {
            return (hour >= 11 && hour < 15) || (hour >= 18) || (hour < 1);
        }

        const listTimezones = {};
        const allTimezones = ct.getAllTimezones();
        for (const tzName in allTimezones) {
            if (Object.prototype.hasOwnProperty.call(allTimezones, tzName)) {
                const tz = allTimezones[tzName];
                const offsetMin = tz.utcOffset;
                const hr = getHourByOffset(new Date(), offsetMin);
                if (inGolden(hr)) {
                    const key = `GMT${tz.utcOffsetStr}`;

                    if (!listTimezones[key]) {
                        listTimezones[key] = [];
                    }
                    for (const country of tz.countries) {
                        if (listTimezones[key].includes(country)) {
                            continue;
                        }
                        listTimezones[key].push(country);
                    }
                }
            }
        }

        const availableProxies = [];

        const supportedProxies = this.proxies.filter(proxy => !excludeProxyIds.includes(proxy.id));

        for (const proxy of supportedProxies) {
            const proxySupportTimezone = this.proxyConfig.proxy_GMT_by_countries[proxy.provider];

            if (proxySupportTimezone) {
                for (const timezone in proxySupportTimezone) {
                    if (!listTimezones[timezone]) {
                        continue;
                    }

                    const timezoneCountry = listTimezones[timezone];
                    const proxySupportCountry = proxySupportTimezone[timezone];

                    const intersection = proxySupportCountry.filter(country => timezoneCountry.includes(country));
                    if (intersection.length > 0) {
                        intersection.sort(() => Math.random() - 0.5);
                        const top2Countries = intersection.slice(0, 2);
                        for (const country of top2Countries) {
                            const newProxy = this.generateProxyByCountry(proxy, country);
                            availableProxies.push(newProxy);
                        }
                    }
                }
            }
        }

        if (availableProxies.length === 0) {
            const webshareProxy = this.proxies.find(proxy => proxy.provider === "webshare");

            const newProxy = Object.assign({}, webshareProxy);
            newProxy.id = newProxy.id + "-all";
            newProxy.username = newProxy.username + "-rotate";
            newProxy.country = "All";
            availableProxies.push(newProxy);
        }

        return availableProxies;
    }

    /**
     * Generate a new proxy by country
     * @param {Object} proxy - Proxy configuration
     * @param {string} country - Country code
     * @returns {Object} New proxy configuration
     */
    generateProxyByCountry(proxy, country) {
        let newProxy = Object.assign({}, proxy);
        let newProxyUsername = proxy.username;
        let newProxySuffix = proxy.provider_country_suffix;
        let countryCodeStatus = proxy.country_code_status;

        let newProxyCountry = country;
        if (countryCodeStatus === "lower") {
            newProxyCountry = newProxyCountry.toLowerCase();
        } else {
            newProxyCountry = newProxyCountry.toUpperCase();
        }

        if (newProxySuffix) {
            newProxyUsername = newProxyUsername + newProxySuffix.replace("{country_code}", newProxyCountry);
        }

        newProxy.id = newProxy.id + "-" + newProxyCountry;
        newProxy.username = newProxyUsername;
        newProxy.country = newProxyCountry;

        return newProxy;
    }

    /**
     * Select a proxy with preference for South Korea (legacy method, now uses intelligent routing as fallback)
     * @param {Array} available - Available proxies
     * @param {Array} excludeProxyIds - List of proxy IDs to exclude
     * @returns {Object|null} Selected proxy or null if none available
     */
    selectProxy(available, excludeProxyIds = []) {
        const availableProxies = available.filter(
            proxy => {
                if (!proxy.active) {
                    return false;
                }
                if (this.usedProxies.has(proxy.id)) {
                    return false;
                }
                if (excludeProxyIds.includes(proxy.id)) {
                    return false;
                }
                return true;
            }
        );

        if (availableProxies.length === 0) {
            logger.logEvent({
                level: 'warn',
                service: 'ProxyManager',
                action: 'no_available_proxies',
                message: 'No available proxies found',
                details: {}
            });
            return null;
        }

        // Prefer South Korea proxies
        const koreanProxies = availableProxies.filter(proxy => proxy.country === 'KR');

        let selectedProxy;
        if (koreanProxies.length > 0) {
            selectedProxy = koreanProxies[Math.floor(Math.random() * koreanProxies.length)];
            logger.logEvent({
                level: 'info',
                service: 'ProxyManager',
                action: 'proxy_selected',
                message: `Selected Korean proxy: ${selectedProxy.id}`,
                details: { proxyId: selectedProxy.id, country: selectedProxy.country }
            });
        } else if (availableProxies.length > 0) {
            selectedProxy = availableProxies[Math.floor(Math.random() * availableProxies.length)];
            logger.logEvent({
                level: 'info',
                service: 'ProxyManager',
                action: 'proxy_selected',
                message: `Selected proxy: ${selectedProxy.id} (${selectedProxy.country})`,
                details: { proxyId: selectedProxy.id, country: selectedProxy.country }
            });
        } else {
            selectedProxy = this.proxies.find(proxy => proxy.country === 'Other');
            logger.logEvent({
                level: 'info',
                service: 'ProxyManager',
                action: 'proxy_selected',
                message: `Selected proxy: ${selectedProxy.id} (${selectedProxy.country})`,
                details: { proxyId: selectedProxy.id, country: selectedProxy.country }
            });
        }

        this.recordProxyUsage(selectedProxy);

        return selectedProxy;
    }

    /**
     * Create proxy agent for HTTP requests
     * @param {Object} proxy - Proxy configuration
     * @returns {Object} Proxy agent
     */
    createProxyAgent(proxy) {
        // Ensure port is a number to avoid "Bad Port" error
        const port = parseInt(proxy.port, 10);
        if (isNaN(port) || port < 1 || port > 65535) {
            throw new Error(`Invalid port number: ${proxy.port}`);
        }

        // Create proxy URL with proper encoding to handle special characters
        const encodedUsername = encodeURIComponent(proxy.username);
        const encodedPassword = encodeURIComponent(proxy.password);
        const proxyUrl = `${proxy.type}://${encodedUsername}:${encodedPassword}@${proxy.host}:${port}`;

        console.log(`Creating proxy agent for ${proxy.id}: ${proxy.type}://${proxy.host}:${port}`);

        try {
            let proxyAgent;

            // Create proxy-specific options that include SSL settings
            const proxyOptions = {
                proxy: proxyUrl,
                rejectUnauthorized: false,
                keepAlive: true,
                keepAliveMsecs: 1000,
                maxSockets: 256,
                maxFreeSockets: 256,
                scheduling: 'lifo',
            };

            if (proxy.use_ca_cert) {
                proxyOptions.rejectUnauthorized = true;
                proxyOptions.ca = fs.readFileSync(proxy.ca_cert_path);
            } else {
                proxyOptions.rejectUnauthorized = false;
            }

            // Log proxy creation for debugging SSL issues
            console.log(`Creating proxy agent for ${proxy.id} with SSL rejectUnauthorized: ${proxyOptions.rejectUnauthorized}`);

            switch (proxy.type) {
                case 'http':
                    proxyAgent = new HttpsProxyAgent(proxyOptions);
                    console.log("proxyAgent", proxyUrl);
                    console.log("proxyOptions", proxyOptions);
                    break;
                case 'https':
                    proxyAgent = new HttpsProxyAgent(proxyOptions);
                    console.log("proxyAgents", proxyAgent);
                    break;
                case 'socks4':
                case 'socks5':
                    proxyAgent = new SocksProxyAgent(proxyUrl, proxyOptions);
                    break;
                default:
                    throw new Error(`Unsupported proxy type: ${proxy.type}`);
            }

            console.log(`Successfully created proxy agent for ${proxy.id}`);
            return proxyAgent;
        } catch (error) {
            console.error(`Failed to create proxy agent for ${proxy.id}:`, error.message);
            logger.logEvent({
                level: 'error',
                service: 'ProxyManager',
                action: 'create_proxy_agent_failed',
                message: `Failed to create proxy agent for ${proxy.id}`,
                error: { message: error.message, stack: error.stack },
                details: { proxyId: proxy.id }
            });
            throw error;
        }
    }

    /**
     * Get proxy configuration for Puppeteer
     * @param {Object} proxy - Proxy configuration
     * @returns {Object} Puppeteer proxy config
     */
    getPuppeteerProxyConfig(proxy) {
        // Ensure port is a number to avoid "Bad Port" error
        const port = parseInt(proxy.port, 10);
        if (isNaN(port) || port < 1 || port > 65535) {
            throw new Error(`Invalid port number: ${proxy.port}`);
        }

        return {
            server: `${proxy.host}:${port}`,
            username: proxy.username,
            password: proxy.password
        };
    }

    /**
     * Mark proxy as failed (traditional method)
     * @param {string} proxyId - Proxy ID
     */
    markProxyAsFailed(proxyId) {
        const currentFailures = this.proxyFailures.get(proxyId) || 0;
        this.proxyFailures.set(proxyId, currentFailures + 1);

        logger.warn(`Proxy ${proxyId} failed. Total failures: ${currentFailures + 1}`);
        logger.logEvent({
            level: 'warn',
            service: 'ProxyManager',
            action: 'proxy_failed',
            message: `Proxy ${proxyId} failed. Total failures: ${currentFailures + 1}`,
            details: { proxyId, failures: currentFailures + 1 }
        });

        if (currentFailures + 1 >= this.maxFailures) {
            logger.logEvent({
                level: 'error',
                service: 'ProxyManager',
                action: 'proxy_disabled',
                message: `Proxy ${proxyId} disabled due to max failures`,
                details: { proxyId, failures: currentFailures + 1 }
            });
        }
    }

    /**
     * Reset proxy failures (useful for periodic cleanup)
     */
    resetProxyFailures() {
        this.proxyFailures.clear();
        logger.logEvent({
            level: 'info',
            service: 'ProxyManager',
            action: 'proxy_failures_reset',
            message: 'Proxy failures reset',
            details: {}
        });
    }

    /**
     * Get comprehensive proxy statistics
     * @returns {Object} Proxy statistics
     */
    getProxyStats() {
        const availableProxies = this.getAvailableProxies();
        const koreanProxies = availableProxies.filter(proxy => proxy.country === 'KR');

        return {
            // Traditional stats
            totalProxies: this.proxies.length,
            availableProxies: availableProxies.length,
            koreanProxies: koreanProxies.length,
            failedProxies: Array.from(this.proxyFailures.entries()).filter(([_, failures]) => failures >= this.maxFailures).length,
            currentGMTHour: this.getCurrentGMTHour(),

            // Intelligent routing stats
            intelligentRouting: this.getIntelligentRoutingStats()
        };
    }
}

export default ProxyManager; 