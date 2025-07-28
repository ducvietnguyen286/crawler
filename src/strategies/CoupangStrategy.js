import BaseCrawlerStrategy from './BaseCrawlerStrategy.js';
import * as cheerio from 'cheerio';
import FileUtils from '../utils/file.js';

class CoupangStrategy extends BaseCrawlerStrategy {
    constructor(proxyManager, availableProxies) {
        super(proxyManager, availableProxies);
        this.domain = 'coupang';
        this.isMobile = true; // Set to true if mobile version should be used
        this.isGet2Api = true;
        this.host = "www.coupang.com";
    }

    canHandle(url) {
        return url.includes('coupang.com');
    }

    getHomeUrl(isHeadless = false) {
        if (isHeadless) {
            return 'https://www.coupang.com';
        }
        return this.isMobile ? 'https://m.coupang.com' : 'https://www.coupang.com';
    }

    getPrice(price) {
        // Format price as price_formatted = f"{price_number:,}원"
        let priceNumber = 0;
        let priceFormatted = '';

        if (typeof price === 'string') {
            // Remove non-numeric characters except dot and comma
            let numeric = price.replace(/[^\d.,]/g, '');
            // Replace comma with nothing, then parse as float or int
            numeric = numeric.replace(/,/g, '');
            priceNumber = parseInt(numeric, 10);
        } else if (typeof price === 'number') {
            priceNumber = price;
        }

        if (!isNaN(priceNumber) && priceNumber > 0) {
            priceFormatted = `${priceNumber.toLocaleString('ko-KR')}원`;
        } else {
            priceFormatted = '';
        }

        return priceFormatted;
    }

    getSelectors() {
        // Fallback selectors for when JSON-LD is not available
        return {
            name: ".product-title .twc-font-bold",
            sku: ".product-sku-text",
            skuImages: ".product-sku-image img",
            brand: ".product-brand-name",
            price: ".final-price-amount",
            description: 'meta[name="description"]@content',
            thumbnails: ".product-image img",
            images: ".product-detail-content-inside img",
            text: ".product-detail-content-inside",
            stock: '.prod-option__selected',
            brand: '.prod-brand-name',
            productId: '[data-product-id]',
            itemId: '[data-product-id]',
            vendorId: '[data-vendor-item-id]',
            gifs: '.product-detail-content-inside img'
        };
    }

    getJsonLdMapping() {
        return {
            name: 'name',
            description: 'description',
            stock: "offers.availability%InStock",
            image: 'image[0]',
            thumbnails: 'image',
            images: '',
            price: 'offers.priceSpecification.price',
            sku: 'sku',
            url: 'url',
            store_name: 'brand.name',
            category: 'category'
        };
    }

    getCategories(jsonLdData) {
        const breadcrumbJsonLd = jsonLdData.find(data =>
            data['@type'] === 'BreadcrumbList'
        );
        if (!breadcrumbJsonLd) {
            return [];
        }
        const itemListElement = breadcrumbJsonLd.itemListElement;
        if (!itemListElement) {
            return [];
        }
        const baseCategories = itemListElement.find(item => Array.isArray(item));
        if (!baseCategories) {
            return [];
        }
        const categories = baseCategories.map(item => {
            const urlObj = new URL(item.item);
            const pathParts = urlObj.pathname.split('/');
            const categoryId = pathParts[pathParts.length - 1];
            return {
                id: categoryId,
                name: item.name,
                url: item.item,
                position: item.position
            }
        });
        return categories;
    }

