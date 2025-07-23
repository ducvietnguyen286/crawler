// src/services/SimpleIPNotifier.js
import logger from '../utils/logger.js';

class SimpleIPNotifier {
    constructor() {
        // ✅ SINGLETON PATTERN: Nếu đã có instance, return instance cũ
        if (SimpleIPNotifier.instance) {
            return SimpleIPNotifier.instance;
        }
        
        // Khởi tạo data cho instance đầu tiên
        this.timeLifeList = new Map(); // Đổi tên cho đúng với sơ đồ
        this.defaultBanDuration = 30 * 60 * 1000; // 30 phút default
        
        // Lưu instance để reuse
        SimpleIPNotifier.instance = this;
        return this;
    }

    /**
     * Task 8: Notice a blocked IP
     */
    noticeBlockedIP(proxy, logObject, error, site = 'unknown') {
        try {
            const ipKey = `${proxy.host}:${proxy.port}`;
            const banDuration = this.getBannedDuration(error.message, site);

            const blockInfo = {
                proxyId: proxy.id,
                host: proxy.host,
                port: proxy.port,
                blockType: 'banned',                    // ✅ THÊM: block-type
                blockedAt: new Date(),
                bannedUntil: new Date(Date.now() + banDuration), // ✅ THÊM: timestamp tracking
                error: error.message,
                country: proxy.country || 'unknown',
                site: site                              // ✅ THÊM: site category
            };

            // Store blocked IP trong TimeLife List
            this.timeLifeList.set(ipKey, blockInfo);

            // Log notification với thông tin mới
            logger.warn(`🚨 TIMELIFE LIST - IP BANNED: ${ipKey}`, {
                proxyId: proxy.id,
                blockType: blockInfo.blockType,
                bannedUntil: blockInfo.bannedUntil,
                site: site,
                duration: `${banDuration/1000/60} minutes`
            });

            // Add to log object
            if (logObject && logObject.addStep) {
                logObject.addStep('ip_banned_timelife', blockInfo);
            }

            console.log(`🚨 TIMELIFE LIST: IP ${ipKey} banned until ${blockInfo.bannedUntil.toLocaleString()}`);

        } catch (err) {
            logger.error('SimpleIPNotifier error:', err);
        }
    }

    /**
     * ✅ THÊM: Xác định thời gian ban dựa trên error và site
     */
    getBannedDuration(errorMessage, site) {
        const message = errorMessage.toLowerCase();
        
        // Dựa trên loại lỗi
        if (message.includes('403') || message.includes('forbidden')) {
            return 60 * 60 * 1000; // 1 giờ cho 403
        }
        if (message.includes('429') || message.includes('rate limit')) {
            return 15 * 60 * 1000; // 15 phút cho rate limit
        }
        if (message.includes('captcha') || message.includes('cloudflare')) {
            return 2 * 60 * 60 * 1000; // 2 giờ cho captcha/cloudflare
        }
        
        // Dựa trên site (một số site nghiêm khắc hơn)
        if (site === 'coupang') {
            return 45 * 60 * 1000; // 45 phút cho Coupang
        }
        if (site === 'naver') {
            return 30 * 60 * 1000; // 30 phút cho Naver
        }
        
        return this.defaultBanDuration; // 30 phút default
    }

    /**
     * ✅ THÊM: Kiểm tra IP có đang bị banned không
     */
    isIPBanned(host, port) {
        const ipKey = `${host}:${port}`;
        const blockInfo = this.timeLifeList.get(ipKey);
        
        if (!blockInfo) return false;
        
        // Kiểm tra hết hạn chưa
        if (blockInfo.bannedUntil && new Date() > blockInfo.bannedUntil) {
            // Hết hạn → chuyển về working
            this.markIPAsWorking(host, port);
            return false;
        }
        
        return blockInfo.blockType === 'banned';
    }

    /**
     * ✅ THÊM: Đánh dấu IP là working
     */
    markIPAsWorking(host, port) {
        const ipKey = `${host}:${port}`;
        const blockInfo = this.timeLifeList.get(ipKey);
        
        if (blockInfo) {
            blockInfo.blockType = 'working';
            blockInfo.bannedUntil = null;
            this.timeLifeList.set(ipKey, blockInfo);
            
            logger.info(`✅ IP ${ipKey} marked as WORKING`);
        }
    }

    /**
     * Get TimeLife List (NÂNG CẤP từ getBlockedIPs)
     */
    getTimeLifeList(filterSite = null) {
        const currentTime = new Date();
        const list = Array.from(this.timeLifeList.entries()).map(([ip, info]) => {
            // Auto-check expiry
            if (info.bannedUntil && currentTime > info.bannedUntil && info.blockType === 'banned') {
                info.blockType = 'working';
                info.bannedUntil = null;
            }
            
            return {
                ip: ip,
                ...info,
                isExpired: info.bannedUntil ? currentTime > info.bannedUntil : false,
                timeRemaining: info.bannedUntil ? Math.max(0, info.bannedUntil - currentTime) : 0
            };
        });

        // Filter by site if requested
        const filteredList = filterSite ? 
            list.filter(item => item.site === filterSite) : 
            list;

        return {
            totalIPs: filteredList.length,
            bannedIPs: filteredList.filter(item => item.blockType === 'banned').length,
            workingIPs: filteredList.filter(item => item.blockType === 'working').length,
            timeLifeList: filteredList,
            lastUpdate: new Date()
        };
    }

    /**
     * ✅ THÊM: Cleanup expired IPs
     */
    cleanupExpiredIPs() {
        const currentTime = new Date();
        let cleanedCount = 0;

        for (const [ipKey, blockInfo] of this.timeLifeList.entries()) {
            if (blockInfo.bannedUntil && currentTime > blockInfo.bannedUntil) {
                if (blockInfo.blockType === 'banned') {
                    this.markIPAsWorking(blockInfo.host, blockInfo.port);
                    cleanedCount++;
                }
            }
        }

        if (cleanedCount > 0) {
            logger.info(`🧹 Cleaned up ${cleanedCount} expired banned IPs`);
        }

        return cleanedCount;
    }

    // ✅ GIỮ LẠI: Backward compatibility
    getBlockedIPs() {
        return this.getTimeLifeList();
    }
}

// ✅ THÊM: Static method để reset instance (for testing)
SimpleIPNotifier.resetInstance = () => {
    SimpleIPNotifier.instance = null;
};

export default SimpleIPNotifier;