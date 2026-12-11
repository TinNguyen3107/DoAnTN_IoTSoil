import { ReadingService } from '../services/readingService.js';
import { ingestQueueService } from '../services/ingestQueueService.js';

const readingService = new ReadingService();

export class ReadingController {
  /**
   * POST /api/readings/ingest
   * Cổng Producer tiếp nhận số đo từ thiết bị IoT -> đẩy vào Hàng đợi thông điệp FIFO (HTTP 202 Accepted)
   * (Hỗ trợ ?sync=true nếu cần xử lý đồng bộ trực tiếp để kiểm thử)
   */
  async ingest(req, res) {
    try {
      const rawApiKey = req.headers['x-api-key'] || req.body?.api_key;
      const payload = req.body;

      if (req.query?.sync === 'true') {
        const result = await readingService.ingestReading({ rawApiKey, payload });
        return res.status(201).json({
          success: true,
          message: 'Tiếp nhận bản ghi số đo thành công (đồng bộ)!',
          data: result
        });
      }

      const queued = await ingestQueueService.enqueue({ rawApiKey, payload });
      return res.status(202).json({
        success: true,
        queued: true,
        message: 'Đã đưa thông điệp vào hàng đợi xử lý bất đồng bộ!',
        deviceType: queued.deviceType,
        autoSchedule: queued.autoSchedule,
        data: queued
      });
    } catch (err) {
      const statusCode = err.statusCode || 400;
      return res.status(statusCode).json({
        success: false,
        message: err.message
      });
    }
  }

  /**
   * GET /api/readings/queue-status
   * Giám sát trạng thái hàng đợi thông điệp IoT (Pending, Processed, Retried, DLQ)
   */
  async getQueueStatus(req, res) {
    return res.status(200).json({
      success: true,
      data: ingestQueueService.getStatus()
    });
  }

  /**
   * GET /api/readings/latest?deviceId=...
   * Lấy bản ghi số đo mới nhất của một trạm
   */
  async getLatest(req, res) {
    try {
      const { deviceId } = req.query;
      const reading = await readingService.getLatestReading(deviceId, req.user);

      return res.status(200).json({
        success: true,
        data: reading
      });
    } catch (err) {
      return res.status(err.statusCode || 400).json({
        success: false,
        message: err.message
      });
    }
  }

  /**
   * GET /api/readings/device/:deviceId/recent
   * Lấy danh sách số đo gần đây của trạm
   */
  async getRecent(req, res) {
    try {
      const { deviceId } = req.params;
      const limit = req.query.limit ? Number(req.query.limit) : 20;
      const readings = await readingService.getRecentReadings(deviceId, limit, req.user);

      return res.status(200).json({
        success: true,
        data: readings
      });
    } catch (err) {
      return res.status(err.statusCode || 400).json({
        success: false,
        message: err.message
      });
    }
  }

  /**
   * GET /api/readings/history?deviceId=...&fromDate=...&toDate=...
   * UC-10: Tra cứu biểu đồ chuỗi thời gian kết hợp sự kiện bón phân
   */
  async getHistory(req, res) {
    try {
      const { deviceId, fromDate, toDate } = req.query;
      const result = await readingService.getTelemetryHistory({
        deviceId,
        fromDate,
        toDate,
        currentUser: req.user
      });

      return res.status(200).json({
        success: true,
        data: result
      });
    } catch (err) {
      const statusCode = err.statusCode || 400;
      return res.status(statusCode).json({
        success: false,
        message: err.message
      });
    }
  }

  /**
   * GET /api/readings/export-csv?deviceId=...&fromDate=...&toDate=...
   * UC-11: Xuất báo cáo dữ liệu đo lường định dạng CSV (UTF-8 BOM)
   */
  async exportCsv(req, res) {
    try {
      const { deviceId, fromDate, toDate } = req.query;
      const { filename, csvContent, totalRows } = await readingService.generateCsvExport({
        deviceId,
        fromDate,
        toDate,
        currentUser: req.user
      });

      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('X-Total-Rows', totalRows);

      const buffer = Buffer.from(csvContent, 'utf8');
      return res.status(200).send(buffer);
    } catch (err) {
      const statusCode = err.statusCode || 400;
      return res.status(statusCode).json({
        success: false,
        message: err.message
      });
    }
  }
}
