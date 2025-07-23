import CoupangStrategy from './CoupangStrategy.js';
import NaverStrategy from './NaverStrategy.js';
import ElevenStStrategy from './ElevenStStrategy.js';
import logger from '../utils/logger.js';

class StrategyFactory {
    constructor() {
        this.strategies = [];
    }

    /**
     * Get the appropriate crawler strategy for a given URL
     * @param {string} url - URL to determine strategy for
     * @returns {Object|null} Crawler strategy instance or null if no strategy found
     */
    getStrategy(url, proxyManager, availableProxies) {
        this.getAllStrategies(proxyManager, availableProxies);
        for (const strategy of this.strategies) {
            if (strategy.canHandle(url)) {
                logger.info(`Using ${strategy.domain} strategy for URL: ${url}`);
                return strategy;
            }
        }

        logger.warn(`No strategy found for URL: ${url}`);
        return null;
    }

    /**
     * Get all available strategies
     * @returns {Array} Array of strategy instances
     */
    getAllStrategies(proxyManager, availableProxies) {
        this.strategies = [
            new CoupangStrategy(proxyManager, availableProxies),
            new NaverStrategy(proxyManager, availableProxies),
            new ElevenStStrategy(proxyManager, availableProxies)
        ];
        return this.strategies;
    }

    /**
     * Get strategy by domain name
     * @param {string} domain - Domain name (e.g., 'coupang', 'naver', '11st')
     * @returns {Object|null} Strategy instance or null if not found
     */
    getStrategyByDomain(domain) {
        const strategy = this.strategies.find(s => s.domain === domain);
        if (!strategy) {
            logger.warn(`No strategy found for domain: ${domain}`);
        }
        return strategy || null;
    }

    /**
     * Register a new strategy
     * @param {Object} strategy - Strategy instance to register
     */
    registerStrategy(strategy) {
        if (typeof strategy.canHandle !== 'function') {
            throw new Error('Strategy must implement canHandle method');
        }
        if (typeof strategy.crawl !== 'function') {
            throw new Error('Strategy must implement crawl method');
        }

        this.strategies.push(strategy);
        logger.info(`Registered new strategy: ${strategy.domain}`);
    }
}

export default StrategyFactory; 