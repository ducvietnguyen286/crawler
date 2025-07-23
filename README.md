# TokTak Crawler System

A comprehensive Node.js crawler system built with Express.js, RabbitMQ, Redis, and Puppeteer for crawling e-commerce websites with advanced features including proxy rotation, user behavior simulation, and intelligent fallback mechanisms.

## Features

- **Dual Crawling Modes**: HTTP requests (axios) with fallback to headless browsing (Puppeteer)
- **Browser Pool Management**: Efficient resource usage with tab reuse instead of creating new browser instances
- **User Behavior Simulation**: Configurable behavior sequences that mimic human browsing patterns
- **Proxy Management**: GMT timezone-based proxy selection with South Korea preference
- **Strategy Pattern**: Domain-specific crawling strategies (Coupang, Naver, 11st)
- **Intelligent Retry Logic**: Up to 2 retries with different proxy/user-agent combinations
- **Queue System**: Redis-based job queue for failed crawls with worker processing
- **Comprehensive Logging**: Detailed logging with external logging server integration
- **Health Monitoring**: Built-in health checks and statistics endpoints

## Architecture

```
┌─────────────────┐    ┌─────────────────┐    ┌─────────────────┐
│   Express API   │    │   Worker Pool   │    │  Browser Pool   │
│   (REST API)    │    │   (Crawler)     │    │   (Puppeteer)   │
└─────────────────┘    └─────────────────┘    └─────────────────┘
         │                       │                       │
         ▼                       ▼                       ▼
┌─────────────────┐    ┌─────────────────┐    ┌─────────────────┐
│      Redis      │    │    RabbitMQ     │    │  Proxy Manager  │
│   (Cache/Job)   │    │   (Job Queue)   │    │  (GMT Based)    │
└─────────────────┘    └─────────────────┘    └─────────────────┘
```

## Installation

1. Clone the repository:
```bash
git clone <repository-url>
cd toktak-crawler
```

2. Install dependencies:
```bash
npm install
```

3. Configure environment variables (create `.env` file):
```bash
# Server Configuration
PORT=3000
NODE_ENV=development

# Redis Configuration
REDIS_URL=redis://localhost:6379
REDIS_TTL=300

# RabbitMQ Configuration
RABBITMQ_URL=amqp://toktak:toktak123@localhost:5672
QUEUE_NAME=crawler_queue

# Worker Configuration
WORKER_THREADS=3
MAX_RETRIES=2
RETRY_DELAY=1000

# Puppeteer Configuration
PUPPETEER_HEADLESS=true
PUPPETEER_TIMEOUT=30000
PUPPETEER_VIEWPORT_WIDTH=1920
PUPPETEER_VIEWPORT_HEIGHT=1080

# Logging Configuration
LOG_LEVEL=info
LOG_FILE=logs/app.log  # Directory and base filename (actual files will be app-YYYY-MM-DD.log)
LOGGING_SERVER_URL=http://localhost:3001/api/logs

# Log Rotation Configuration (Optional)
LOG_MAX_FILES=14d          # Keep logs for 14 days
LOG_MAX_SIZE=100m          # Rotate when file reaches 100MB
LOG_DATE_PATTERN=YYYY-MM-DD # Date pattern for log files
LOG_ZIPPED_ARCHIVE=true    # Compress archived logs (default: true)
```

### Redis Key Structure

All Redis keys use the prefix `toktak_crawler:` for namespace isolation:

- **Job Status**: `toktak_crawler:job:{request_id}`
- **Crawling Results**: `toktak_crawler:result:{request_id}`
- **Job Queue**: `toktak_crawler:queue:{queue_name}`

This ensures clean separation when multiple applications share the same Redis instance.

**Note:** When using development mode (`npm run dev`), nodemon automatically restarts the server when you modify the `.env` file or any source files.

4. Start Redis and RabbitMQ using Docker Compose:
```bash
docker-compose up -d redis rabbitmq
```

## Usage

### Starting the Services

1. **Start the API server:**
```bash
npm start
# or for development
npm run dev
```

2. **Start the worker crawler:**
```bash
npm run worker
# or for development
npm run dev:worker
```

### API Endpoints

#### POST `/api/crawl`
Crawl a URL with automatic retry and queue fallback.

**Request:**
```json
{
  "request_id": "unique-request-id",
  "url": "https://www.coupang.com/vp/products/123456"
}
```

