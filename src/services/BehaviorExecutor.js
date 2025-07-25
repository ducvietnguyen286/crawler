import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import logger from '../utils/logger.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

class BehaviorExecutor {
    constructor() {
        this.behaviorConfig = this.loadBehaviorConfig();
    }

    /**
     * Load behavior configuration from file
     * @returns {Object} Behavior configuration
     */
    loadBehaviorConfig() {
        try {
            const configPath = path.join(__dirname, '../../config/user-behavior.json');
            const configData = fs.readFileSync(configPath, 'utf8');
            return JSON.parse(configData);
        } catch (error) {
            logger.error('Failed to load behavior configuration:', error);
            return {};
        }
    }

    /**
     * Execute behavior sequence for a domain
     * @param {Object} page - Puppeteer page instance
     * @param {string} domain - Domain name
     * @param {string} url - Target URL
     * @param {string} homeUrl - Home URL
     * @param {Object} logObject - Log object for tracking
     * @returns {Promise<Object>} Execution result
     */
    async executeBehaviorSequence(page, domain, url, homeUrl, logObject) {
        try {
            // Get behavior configuration for domain
            const behaviorSteps = this.behaviorConfig[domain] || this.behaviorConfig.default || {};

            logObject.addStep('behavior_sequence_start', {
                domain,
                stepCount: Object.keys(behaviorSteps).length
            });

            const results = {};

            // Execute steps in order
            const stepNumbers = Object.keys(behaviorSteps).sort((a, b) => parseInt(a) - parseInt(b));

            for (const stepNumber of stepNumbers) {
                const step = behaviorSteps[stepNumber];

                logObject.addStep('behavior_step_start', {
                    stepNumber,
                    action: step.action,
                    description: step.description
                });

                const result = await this.executeStep(page, step, url, homeUrl, logObject);

                if (result.success) {
                    results[stepNumber] = result.data;
                    logObject.addStep('behavior_step_success', {
                        stepNumber,
                        action: step.action
                    });
                } else {
                    logObject.addStep('behavior_step_error', {
                        stepNumber,
                        action: step.action,
                        error: result.error
                    });

                    // Continue with next step even if one fails
                    if (step.action === 'scrape') {
                        // If scraping fails, that's more critical
                        throw new Error(`Scraping step failed: ${result.error}`);
                    }
                }
            }

            logObject.addStep('behavior_sequence_complete', {
                completedSteps: Object.keys(results).length
            });

            return {
                success: true,
                data: results
            };
        } catch (error) {
            logObject.addStep('behavior_sequence_error', { error: error.message });
            return {
                success: false,
                error: error.message
            };
        }
    }

    /**
     * Execute a single behavior step
     * @param {Object} page - Puppeteer page instance
     * @param {Object} step - Step configuration
     * @param {string} url - Target URL
     * @param {string} homeUrl - Home URL
     * @param {Object} logObject - Log object for tracking
     * @returns {Promise<Object>} Step execution result
     */
    async executeStep(page, step, url, homeUrl, logObject) {
        try {
            switch (step.action) {
                case 'redirect':
                    return await this.executeRedirect(page, step, url, homeUrl, logObject);

                case 'wait':
                    return await this.executeWait(page, step, logObject);

                case 'scrolldown_to_element':
                    return await this.executeScrollToElement(page, step, logObject);

                case 'click_product_element':
                    return await this.executeClickElement(page, step, logObject);

                case 'scrape':
                    return await this.executeScrape(page, step, url, logObject);

                case 'screenshot':
                    return await this.executeScreenshot(page, step, logObject);

                default:
                    throw new Error(`Unknown action: ${step.action}`);
            }
        } catch (error) {
            return {
                success: false,
                error: error.message
            };
        }
    }

    /**
     * Execute redirect action
     * @param {Object} page - Puppeteer page instance
     * @param {Object} step - Step configuration
     * @param {string} url - Target URL
     * @param {string} homeUrl - Home URL
     * @param {Object} logObject - Log object for tracking
     * @returns {Promise<Object>} Execution result
     */
    async executeRedirect(page, step, url, homeUrl, logObject) {
        let targetUrl;

        if (step.target === 'home_url') {
            targetUrl = homeUrl;
        } else if (step.target === 'url') {
            targetUrl = url;
        } else {
            targetUrl = step.target;
        }

        logObject.addStep('redirect_action', { targetUrl });

        await page.goto(targetUrl, {
            waitUntil: 'networkidle0',
            timeout: 30000
        });

        return {
            success: true,
            data: { redirectedTo: targetUrl }
        };
    }

    /**
     * Execute wait action
     * @param {Object} page - Puppeteer page instance
     * @param {Object} step - Step configuration
     * @param {Object} logObject - Log object for tracking
     * @returns {Promise<Object>} Execution result
     */
    async executeWait(page, step, logObject) {
        const duration = this.parseDuration(step.duration);

        logObject.addStep('wait_action', { duration });

        await this.delay(duration);

        return {
            success: true,
            data: { waited: duration }
        };
    }

    /**
     * Execute scroll to element action
     * @param {Object} page - Puppeteer page instance
     * @param {Object} step - Step configuration
     * @param {Object} logObject - Log object for tracking
     * @returns {Promise<Object>} Execution result
     */
    async executeScrollToElement(page, step, logObject) {
        const selector = step.selector;

        logObject.addStep('scroll_action', { selector });

        try {
            await page.evaluate((sel) => {
                const element = document.querySelector(sel);
                if (element) {
                    element.scrollIntoView({ behavior: 'smooth', block: 'center' });
                }
            }, selector);

            await this.delay(500 + Math.random() * 1000); // Random delay

            return {
                success: true,
                data: { scrolledTo: selector }
            };
        } catch (error) {
            // If specific selector doesn't exist, just scroll the page
            await page.evaluate(() => {
                window.scrollTo(0, window.innerHeight * 0.5);
            });

            return {
                success: true,
                data: { scrolledTo: 'page' }
            };
        }
    }

