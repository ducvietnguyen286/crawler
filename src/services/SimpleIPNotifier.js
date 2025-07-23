// src/services/SimpleIPNotifier.js
import logger from '../utils/logger.js';

class SimpleIPNotifier {
    constructor() {
        this.blockedIPs = new Map(); // Lưu trong memory
    }

    /**
     * Task 8: Notice a blocked IP
     */
    noticeBlockedIP(proxy, logObject, error) {
        try {
            const ipKey = `${proxy.host}:${proxy.port}`;
            const blockInfo = {
                proxyId: proxy.id,
                host: proxy.host,
                port: proxy.port,
                blockedAt: new Date(),
                error: error.message,
                country: proxy.country || 'unknown'
            };

            // Store blocked IP
            this.blockedIPs.set(ipKey, blockInfo);

            // Log notification
            logger.warn(`🚨 TASK 8 - IP BLOCKED DETECTED: ${ipKey}`, {
                proxyId: proxy.id,
                error: error.message,
                country: proxy.country
            });

            // Add to log object
            if (logObject && logObject.addStep) {
                logObject.addStep('ip_blocked_noticed', blockInfo);
            }

            console.log(`🚨 TASK 8 NOTIFICATION: IP ${ipKey} has been blocked!`);

        } catch (err) {
            logger.error('SimpleIPNotifier error:', err);
        }
    }

    /**
     * Get all blocked IPs
     */
    getBlockedIPs() {
        const blockedList = Array.from(this.blockedIPs.entries()).map(([ip, info]) => ({
            ip: ip,
            ...info
        }));

        return {
            totalBlockedIPs: blockedList.length,
            blockedIPs: blockedList,
            lastUpdate: new Date()
        };
    }
}

export default SimpleIPNotifier;