**Response:**
```json
{
  "status": "success",
  "data": {
    "name": "Product Name",
    "price": "29,900원",
    "description": "Product description",
    "domain": "coupang",
    "brand": "Brand Name",
    "image": "https://image-url.jpg",
    "url": "https://www.coupang.com/vp/products/123456",
    "stock": 1,
    "show_free_shipping": 1
  }
}
```

#### GET `/api/status?request_id=your-request-id`
Get the status of a crawling job.

**Response:**
```json
{
  "status": "done",
  "timestamp": "2024-01-01T12:00:00Z",
  "data": { /* product data */ }
}
```

#### GET `/api/stats`
Get system statistics.

**Response:**
```json
{
  "queueLength": 5,
  "proxyStats": {
    "totalProxies": 6,
    "availableProxies": 4,
    "koreanProxies": 2
  },
  "browserPoolStats": {
    "totalBrowsers": 3,
    "browsers": {
      "proxy1:8080": { "connected": true, "tabCount": 2 }
    }
  }
}
```

#### GET `/api/health`
Health check endpoint.

## Configuration

### Proxy Configuration
Edit `config/proxy-config.json` to configure your proxies:

```json
{
  "proxies": [
    {
      "id": "kr-proxy-1",
      "host": "proxy1.example.com",
      "port": 8080,
      "username": "username",
      "password": "password",
      "country": "KR",
      "timezone": "Asia/Seoul",
      "type": "http",
      "active": true
    }
  ]
}
```

### User Behavior Configuration
Edit `config/user-behavior.json` to customize crawling behavior:

```json
{
  "coupang": {
    "1": {
      "action": "redirect",
      "target": "home_url",
      "description": "Navigate to homepage"
    },
    "2": {
      "action": "wait",
      "duration": "1s",
      "description": "Wait for page load"
    },
    "3": {
      "action": "scrolldown_to_element",
      "selector": ".search-bar",
      "description": "Scroll to search bar"
    }
  }
}
```

## How It Works

### Crawling Process

1. **HTTP First**: The system attempts to crawl using axios HTTP requests first
2. **Fallback to Browser**: If HTTP fails or returns insufficient data, it falls back to headless browsing
3. **Behavior Simulation**: The browser follows configured behavior patterns to mimic human browsing
4. **Retry Logic**: Up to 2 retries with different proxy/user-agent combinations
5. **Queue Fallback**: If all retries fail, the job is queued for later processing by workers

### Browser Pool Management

- **Resource Efficiency**: Reuses browser instances instead of creating new ones
- **Tab Management**: Opens new tabs for each crawling session
- **Cookie Isolation**: Clears cookies and storage for each new session
- **Automatic Cleanup**: Closes idle browsers and manages resources

### Proxy Management

- **GMT-Based Selection**: Only uses proxies in business hours (09:00-23:30 GMT)
- **South Korea Preference**: Prioritizes Korean proxies when available
- **Failure Tracking**: Tracks and disables failed proxies automatically
- **Health Monitoring**: Monitors proxy health and availability

## API Endpoints

### POST /api/crawl
Start a new crawling job.

**Request Body:**
```json
{
  "request_id": "unique-request-id",
  "url": "https://example.com/product"
}
```

**Responses:**
- `200 OK`: Job started successfully
- `400 Bad Request`: Invalid request data
- `500 Internal Server Error`: Server error

### GET /api/status
Get job status by request_id.

**Query Parameters:**
- `request_id`: The unique request identifier

**Responses:**
- `200 OK`: Job status returned
- `404 Not Found`: Job not found
- `500 Internal Server Error`: Server error

### DELETE /api/crawl/:request_id
Cancel a queued job (only works if job is in 'queued' status).

**Path Parameters:**
- `request_id`: The unique request identifier

**Responses:**
- `200 OK`: Job cancelled successfully
- `404 Not Found`: Job not found
- `409 Conflict`: Cannot cancel job (already running/completed)
- `500 Internal Server Error`: Server error

### GET /api/stats
Get crawler statistics.

**Responses:**
- `200 OK`: Statistics returned

### GET /api/health
Health check endpoint.

**Responses:**
- `200 OK`: All services healthy
- `503 Service Unavailable`: Some services unhealthy

## Multi-Server Usage Example