    /**
     * Execute click element action
     * @param {Object} page - Puppeteer page instance
     * @param {Object} step - Step configuration
     * @param {Object} logObject - Log object for tracking
     * @returns {Promise<Object>} Execution result
     */
    async executeClickElement(page, step, logObject) {
        const selector = step.selector;

        logObject.addStep('click_action', { selector });

        try {
            // Wait for element to be available
            await page.waitForSelector(selector, { timeout: 5000 });

            // Scroll to element
            await page.evaluate((sel) => {
                const element = document.querySelector(sel);
                if (element) {
                    element.scrollIntoView({ behavior: 'smooth', block: 'center' });
                }
            }, selector);

            await this.delay(500 + Math.random() * 1000);

            // Click element
            await page.click(selector);

            await this.delay(1000 + Math.random() * 2000);

            return {
                success: true,
                data: { clicked: selector }
            };
        } catch (error) {
            // If click fails, just continue - it's not critical
            logger.debug(`Click failed for ${selector}, continuing...`);
            return {
                success: true,
                data: { clicked: 'none', reason: 'element_not_found' }
            };
        }
    }

    /**
     * Execute scrape action
     * @param {Object} page - Puppeteer page instance
     * @param {Object} step - Step configuration
     * @param {string} url - Target URL
     * @param {Object} logObject - Log object for tracking
     * @returns {Promise<Object>} Execution result
     */
    async executeScrape(page, step, url, logObject) {
        const selectors = step.selectors;

        logObject.addStep('scrape_action', { selectors: Object.keys(selectors) });

        const productData = await page.evaluate((selectors, url) => {
            const getText = (selector) => {
                const element = document.querySelector(selector);
                return element ? element.textContent.trim() : '';
            };

            const getImages = (selector) => {
                const elements = document.querySelectorAll(selector);
                return Array.from(elements).map(img => img.src || img.dataset.src).filter(Boolean);
            };

            const getUrl = () => {
                try {
                    return new URL(window.location.href);
                } catch (error) {
                    return new URL(url);
                }
            };

            const urlObj = getUrl();
            const domain = urlObj.hostname.replace('www.', '');

            return {
                name: getText(selectors.name) || '',
                description: getText(selectors.description) || '',
                stock: getText(selectors.stock) ? 1 : 0,
                domain: domain,
                brand: getText(selectors.brand) || '',
                image: getImages(selectors.image)[0] || '',
                sku_images: getImages(selectors.sku_images) || [],
                thumbnails: getImages(selectors.thumbnails) || [],
                price: getText(selectors.price) || '',
                url: url,
                url_crawl: window.location.href,
                base_url: `${urlObj.protocol}//${urlObj.host}`,
                store_name: domain,
                show_free_shipping: getText(selectors.free_shipping) ? 1 : 0,
                meta_url: url,
                item_id: getText(selectors.item_id) || '',
                vendor_id: getText(selectors.vendor_id) || '',
                images: getImages(selectors.images) || [],
                text: document.body.textContent || '',
                iframes: [],
                gifs: []
            };
        }, selectors, url);

        return {
            success: true,
            data: productData
        };
    }

    /**
     * Execute screenshot action
     * @param {Object} page - Puppeteer page instance
     * @param {Object} step - Step configuration
     * @param {Object} logObject - Log object for tracking
     * @returns {Promise<Object>} Execution result
     */
    async executeScreenshot(page, step, logObject) {
        const screenshotPath = `./screenshots/${Date.now()}.png`;
        const screenshotDir = path.dirname(screenshotPath);
        if (!fs.existsSync(screenshotDir)) {
            fs.mkdirSync(screenshotDir, { recursive: true });
        }
        logObject.addStep('screenshot_action', { screenshotPath });
        const screenshot = await page.screenshot({
            path: screenshotPath
        });
        logObject.addStep('screenshot_action_complete', { screenshotPath });
        return {
            success: true,
            data: screenshot
        };
    }

    /**
     * Parse duration string to milliseconds
     * @param {string} duration - Duration string (e.g., "1s", "500ms", "2000")
     * @returns {number} Duration in milliseconds
     */
    parseDuration(duration) {
        if (typeof duration === 'number') {
            return duration;
        }

        if (typeof duration === 'string') {
            if (duration.endsWith('s')) {
                return parseInt(duration.slice(0, -1)) * 1000;
            } else if (duration.endsWith('ms')) {
                return parseInt(duration.slice(0, -2));
            } else {
                return parseInt(duration) || 1000;
            }
        }

        return 1000; // Default
    }

    /**
     * Delay helper function
     * @param {number} ms - Milliseconds to delay
     */
    delay(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    /**
     * Get behavior configuration for a domain
     * @param {string} domain - Domain name
     * @returns {Object} Behavior configuration
     */
    getBehaviorConfig(domain) {
        return this.behaviorConfig[domain] || this.behaviorConfig.default || {};
    }

    /**
     * Validate behavior configuration
     * @param {string} domain - Domain name
     * @returns {boolean} True if configuration is valid
     */
    isValidBehaviorConfig(domain) {
        const config = this.getBehaviorConfig(domain);
        return Object.keys(config).length > 0;
    }
}

export default BehaviorExecutor; 