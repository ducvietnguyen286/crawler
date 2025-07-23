import BaseCrawlerStrategy from './BaseCrawlerStrategy.js';

class ElevenStStrategy extends BaseCrawlerStrategy {
    constructor(proxyManager, availableProxies) {
        super(proxyManager, availableProxies);
        this.domain = '11st';
        this.isMobile = false; // Set to true if mobile version should be used
    }

    canHandle(url) {
        return url.includes('11st.co.kr');
    }

    getHomeUrl() {
        return this.isMobile ? 'https://m.11st.co.kr' : 'https://www.11st.co.kr';
    }

    getSelectors() {
        // Fallback selectors for when JSON-LD is not available
        return {
            name: '.product_name',
            description: '.product_description',
            stock: '.product_option',
            brand: '.product_brand',
            mainImage: '.product_image img',
            skuImages: '.product_thumb img',
            thumbnails: '.product_thumb img',
            price: '.product_price strong',
            freeShipping: '.delivery_info',
            itemId: '[data-product-id]',
            vendorId: '[data-seller-id]',
            images: '.product_image img, .product_thumb img'
        };
    }

    getJsonLdMapping() {
        // 11st specific JSON-LD field mapping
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
        const itemId = urlObj.searchParams.get('prdNo') || urlObj.searchParams.get('productId') || '';

        // Extract vendor ID from URL
        const vendorId = urlObj.searchParams.get('sellerId') || urlObj.searchParams.get('sellerKey') || '';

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

        // Convert www.11st.co.kr to m.11st.co.kr
        return url.replace('www.11st.co.kr', 'm.11st.co.kr');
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

export default ElevenStStrategy; 