    getMetadata($, productInfo, url, baseUrl) {
        let metaUrl = '';
        let metaBaseUrl = '';
        let itemId = '';
        let vendorItemId = '';
        let showItemId = '';
        let showVendorItemId = '';
        let productId = '';

        if (url.includes('applink.coupang.com')) {
            url = decodeURIComponent(url);
            const urlObj = new URL(url);
            const pageLink = urlObj.searchParams.get('page');
            if (pageLink && pageLink.startsWith('coupang://product')) {
                const pageUrl = new URL(pageLink.replace('coupang://product', 'https://dummy'));
                productId = pageUrl.searchParams.get('pId');
                itemId = pageUrl.searchParams.get('itemId');
                vendorItemId = pageUrl.searchParams.get('vendorItemId');
            } else {
                productId = urlObj.searchParams.get('productId');
                itemId = urlObj.searchParams.get('itemId');
                vendorItemId = urlObj.searchParams.get('vendorItemId');
            }

            if (!itemId || !vendorItemId || itemId == '' || vendorItemId == '') {
                const streamingData = this.extractFromNextStreamingData($);
                if (streamingData.itemId && streamingData.vendorItemId) {
                    itemId = streamingData.itemId;
                    vendorItemId = streamingData.vendorItemId;
                }
            }

            console.log("itemId", itemId);
            console.log("vendorItemId", vendorItemId);

            if ((!itemId || itemId && itemId.length === 0) && vendorItemId && vendorItemId.length > 0 && productInfo && productInfo.sku) {
                const breakSku = productInfo.sku.split('-');
                itemId = breakSku[breakSku.length - 1];
                metaUrl = `${metaBaseUrl}?itemId=${itemId}&vendorItemId=${vendorItemId}`;
            }

            console.log("metaUrl", metaUrl);

            showItemId = itemId;
            showVendorItemId = vendorItemId;
            metaUrl = url;;
        } else {
            // Parse meta_url
            let parsedUrl;
            if ($) {
                // Try to get og:url meta tag
                const metaUrlTag = $('meta[property="og:url"]');
                if (metaUrlTag.length > 0) {
                    metaUrl = metaUrlTag.attr('content') || '';
                }
                console.log("metaUrl", metaUrl);

                // Fallback to current url if og:url is not found
                if (!metaUrl) {
                    metaUrl = url;
                }

                try {
                    parsedUrl = new URL(metaUrl);
                } catch (e) {
                    parsedUrl = new URL(url);
                }
                metaBaseUrl = `${parsedUrl.protocol}//${parsedUrl.host}`;
                const queryParams = parsedUrl.searchParams;
                itemId = queryParams.get('itemId');
                vendorItemId = queryParams.get('vendorItemId');

                // If item_id or vendor_item_id is missing, try to extract from __NEXT_DATA__ script
                if (!itemId || !vendorItemId || itemId && itemId.length === 0 || vendorItemId && vendorItemId.length === 0) {
                    const nextDataScript = $('script#__NEXT_DATA__');
                    if (nextDataScript.length > 0) {
                        try {
                            const nextData = JSON.parse(nextDataScript.text());
                            const props = nextData.props || {};
                            const pageProps = props.pageProps || {};
                            const properties = pageProps.properties || {};
                            const itemDetail = properties.itemDetail || {};
                            itemId = itemDetail.itemId || '';
                            vendorItemId = itemDetail.vendorItemId || '';

                            showItemId = itemId;
                            showVendorItemId = vendorItemId;

                            if (itemId && vendorItemId) {
                                metaUrl = `${metaBaseUrl}?itemId=${itemId}&vendorItemId=${vendorItemId}`;
                            }
                        } catch (e) {
                            // ignore JSON parse errors
                        }
                    }

                    // If still missing, try to extract from Next.js streaming data (self.__next_f.push)
                    if (!itemId || !vendorItemId || itemId && itemId.length === 0 || vendorItemId && vendorItemId.length === 0) {
                        const streamingData = this.extractFromNextStreamingData($);
                        if (streamingData.itemId && streamingData.vendorItemId) {
                            itemId = streamingData.itemId;
                            vendorItemId = streamingData.vendorItemId;
                            if (streamingData.productId) {
                                productId = streamingData.productId;
                            }

                            showItemId = itemId;
                            showVendorItemId = vendorItemId;

                            if (itemId && vendorItemId) {
                                metaUrl = `${metaBaseUrl}?itemId=${itemId}&vendorItemId=${vendorItemId}`;
                            }
                        }
                    }
                }
            }

            console.log("metaUrl1", metaUrl);

            try {
                parsedUrl = new URL(metaUrl);
            } catch (e) {
                parsedUrl = new URL(url);
            }
            metaBaseUrl = `${parsedUrl.protocol}//${parsedUrl.host}`;
            const queryParams2 = parsedUrl.searchParams;
            itemId = queryParams2.get('itemId');
            vendorItemId = queryParams2.get('vendorItemId');

            // If still missing, try to extract from sku if available
            if (!itemId || !vendorItemId || itemId && itemId.length === 0 || vendorItemId && vendorItemId.length === 0) {
                if ((!itemId || itemId && itemId.length === 0) && vendorItemId && vendorItemId.length > 0 && productInfo && productInfo.sku) {
                    const breakSku = productInfo.sku.split('-');
                    itemId = breakSku[breakSku.length - 1];

                    showItemId = itemId;
                    showVendorItemId = Array.isArray(vendorItemId) ? vendorItemId[0] : vendorItemId;

                    metaUrl = `${metaBaseUrl}?itemId=${itemId}&vendorItemId=${showVendorItemId}`;
                } else {
                    metaUrl = url;
                    const urlObj = new URL(url);
                    itemId = urlObj.searchParams.get('itemId');
                    vendorItemId = urlObj.searchParams.get('vendorItemId');
                    showItemId = itemId;
                    showVendorItemId = vendorItemId;
                }
            }

            console.log("metaUrl2", metaUrl);

            if (baseUrl && (!itemId || !vendorItemId || itemId && itemId.length === 0 || vendorItemId && vendorItemId.length === 0)) {
                const urlObj = new URL(baseUrl);
                if (!itemId || itemId && itemId.length === 0) {
                    itemId = urlObj.searchParams.get('itemId');
                    if ((!itemId || itemId && itemId.length === 0) && productInfo && productInfo.sku) {
                        const breakSku = productInfo.sku.split('-');
                        itemId = breakSku[breakSku.length - 1];
                    }
                }
                if (!vendorItemId || vendorItemId && vendorItemId.length === 0) {
                    vendorItemId = urlObj.searchParams.get('vendorItemId');
                }
                showItemId = itemId;
                showVendorItemId = vendorItemId;

                metaUrl = baseUrl;
            }

            console.log("metaUrl3", metaUrl);

            const pathParts = parsedUrl.pathname.split('/');
            productId = pathParts[pathParts.length - 1];
        }

        return {
            metaUrl,
            productId,
            itemId: showItemId,
            vendorItemId: showVendorItemId
        };
    }

