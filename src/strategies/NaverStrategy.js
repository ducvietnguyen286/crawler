import BaseCrawlerStrategy from './BaseCrawlerStrategy.js';

class NaverStrategy extends BaseCrawlerStrategy {
    constructor(proxyManager, availableProxies) {
        super(proxyManager, availableProxies);
        this.domain = 'naver';
        this.isMobile = false; // Set to true if mobile version should be used
    }

    canHandle(url) {
        return url.includes('shopping.naver.com') || url.includes('smartstore.naver.com');
    }

    getHomeUrl() {
        return this.isMobile ? 'https://m.shopping.naver.com' : 'https://shopping.naver.com';
    }

    getSelectors() {
        // Fallback selectors for when JSON-LD is not available
        return {
            name: '.h1_product',
            description: '.product_article',
            stock: '.product_option_area',
            brand: '.product_brand',
            mainImage: '.product_image img',
            skuImages: '.product_thumb img',
            thumbnails: '.product_thumb img',
            price: '.product_price strong',
            freeShipping: '.product_delivery_info',
            itemId: '[data-product-id]',
            vendorId: '[data-store-id]',
            images: '.product_image img, .product_thumb img'
        };
    }

    getJsonLdMapping() {
        // Naver specific JSON-LD field mapping
        return {
            name: 'name',
            description: 'description',
            price: 'offers.price',
            currency: 'offers.priceCurrency',
            brand: 'brand.name',
            image: 'image[0]',
            sku: 'sku',
            mpn: 'mpn',
            gtin: 'gtin13',
            availability: 'offers.availability',
            url: 'url',
            category: 'category'
        };
    }

    getCategories(jsonLdData) {
        // Try to extract categories from BreadcrumbList JSON-LD
        const breadcrumbJsonLd = jsonLdData.find(data =>
            data['@type'] === 'BreadcrumbList'
        );

        if (breadcrumbJsonLd && breadcrumbJsonLd.itemListElement) {
            const categories = breadcrumbJsonLd.itemListElement
                .filter(item => item['@type'] === 'ListItem')
                .map(item => ({
                    id: item.position,
                    name: item.name,
                    url: item.item,
                    position: item.position
                }));
            return categories;
        }

        // Fallback: try to get category from Product JSON-LD
        const productJsonLd = jsonLdData.find(data => data['@type'] === 'Product');
        if (productJsonLd && productJsonLd.category) {
            return [{
                id: 1,
                name: productJsonLd.category,
                url: '',
                position: 1
            }];
        }

        return [];
    }

    getMetadata($, productInfo, url) {
        const urlObj = new URL(url);
        const pathParts = urlObj.pathname.split('/');

        // Extract product ID from URL path
        const productId = pathParts[pathParts.length - 1] || '';

        // Try to extract item ID from URL parameters
        const itemId = urlObj.searchParams.get('nvMid') || urlObj.searchParams.get('productId') || '';

        // Extract vendor ID from URL (for smartstore)
        const vendorId = urlObj.searchParams.get('storeId') || urlObj.searchParams.get('channelNo') || '';

        // Get meta URL from og:url tag
        const metaUrl = $('meta[property="og:url"]').attr('content') || url;

        return {
            metaUrl: metaUrl,
            productId: productId,
            itemId: itemId,
            vendorItemId: vendorId
        };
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

        // Convert shopping.naver.com to m.shopping.naver.com
        // Convert smartstore.naver.com to m.smartstore.naver.com
        return url.replace('shopping.naver.com', 'm.shopping.naver.com')
            .replace('smartstore.naver.com', 'm.smartstore.naver.com');
    }

    /**
     * Override crawl method to handle mobile URL conversion
     */
    async crawl(url, proxy, logObject) {
        const processUrl = this.convertToMobileUrl(url);
        return super.crawl(processUrl, proxy, logObject);
    }

    async crawlWithBrowserOnly(url, proxy, logObject) {
        const processUrl = this.convertToMobileUrl(url);
        return super.crawlWithBrowserOnly(processUrl, proxy, logObject);
    }
}

export default NaverStrategy; 