import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

class FileUtils {
    static saveHtmlToFile(url, response, logObject) {
        // Generate a safe filename from the URL
        function sanitizeFilename(url) {
            return url.replace(/[^a-z0-9]/gi, '_').toLowerCase();
        }

        const htmlDir = path.resolve(__dirname, '../../debug_html');
        if (!fs.existsSync(htmlDir)) {
            fs.mkdirSync(htmlDir, { recursive: true });
        }

        const filename = `${sanitizeFilename(url)}_${Date.now()}.html`;
        const filePath = path.join(htmlDir, filename);

        try {
            fs.writeFileSync(filePath, response.data || response.body, 'utf8');
            logObject.addStep('html_saved', { filePath });
        } catch (err) {
            logObject.addStep('html_save_error', { error: err.message });
        }
    }

    static saveCheerioToFile($, logObject) {
        const htmlDir = path.resolve(__dirname, '../../debug_html');
        if (!fs.existsSync(htmlDir)) {
            fs.mkdirSync(htmlDir, { recursive: true });
        }

        const filename = `cheerio_${Date.now()}.html`;
        const filePath = path.join(htmlDir, filename);

        try {
            fs.writeFileSync(filePath, $.html(), 'utf8');
            logObject.addStep('cheerio_saved', { filePath });
        } catch (err) {
            logObject.addStep('cheerio_save_error', { error: err.message });
        }
    }
}

export default FileUtils;