// vietnd/test_crawler_log.js
const axios = require('axios');
const fs = require('fs');
const path = require('path');

const LOG_PATH = path.join(__dirname, '../logs/combined-cjs.log');
const JOB_API = 'http://localhost:3000/api/crawl'; // Sửa lại endpoint nếu cần

// Helper: đọc log mới nhất
function readLatestLogs() {
    const logs = fs.readFileSync(LOG_PATH, 'utf8').split('\n').filter(Boolean);
    return logs.slice(-50).map(line => {
        try { return JSON.parse(line); } catch { return null; }
    }).filter(Boolean);
}

// Test 1: Gửi job crawl hợp lệ
async function testValidJob() {
    const job = {
        url: 'https://www.coupang.com/vp/products/111244699',
        strategy: 'coupang',
        // Thêm các trường khác nếu cần
    };
    await axios.post(JOB_API, job);
    console.log('Sent valid job');
}

// Test 2: Gửi job với URL không hợp lệ
async function testInvalidUrl() {
    const job = {
        url: 'https://invalid-domain.com/abc',
        strategy: 'coupang',
    };
    await axios.post(JOB_API, job);
    console.log('Sent invalid URL job');
}

// Test 3: Gửi job với proxy lỗi
async function testInvalidProxy() {
    const job = {
        url: 'https://www.coupang.com/vp/products/8244522823',
        strategy: 'coupang',
        proxy: { host: '127.0.0.1', port: 9999 } // proxy lỗi
    };
    await axios.post(JOB_API, job);
    console.log('Sent invalid proxy job');
}

// Test 4: Gửi nhiều job liên tiếp
async function testMultipleJobs() {
    for (let i = 0; i < 3; i++) {
        await testValidJob();
    }
    console.log('Sent multiple jobs');
}

// Test 5: Kiểm tra logObject.addStep (trace nội bộ)
// => Đọc log, tìm các step nội bộ (nếu logObject được ghi ra file log)

function checkLogStructure(logs) {
    logs.forEach(log => {
        if (!log.processId || !log.action) {
            console.error('❌ Log thiếu processId hoặc action:', log);
        }
        if (!log.timestamp) {
            console.error('❌ Log thiếu timestamp:', log);
        }
        // Kiểm tra các trường details, jobId, v.v. nếu cần
    });
    console.log('✅ Đã kiểm tra cấu trúc log');
}

async function main() {
    await testValidJob();
    await testInvalidUrl();
    await testInvalidProxy();
    await testMultipleJobs();

    // Đợi log được ghi ra file
    setTimeout(() => {
        const logs = readLatestLogs();
        checkLogStructure(logs);

        // Kiểm tra các action đặc biệt (retry, error, success, ...)
        const actions = logs.map(l => l.action);
        console.log('Các action xuất hiện:', [...new Set(actions)]);
    }, 5000);
}

main();