import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { ReadingService } from './readingService.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SPOOL_DIR = path.resolve(__dirname, '../../data');
const SPOOL_FILE = path.join(SPOOL_DIR, 'ingest_queue_spool.json');

/**
 * =========================================================================
 * HÀNG ĐỢI THÔNG ĐIỆP BẤT ĐỒNG BỘ CHO THIẾT BỊ IOT (IOT INGEST MESSAGE QUEUE)
 * =========================================================================
 * Mô hình: Producer (API /ingest) -> Persistent FIFO Queue -> Consumer Worker -> MySQL
 * Tính năng:
 *  - Xác thực x-api-key ngay tại cổng Producer (trả HTTP 401/403 tức thì nếu khóa sai)
 *  - Đẩy thông điệp vào hàng đợi FIFO & lưu đĩa (spool JSON) chống mất dữ liệu khi restart
 *  - Trả về HTTP 202 Accepted ngay lập tức (giảm độ trễ cho ESP32-S3, chống nghẽn khi nhiều trạm gửi cùng lúc)
 *  - Consumer Worker xử lý tuần tự, tự động thử lại (Retry Exponential Backoff: 2s -> 4s -> 8s)
 *  - Dead-Letter Queue (DLQ) cách ly các thông điệp lỗi sau 3 lần thử không làm tắc hàng đợi
 */
class IngestQueueService {
  constructor() {
    this.readingService = new ReadingService();
    this.queue = [];
    this.deadLetterQueue = [];
    this.isProcessing = false;
    this.seq = 0;
    this.stats = {
      totalEnqueued: 0,
      totalProcessed: 0,
      totalRetried: 0,
      totalDeadLettered: 0
    };
    this.recentEvents = [];
    this._loadSpool();
    if (this.queue.length > 0) {
      this._log(`Khôi phục ${this.queue.length} thông điệp còn tồn từ tệp spool đĩa, bắt đầu xả hàng đợi...`);
      setTimeout(() => this._consumeNext(), 1500);
    }
  }

  _log(msg) {
    const entry = `[${new Date().toLocaleTimeString('vi-VN')}] ${msg}`;
    console.log(entry);
    this.recentEvents.unshift(entry);
    if (this.recentEvents.length > 30) this.recentEvents.pop();
  }

  _saveSpool() {
    try {
      if (!fs.existsSync(SPOOL_DIR)) fs.mkdirSync(SPOOL_DIR, { recursive: true });
      const data = {
        updatedAt: new Date().toISOString(),
        pending: this.queue,
        deadLetter: this.deadLetterQueue.slice(0, 50)
      };
      fs.writeFileSync(SPOOL_FILE, JSON.stringify(data, null, 2), 'utf8');
    } catch (err) {
      console.error('[MQ-SPOOL] Không thể ghi tệp spool:', err.message);
    }
  }

  _loadSpool() {
    try {
      if (!fs.existsSync(SPOOL_FILE)) return;
      const raw = fs.readFileSync(SPOOL_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed.pending)) this.queue = parsed.pending;
      if (Array.isArray(parsed.deadLetter)) this.deadLetterQueue = parsed.deadLetter;
    } catch {
      // Bỏ qua nếu tệp spool chưa tồn tại hoặc rỗng
    }
  }

  /**
   * Producer: Xác thực thiết bị và đẩy thông điệp vào hàng đợi FIFO
   */
  async enqueue({ rawApiKey, payload }) {
    const device = await this.readingService.authenticateDevice(rawApiKey);

    this.seq += 1;
    const messageId = `MSG-${Date.now()}-${this.seq}`;
    const envelope = {
      messageId,
      deviceId: device.id,
      deviceCode: device.device_code,
      deviceName: device.name,
      rawApiKey,
      payload,
      enqueuedAt: new Date().toISOString(),
      attempts: 0,
      maxRetries: 3
    };

    this.queue.push(envelope);
    this.stats.totalEnqueued += 1;
    this._saveSpool();
    this._log(`[MQ-ENQUEUE] ${messageId} | Trạm: ${device.device_code} | Đang chờ: ${this.queue.length}`);

    // Kích hoạt Consumer Worker bất đồng bộ (không chặn phản hồi HTTP về ESP32)
    setImmediate(() => this._consumeNext());

    return {
      messageId,
      status: 'queued',
      queueLength: this.queue.length,
      deviceCode: device.device_code,
      deviceType: device.type,
      autoSchedule: device.auto_schedule || '08:00,16:00'
    };
  }

  /**
   * Consumer Worker: Rút tuần tự từng thông điệp FIFO để ghi MySQL & quét cảnh báo
   */
  async _consumeNext() {
    if (this.isProcessing || this.queue.length === 0) return;
    this.isProcessing = true;

    const msg = this.queue.shift();
    msg.attempts += 1;

    try {
      const saved = await this.readingService.ingestReading({
        rawApiKey: msg.rawApiKey,
        payload: msg.payload
      });
      this.stats.totalProcessed += 1;
      this._saveSpool();
      this._log(
        `[MQ-CONSUME] ${msg.messageId} | Trạm: ${msg.deviceCode} | Lần thử ${msg.attempts}/${msg.maxRetries} -> Lưu MySQL OK (readingId=${saved.readingId}, alerts=${saved.alertsTriggered || 0})`
      );
    } catch (err) {
      const isPermanentClientError = err.statusCode === 400 || err.statusCode === 401 || err.statusCode === 403;
      if (!isPermanentClientError && msg.attempts < msg.maxRetries) {
        this.stats.totalRetried += 1;
        const backoffMs = Math.pow(2, msg.attempts) * 1000; // 2s -> 4s -> 8s
        this._log(
          `[MQ-RETRY] ${msg.messageId} lỗi (${err.message}). Đưa lại vào hàng đợi, thử lại sau ${backoffMs / 1000}s...`
        );
        this.queue.unshift(msg);
        this._saveSpool();
        this.isProcessing = false;
        setTimeout(() => this._consumeNext(), backoffMs);
        return;
      }

      // Chuyển vào Dead-Letter Queue (DLQ) nếu vượt quá số lần thử hoặc payload sai định dạng
      this.stats.totalDeadLettered += 1;
      this.deadLetterQueue.unshift({
        ...msg,
        failedAt: new Date().toISOString(),
        lastError: err.message
      });
      if (this.deadLetterQueue.length > 50) this.deadLetterQueue.pop();
      this._saveSpool();
      this._log(`[MQ-DLQ] ${msg.messageId} chuyển sang Dead-Letter Queue: ${err.message}`);
    }

    this.isProcessing = false;
    if (this.queue.length > 0) {
      setImmediate(() => this._consumeNext());
    }
  }

  /**
   * Trả về trạng thái thời gian thực của hàng đợi thông điệp (phục vụ giám sát & demo bảo vệ)
   */
  getStatus() {
    return {
      engine: 'AgroPrecision Persistent FIFO Message Queue',
      isProcessing: this.isProcessing,
      pendingCount: this.queue.length,
      deadLetterCount: this.deadLetterQueue.length,
      stats: { ...this.stats },
      pendingPreview: this.queue.slice(0, 10).map((m) => ({
        messageId: m.messageId,
        deviceCode: m.deviceCode,
        enqueuedAt: m.enqueuedAt,
        attempts: m.attempts
      })),
      recentEvents: this.recentEvents.slice(0, 15)
    };
  }
}

export const ingestQueueService = new IngestQueueService();