When running multiple servers, use the cancel API to prevent redundant work:

```javascript
// Example: Call same request_id on multiple servers
const requestId = 'product-123-' + Date.now();
const url = 'https://example.com/product';

// Start crawling on all servers
const servers = ['server1:3000', 'server2:3000', 'server3:3000'];
const promises = servers.map(server => 
  fetch(`http://${server}/api/crawl`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ request_id: requestId, url })
  })
);

// Wait for first successful response
Promise.race(promises.map(p => p.then(res => res.json())))
  .then(result => {
    if (result.success) {
      // Cancel on all other servers
      servers.forEach(server => {
        fetch(`http://${server}/api/crawl/${requestId}`, {
          method: 'DELETE'
        }).catch(err => console.log(`Cancel failed on ${server}:`, err));
      });
    }
  });
```

## Supported Domains

Currently supports:
- **Coupang** (coupang.com)
- **Naver Shopping** (shopping.naver.com)
- **11st** (11st.co.kr)

## Monitoring and Logging

- **Comprehensive Logging**: Every action is logged with detailed metadata
- **Daily Log Rotation**: Log files are automatically rotated daily
- **Automatic Cleanup**: Old log files are automatically deleted after 14 days
- **Log Compression**: Archived log files are compressed to save disk space
- **External Logging**: Sends logs to external logging server
- **Health Checks**: Built-in health monitoring for all components
- **Statistics**: Real-time statistics for monitoring system performance

### Log File Structure

Log files are organized by date and type:

```
logs/
├── app-2024-01-01.log        # Daily application logs
├── app-2024-01-02.log
├── app-2024-01-03.log.gz     # Compressed older logs
├── error-2024-01-01.log      # Daily error logs
├── error-2024-01-02.log
└── error-2024-01-03.log.gz   # Compressed older error logs
```

**Log Retention Policy:**
- **Max Files**: 14 days (configurable)
- **Max Size**: 100MB per file (auto-rotate when exceeded)
- **Compression**: Older logs are automatically compressed
- **Auto-deletion**: Files older than 14 days are automatically removed

## Docker Deployment

Run the entire system with Docker:

```bash
docker-compose up -d
```

This will start:
- Redis (port 6379)
- RabbitMQ (port 5672, management UI on 15672)
- Application server (port 3000)
- Worker processes

## Development

### Running Tests
```bash
npm test
```

### Linting
```bash
npm run lint
```

### Development Mode
```bash
npm run dev        # Start API server with auto-reload
npm run dev:worker # Start worker with auto-reload
```

**Nodemon Configuration:**
- Automatically restarts when files in `src/`, `config/`, or `.env` change
- Ignores log files and node_modules
- Type `rs` to manually restart during development
- Supports `.js`, `.json`, and `.env` file extensions

**Testing .env file changes:**
1. Verify nodemon configuration: `npm run test:nodemon`
2. Start development server: `npm run dev`
3. Change any value in `.env` file
4. Save the file - nodemon should automatically restart
5. Check console output for restart message

## Troubleshooting

### Common Issues

1. **Browser Pool Issues**: Check if Chrome/Chromium is properly installed
2. **Proxy Connection**: Verify proxy credentials and connectivity
3. **Memory Issues**: Adjust browser pool size in configuration
4. **Queue Backup**: Monitor queue length and scale workers accordingly
5. **Nodemon Not Restarting**: Check if `nodemon.json` exists and `.env` is being watched

### Debug Mode

Set `LOG_LEVEL=debug` for detailed logging:

```bash
LOG_LEVEL=debug npm start
```

### Testing Log Rotation

To test log rotation functionality:

```bash
# Create a test script
node -e "
const logger = require('./src/utils/logger');
setInterval(() => {
    logger.info('Test log message - ' + new Date().toISOString());
    logger.error('Test error message - ' + new Date().toISOString());
}, 1000);
"
```

Check the `logs/` directory for:
- `app-YYYY-MM-DD.log` (all logs)
- `error-YYYY-MM-DD.log` (error logs only)
- Compressed `.gz` files for older logs

## Contributing

1. Fork the repository
2. Create a feature branch
3. Make your changes
4. Add tests if applicable
5. Submit a pull request

## License

MIT License - see LICENSE file for details.

## Support

For issues and questions, please create an issue in the repository or contact the development team. 