    /**
     * Extract itemId and vendorItemId from Next.js streaming data (self.__next_f.push)
     * @param {Object} $ - Cheerio instance
     * @returns {Object} Extracted data containing itemId, vendorItemId, productId
     */
    extractFromNextStreamingData($) {
        try {
            const result = {
                itemId: '',
                vendorItemId: '',
                productId: ''
            };

            // Find all script tags
            $('script').each((i, script) => {
                const scriptContent = $(script).html();
                if (scriptContent && scriptContent.includes('self.__next_f.push')) {
                    try {
                        // Extract the array data from self.__next_f.push([...])
                        const pushMatches = scriptContent.match(/self\.__next_f\.push\(\[.*?\]\)/g);
                        if (pushMatches) {
                            for (const match of pushMatches) {
                                // Extract the array content
                                const arrayContent = match.match(/\[(.*)\]/s);
                                if (arrayContent && arrayContent[1]) {
                                    // Parse the array to find addToCartUrl
                                    const addToCartUrlMatch = arrayContent[1].match(/"addToCartUrl":\s*"([^"]+)"/);
                                    if (addToCartUrlMatch && addToCartUrlMatch[1]) {
                                        const addToCartUrl = addToCartUrlMatch[1];

                                        // Parse the URL to extract parameters
                                        const urlParams = this.parseAddToCartUrl(addToCartUrl);
                                        if (urlParams.itemId || urlParams.vendorItemId || urlParams.productId) {
                                            result.itemId = urlParams.itemId || result.itemId;
                                            result.vendorItemId = urlParams.vendorItemId || result.vendorItemId;
                                            result.productId = urlParams.productId || result.productId;

                                            console.log('Extracted from Next.js streaming data:', result);
                                            return result;
                                        }
                                    }
                                }
                            }
                        }
                    } catch (e) {
                        // Ignore parsing errors for individual scripts
                        console.log('Error parsing Next.js streaming script:', e.message);
                    }
                }
            });

            return result;
        } catch (error) {
            console.error('Error extracting from Next.js streaming data:', error);
            return {
                itemId: '',
                vendorItemId: '',
                productId: ''
            };
        }
    }

    /**
     * Parse addToCartUrl to extract itemId, vendorItemId, productId
     * @param {string} addToCartUrl - The addToCart URL
     * @returns {Object} Parsed parameters
     */
    parseAddToCartUrl(addToCartUrl) {
        try {
            const result = {
                itemId: '',
                vendorItemId: '',
                productId: ''
            };

            // Handle coupang:// URLs
            if (addToCartUrl.startsWith('coupang://')) {
                // Parse URL parameters from coupang:// format
                const paramMatch = addToCartUrl.match(/[?&]([^=]+)=([^&]+)/g);
                if (paramMatch) {
                    for (const param of paramMatch) {
                        const [key, value] = param.replace(/[?&]/, '').split('=');
                        if (key === 'itemId') {
                            result.itemId = decodeURIComponent(value);
                        } else if (key === 'vendorItemId') {
                            result.vendorItemId = decodeURIComponent(value);
                        } else if (key === 'productId') {
                            result.productId = decodeURIComponent(value);
                        }
                    }
                }
            } else {
                // Handle regular HTTP(S) URLs
                const urlObj = new URL(addToCartUrl);
                result.itemId = urlObj.searchParams.get('itemId') || '';
                result.vendorItemId = urlObj.searchParams.get('vendorItemId') || '';
                result.productId = urlObj.searchParams.get('productId') || '';
            }

            console.log('Parsed addToCartUrl:', addToCartUrl, '-> Result:', result);
            return result;
        } catch (error) {
            console.error('Error parsing addToCartUrl:', error);
            return {
                itemId: '',
                vendorItemId: '',
                productId: ''
            };
        }
    }

    getApi2Url(params = {}) {
        let productId = params.productId || '';
        let itemId = params.itemId || '';
        let vendorId = params.vendorId || '';
        const baseUrl = params.baseUrl || '';
        if (productId == '' || itemId == '' || vendorId == '') {
            const metadata = this.getMetadata(null, null, baseUrl, baseUrl);
            productId = metadata.productId;
            itemId = metadata.itemId;
            vendorId = metadata.vendorItemId;

            if (itemId == '' || vendorId == '') {
                const urlObj = new URL(baseUrl);
                itemId = urlObj.searchParams.get('itemId');
                vendorId = urlObj.searchParams.get('vendorItemId');
                if (itemId == '' || vendorId == '') {
                    return null;
                }
            }
        }
        return `https://m.coupang.com/vm/sdp/v3/mweb/products/${productId}/items/${itemId}/vendor-items/${vendorId}/btf?invalid=false&isFashion=true&freshProduct=false&memberEligible=true&src=&spec=&lptag=&ctag=&addtag=`
    }

    /**
     * Get API2 response
     * @param {string} url - URL to access
     * @param {Object} proxy - Proxy object
     * @param {Object} logObject - Log object
     * @param {number} retry - Retry count
     * @returns {Promise<Object>} API2 response
     */
    async getApi2Response(url, proxy, logObject, retry = 0) {
        try {
            logObject.addStep('api2_request_start', { url, retry });

            const response = await this.httpCrawler.crawlNotExtractData(url, proxy, logObject, this);
            const btfContent = response.data || response.body;

            logObject.addStep('btf_response_received', { statusCode: response.status || response.statusCode });

            // Parse BTF content
            const result = this.parseBtfContent(btfContent);

            logObject.addStep('btf_content_parsed', {
                imagesCount: result.images.length,
                textLength: result.text.length,
                gifsCount: result.gifs.length,
                iframesCount: result.iframes.length
            });

            return {
                success: true,
                data: result
            };

        } catch (error) {
            logObject.addStep('api2_request_error', {
                error: error.message,
                retry,
                maxRetries: 3,
                errorType: this.getErrorType(error)
            });

            // Retry logic for specific errors
            if (retry < 3 && this.shouldRetryError(error)) {
                await this.delay(1000 * (retry + 1)); // Exponential backoff
                return this.getApi2Response(url, proxy, logObject, retry + 1);
            }

            return {
                success: false,
                error: error.message,
                data: {
                    images: [],
                    text: '',
                    gifs: [],
                    iframes: []
                }
            };
        }
    }

    /**
     * Check if error should be retried
     * @param {Error} error - Error object
     * @returns {boolean} True if should retry
     */
    shouldRetryError(error) {
        const retryableErrors = [
            'Maximum number of redirects exceeded',
            'ECONNRESET',
            'ENOTFOUND',
            'ETIMEDOUT',
            'socket hang up',
            'Parse Error: Expected HTTP/'
        ];

        return retryableErrors.some(retryableError =>
            error.message.includes(retryableError)
        );
    }

    /**
     * Get error type for debugging
     * @param {Error} error - Error object
     * @returns {string} Error type
     */
    getErrorType(error) {
        if (error.message.includes('Maximum number of redirects exceeded')) {
            return 'REDIRECT_LIMIT_EXCEEDED';
        }
        if (error.message.includes('Parse Error: Expected HTTP/')) {
            return 'HTTP_PARSE_ERROR';
        }
        if (error.message.includes('ECONNRESET')) {
            return 'CONNECTION_RESET';
        }
        if (error.message.includes('ENOTFOUND')) {
            return 'DNS_ERROR';
        }
        if (error.message.includes('ETIMEDOUT')) {
            return 'TIMEOUT';
        }
        return 'UNKNOWN';
    }

    /**
     * Parse BTF content to extract images, text, gifs, and iframes
     * @param {Object} btfContent - BTF JSON response
     * @returns {Object} Extracted content
     */
    parseBtfContent(btfContent) {
        try {
            const rData = btfContent.rData;
            if (!rData) {
                return { images: [], text: '', gifs: [], iframes: [] };
            }

            const pageList = rData.pageList;
            if (!pageList || !Array.isArray(pageList)) {
                return { images: [], text: '', gifs: [], iframes: [] };
            }

            // Find page with widgetList
            let widgetList = null;
            for (const page of pageList) {
                if (page.widgetList) {
                    widgetList = page.widgetList;
                    break;
                }
            }

            if (!widgetList || !Array.isArray(widgetList)) {
                return { images: [], text: '', gifs: [], iframes: [] };
            }

            let resultImages = [];
            let iframes = [];
            let gifs = [];
            let text = '';

            // Process each widget
            for (const widget of widgetList) {
                if (!widget.data) continue;

                // Only process MwebContentDetailWidget
                if (widget.widgetBeanName !== 'MwebContentDetailWidget') {
                    continue;
                }

                const data = widget.data;
                if (!data.vendorItemContent) continue;

                const vendorItemContents = data.vendorItemContent;
                if (!vendorItemContents || !Array.isArray(vendorItemContents)) continue;

                const vendorHtmlItemContentDescriptions = [];
                const noSpaceImages = [];
                let isHtml = false;

                // Process each vendor item content
                for (const vendorItemContent of vendorItemContents) {
                    const contentType = vendorItemContent.contentType;

                    if (contentType === 'HTML' || contentType === 'HTML_NO_SPACE' || contentType === 'TEXT') {
                        const htmlItem = vendorItemContent.vendorItemContentDescriptions;
                        if (htmlItem && htmlItem[0]) {
                            vendorHtmlItemContentDescriptions.push(htmlItem[0]);
                            isHtml = true;
                        }
                    } else if (contentType === 'IMAGE_NO_SPACE' || contentType === 'IMAGE') {
                        const descriptions = vendorItemContent.vendorItemContentDescriptions;
                        if (descriptions && Array.isArray(descriptions)) {
                            for (const description of descriptions) {
                                if (description.contents && description.detailType === 'IMAGE') {
                                    noSpaceImages.push(description.contents);
                                }
                            }
                        }
                    }
                }

                // Add no space images to result
                resultImages = resultImages.concat(noSpaceImages);

                // Process HTML content
                if (isHtml) {
                    let contents = '';
                    for (const description of vendorHtmlItemContentDescriptions) {
                        if (description.contents && description.detailType === 'TEXT') {
                            contents = description.contents;
                            break;
                        }
                    }

                    if (contents) {
                        const extracted = this.extractImagesAndText(contents);
                        resultImages = resultImages.concat(extracted.images);
                        gifs = gifs.concat(extracted.gifs);
                        iframes = iframes.concat(extracted.iframes);
                        text += extracted.text + ' ';
                    }
                }
            }

            return {
                images: resultImages,
                text: text.trim(),
                gifs: gifs,
                iframes: iframes
            };

        } catch (error) {
            console.error('Error parsing BTF content:', error);
            return { images: [], text: '', gifs: [], iframes: [] };
        }
    }

    /**
     * Extract images and text from HTML content
     * @param {string} html - HTML content
     * @returns {Object} Extracted images, gifs, iframes, and text
     */
    extractImagesAndText(html) {
        try {
            const $ = cheerio.load(html);

            const images = [];
            const gifs = [];
            const iframes = [];

            // Extract images
            $('img').each((i, elem) => {
                const src = $(elem).attr('src');
                if (src) {
                    if (src.endsWith('.gif')) {
                        gifs.push(src);
                    } else {
                        images.push(src);
                    }
                }
            });

            // Extract iframes
            $('iframe').each((i, elem) => {
                const src = $(elem).attr('src');
                if (src) {
                    iframes.push(src);
                }
            });

            // Extract text
            const text = $.text().replace(/\s+/g, ' ').trim();

            return { images, gifs, iframes, text };

        } catch (error) {
            console.error('Error extracting images and text:', error);
            return { images: [], gifs: [], iframes: [], text: '' };
        }
    }

    /**
     * Convert desktop URL to mobile if needed
     * @param {string} url - Original URL
     * @returns {string} Mobile URL if isMobile is true
     */
    convertToMobileUrl(url) {
        if (!this.isMobile) {
            return url;
        }

        try {
            const urlObj = new URL(url);
            const mobileHost = urlObj.hostname.replace('www.coupang.com', 'm.coupang.com');
            const mobilePath = urlObj.pathname.replace('/vp/products/', '/vm/products/');

            const searchParams = urlObj.searchParams;
            const itemId = searchParams.get('itemId');
            const vendorItemId = searchParams.get('vendorItemId');

            const mobileUrl = new URL(`https://${mobileHost}${mobilePath}`);

            if (itemId) {
                mobileUrl.searchParams.set('itemId', itemId);
            }
            if (vendorItemId) {
                mobileUrl.searchParams.set('vendorItemId', vendorItemId);
            }

            return mobileUrl.toString();

        } catch (error) {
            console.error('Error converting to mobile URL:', error);
            // Fallback to simple replacement
            return url.replace('www.coupang.com', 'm.coupang.com');
        }
    }
}

export default CoupangStrategy; 