import crypto from 'crypto';
import { ReadingRepository } from '../repositories/readingRepository.js';
import { AlertService } from './alertService.js';

const VN_TIMEZONE = 'Asia/Ho_Chi_Minh';

const getVietnamParts = (input) => {
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: VN_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }).formatToParts(d);
  const map = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }
  const hh = map.hour === '24' ? '00' : map.hour;
  return {
    year: map.year,
    month: map.month,
    day: map.day,
    hour: hh,
    minute: map.minute,
    second: map.second
  };
};

const formatVietnamDate = (input) => {
  if (typeof input === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input)) {
    return input;
  }
  const p = getVietnamParts(input);
  return p ? `${p.year}-${p.month}-${p.day}` : '';
};

const formatVietnamDateTime = (input) => {
  const p = getVietnamParts(input);
  return p ? `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}` : '';
};

const formatLocalDate = (input) => {
  if (typeof input === 'string' && /^\d{4}-\d{2}-\d{2}/.test(input)) {
    return input.slice(0, 10);
  }
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

const formatLocalDateTime = (input) => {
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return '';
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  const sec = String(d.getSeconds()).padStart(2, '0');
  return `${formatLocalDate(d)} ${hh}:${min}:${sec}`;
};

const toDbBoundaryFromVnDate = (isoDate, endOfDay = false) => {
  const suffix = endOfDay ? 'T23:59:59+07:00' : 'T00:00:00+07:00';
  const parsed = new Date(`${isoDate}${suffix}`);
  return Number.isNaN(parsed.getTime())
    ? `${isoDate} ${endOfDay ? '23:59:59' : '00:00:00'}`
    : formatLocalDateTime(parsed);
};

export class ReadingService {
  constructor() {
    this.readingRepo = new ReadingRepository();
    this.alertService = new AlertService();
  }

  /**
   * Tính mã băm SHA-256 từ chuỗi API Key thô
   */
  hashApiKey(rawKey) {
    if (!rawKey || typeof rawKey !== 'string') return '';
    return crypto.createHash('sha256').update(rawKey.trim()).digest('hex');
  }

  /**
   * Xác thực thiết bị bằng API Key (dùng chung cho Producer hàng đợi và Ingest trực tiếp)
   */
  async authenticateDevice(rawApiKey) {
    if (!rawApiKey) {
      const err = new Error('Yêu cầu bị từ chối: Thiếu khóa định danh API Key (Header "x-api-key").');
      err.statusCode = 401;
      throw err;
    }

    const keyHash = this.hashApiKey(rawApiKey);
    const device = await this.readingRepo.findDeviceByApiKeyHash(keyHash);

    if (!device) {
      const err = new Error('Xác thực thất bại: Mã API Key không hợp lệ hoặc thiết bị không tồn tại.');
      err.statusCode = 401;
      throw err;
    }

    if (device.provisioning_status && device.provisioning_status !== 'active') {
      const err = new Error(`Thiết bị "${device.name}" chưa hoàn tất kích hoạt hoặc đang chờ ghép nối khóa mới.`);
      err.statusCode = 403;
      throw err;
    }

    if (!device.is_active) {
      const err = new Error(`Thiết bị "${device.name}" đang bị quản trị viên tạm khóa. Máy chủ từ chối tiếp nhận gói tin.`);
      err.statusCode = 403;
      throw err;
    }

    return device;
  }

  /**
   * UC-06 & UC-07: Tiếp nhận và xử lý số đo từ thiết bị IoT
   * Kèm tự động quét ngưỡng cảnh báo (Hình 3.7.2 Step 8)
   */
  async ingestReading({ rawApiKey, payload }) {
    // 1 & 2. Xác thực API Key và trạng thái hoạt động của thiết bị
    const device = await this.authenticateDevice(rawApiKey);

    // 3. Kiểm tra và chuẩn hóa 7 thông số cảm biến (Hỗ trợ cả key ngắn và key đầy đủ từ phần cứng ESP32)
    const rawN = payload?.n ?? payload?.nitrogen;
    const rawP = payload?.p ?? payload?.phosphorus;
    const rawK = payload?.k ?? payload?.potassium;
    const rawPh = payload?.ph;
    const rawEc = payload?.ec;
    const rawTemp = payload?.temperature;
    const rawMoist = payload?.moisture ?? payload?.humidity;
    const { mode, measured_at } = payload || {};

    const numN = parseFloat(rawN);
    const numP = parseFloat(rawP);
    const numK = parseFloat(rawK);
    const numPh = parseFloat(rawPh);
    const numEc = parseInt(rawEc, 10);
    const numTemp = parseFloat(rawTemp);
    const numMoist = parseFloat(rawMoist);

    if (isNaN(numN) || numN < 0) throw new Error('Chỉ số Đạm (N) không hợp lệ (phải là số >= 0).');
    if (isNaN(numP) || numP < 0) throw new Error('Chỉ số Lân (P) không hợp lệ (phải là số >= 0).');
    if (isNaN(numK) || numK < 0) throw new Error('Chỉ số Kali (K) không hợp lệ (phải là số >= 0).');
    if (isNaN(numPh) || numPh < 0 || numPh > 14) throw new Error('Độ chua (pH) không hợp lệ (thang đo từ 0.0 đến 14.0).');
    if (isNaN(numEc) || numEc < 0) throw new Error('Độ dẫn điện (EC) không hợp lệ (phải là số >= 0).');
    if (isNaN(numTemp) || numTemp < -20 || numTemp > 80) throw new Error('Nhiệt độ đất không hợp lệ (-20°C đến 80°C).');
    if (isNaN(numMoist) || numMoist < 0 || numMoist > 100) throw new Error('Độ ẩm đất không hợp lệ (0% đến 100%).');

    // 4. Xác định chế độ đo (mode: 'auto' | 'manual')
    let resolvedMode = mode;
    if (!['auto', 'manual'].includes(resolvedMode)) {
      resolvedMode = device.type === 'fixed' ? 'auto' : 'manual';
    }

    // 5. Chuẩn hóa thời gian đo (measured_at) theo giờ hệ thống/địa phương
    let measuredAt = new Date();
    if (measured_at) {
      const parsed = new Date(measured_at);
      if (!isNaN(parsed.getTime())) {
        measuredAt = parsed;
      }
    }
    const mysqlDateTime = formatLocalDateTime(measuredAt);

    // 6. Lưu vào cơ sở dữ liệu
    const readingId = await this.readingRepo.create({
      deviceId: device.id,
      measuredAt: mysqlDateTime,
      mode: resolvedMode,
      n: numN,
      p: numP,
      k: numK,
      ph: numPh,
      ec: numEc,
      temperature: numTemp,
      moisture: numMoist
    });

    // 7. Cập nhật thời điểm kết nối gần nhất của trạm
    await this.readingRepo.updateDeviceLastOnline(device.id, mysqlDateTime);

    // 8. TỰ ĐỘNG QUÉT DẢI NGƯỠNG AN TOÀN VÀ SINH CẢNH BÁO (Hình 3.7.2 Step 8)
    // Nếu là trạm chỉ đo Độ ẩm đất (moisture_only), chỉ quét ngưỡng moisture (bỏ qua 6 thông số = 0)
    const resolvedSensorProfile =
      device.sensor_profile === 'moisture_only' || payload?.sensorProfile === 'moisture_only'
        ? 'moisture_only'
        : 'npk_7in1';

    const generatedAlerts = await this.alertService.evaluateReadingAndCreateAlerts({
      readingId,
      deviceId: device.id,
      values: {
        n: numN,
        p: numP,
        k: numK,
        ph: numPh,
        ec: numEc,
        temperature: numTemp,
        moisture: numMoist
      },
      ownerId: device.owner_id || 1,
      sensorProfile: resolvedSensorProfile
    });

    return {
      readingId,
      deviceId: device.id,
      deviceName: device.name,
      deviceType: device.type,
      sensorProfile: resolvedSensorProfile,
      mode: resolvedMode,
      measuredAt: mysqlDateTime,
      values: {
        n: numN,
        p: numP,
        k: numK,
        ph: numPh,
        ec: numEc,
        temperature: numTemp,
        moisture: numMoist
      },
      alertsCount: generatedAlerts.length,
      alerts: generatedAlerts
    };
  }

  /**
   * Lấy số đo mới nhất của trạm
   */
  async getLatestReading(deviceId, currentUser = null) {
    if (!deviceId) throw new Error('Vui lòng cung cấp mã ID trạm đo.');
    const device = await this.readingRepo.findDeviceById(Number(deviceId));
    if (!device) {
      const err = new Error('Không tìm thấy thông tin trạm đo.');
      err.statusCode = 404;
      throw err;
    }
    if (currentUser && currentUser.role !== 'admin' && device.owner_id !== currentUser.id) {
      const err = new Error('Bạn không có quyền xem dữ liệu của trạm quan trắc này.');
      err.statusCode = 403;
      throw err;
    }
    return await this.readingRepo.findLatestByDeviceId(Number(deviceId));
  }

  /**
   * Lấy lịch sử số đo gần đây của trạm
   */
  async getRecentReadings(deviceId, limit = 20, currentUser = null) {
    if (!deviceId) throw new Error('Vui lòng cung cấp mã ID trạm đo.');
    const device = await this.readingRepo.findDeviceById(Number(deviceId));
    if (!device) {
      const err = new Error('Không tìm thấy thông tin trạm đo.');
      err.statusCode = 404;
      throw err;
    }
    if (currentUser && currentUser.role !== 'admin' && device.owner_id !== currentUser.id) {
      const err = new Error('Bạn không có quyền xem dữ liệu của trạm quan trắc này.');
      err.statusCode = 403;
      throw err;
    }
    return await this.readingRepo.findRecentByDeviceId(Number(deviceId), Number(limit));
  }

  /**
   * Tính toán tóm tắt thống kê (Min, Max, Avg, Latest) cho chuỗi số đo
   */
  calculateSummary(readings) {
    if (!readings || readings.length === 0) return null;
    
    const fields = ['n', 'p', 'k', 'ph', 'ec', 'temperature', 'moisture'];
    const summary = {};

    for (const f of fields) {
      const vals = readings.map(r => Number(r[f])).filter(v => !isNaN(v));
      if (vals.length === 0) {
        summary[f] = { min: 0, max: 0, avg: 0, latest: 0 };
        continue;
      }
      const min = Math.min(...vals);
      const max = Math.max(...vals);
      const sum = vals.reduce((a, b) => a + b, 0);
      const avg = Number((sum / vals.length).toFixed(f === 'ph' || f === 'temperature' ? 2 : 1));
      const latest = Number(readings[readings.length - 1][f]);

      summary[f] = { min, max, avg, latest };
    }

    return summary;
  }

  /**
   * UC-10 Alt 3b: Thu nhỏ mẫu số đo khi khoảng thời gian quá dài (> 500 bản ghi)
   */
  downsampleReadings(readings, targetMax = 300) {
    if (readings.length <= targetMax) return readings;

    const factor = Math.ceil(readings.length / targetMax);
    const downsampled = [];

    for (let i = 0; i < readings.length; i += factor) {
      const bucket = readings.slice(i, i + factor);
      const midReading = bucket[Math.floor(bucket.length / 2)];
      
      const avgN = bucket.reduce((sum, r) => sum + Number(r.n), 0) / bucket.length;
      const avgP = bucket.reduce((sum, r) => sum + Number(r.p), 0) / bucket.length;
      const avgK = bucket.reduce((sum, r) => sum + Number(r.k), 0) / bucket.length;
      const avgPh = bucket.reduce((sum, r) => sum + Number(r.ph), 0) / bucket.length;
      const avgEc = Math.round(bucket.reduce((sum, r) => sum + Number(r.ec), 0) / bucket.length);
      const avgTemp = bucket.reduce((sum, r) => sum + Number(r.temperature), 0) / bucket.length;
      const avgMoist = bucket.reduce((sum, r) => sum + Number(r.moisture), 0) / bucket.length;

      downsampled.push({
        id: midReading.id,
        device_id: midReading.device_id,
        measured_at: midReading.measured_at,
        mode: midReading.mode,
        n: Number(avgN.toFixed(1)),
        p: Number(avgP.toFixed(1)),
        k: Number(avgK.toFixed(1)),
        ph: Number(avgPh.toFixed(2)),
        ec: avgEc,
        temperature: Number(avgTemp.toFixed(1)),
        moisture: Number(avgMoist.toFixed(1)),
        isDownsampledGroup: true
      });
    }

    return downsampled;
  }

  /**
   * UC-10: Xem biểu đồ lịch sử biến thiên theo mốc thời gian
   * Kết hợp chuỗi số đo thổ nhưỡng và các mốc sự kiện canh tác
   */
  async getTelemetryHistory({ deviceId, fromDate, toDate, currentUser }) {
    if (!deviceId) throw new Error('Vui lòng chọn trạm quan trắc.');

    const device = await this.readingRepo.findDeviceById(Number(deviceId));
    if (!device) throw new Error('Không tìm thấy thông tin trạm đo.');

    // Nông dân chỉ được xem dữ liệu trạm của mình
    if (currentUser && currentUser.role !== 'admin' && device.owner_id !== currentUser.id) {
      const err = new Error('Bạn không có quyền xem dữ liệu của trạm quan trắc này.');
      err.statusCode = 403;
      throw err;
    }

    // Chuẩn hóa khoảng thời gian: Mặc định 7 ngày gần nhất nếu không truyền
    if (fromDate && toDate && fromDate > toDate) {
      const err = new Error('Ngày bắt đầu không được lớn hơn ngày kết thúc.');
      err.statusCode = 400;
      throw err;
    }

    let from = fromDate ? toDbBoundaryFromVnDate(fromDate, false) : '';
    let to = toDate ? toDbBoundaryFromVnDate(toDate, true) : '';
    let rangeFromVn = fromDate || '';
    let rangeToVn = toDate || '';

    if (!from || !to) {
      const now = new Date();
      const past7d = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
      to = formatLocalDateTime(now);
      from = formatLocalDateTime(past7d);
      rangeFromVn = formatVietnamDate(past7d);
      rangeToVn = formatVietnamDate(now);
    }

    const sensorProfile = device.sensor_profile || 'npk_7in1';

    // Step 3: Đọc các bản ghi đo thổ nhưỡng trong khoảng ngày
    const rawReadings = await this.readingRepo.findHistory({
      deviceId: device.id,
      fromDate: from,
      toDate: to
    });

    // Step 4: Đồng thời truy vấn danh sách sự kiện bón phân / canh tác
    const rawEvents = await this.readingRepo.findFieldEvents({
      deviceId: device.id,
      fromDate: rangeFromVn,
      toDate: rangeToVn
    });

    // Alt 3a: Khoảng thời gian chọn không có bản ghi nào
    if (rawReadings.length === 0) {
      return {
        device: { id: device.id, name: device.name, type: device.type, sensorProfile },
        range: { fromDate: rangeFromVn, toDate: rangeToVn },
        totalReadings: 0,
        isDownsampled: false,
        readings: [],
        events: rawEvents.map(e => ({
          id: e.id,
          eventType: e.event_type,
          amount: Number(e.amount),
          unit: e.unit,
          eventDate: formatLocalDate(e.event_date),
          notes: e.notes
        })),
        summary: null
      };
    }

    // Tính toán số liệu thống kê tổng hợp trên 100% bản ghi
    const summary = this.calculateSummary(rawReadings);

    // Alt 3b: Khoảng thời gian quá dài (> 500 bản ghi) -> Lấy mẫu đại diện
    const isDownsampled = rawReadings.length > 500;
    const chartReadings = isDownsampled ? this.downsampleReadings(rawReadings, 300) : rawReadings;

    // Định dạng nhãn thời gian theo múi giờ Việt Nam (GMT+7) cho biểu đồ
    const formattedReadings = chartReadings.map(r => {
      const vn = getVietnamParts(r.measured_at);
      const dd = vn ? vn.day : '01';
      const mm = vn ? vn.month : '01';
      const hh = vn ? vn.hour : '00';
      const min = vn ? vn.minute : '00';

      return {
        id: r.id,
        measuredAt: r.measured_at,
        timeLabel: `${dd}/${mm} ${hh}:${min}`,
        dateOnly: `${dd}/${mm}`,
        isoDate: vn ? `${vn.year}-${vn.month}-${vn.day}` : formatLocalDate(r.measured_at),
        mode: r.mode,
        n: Number(r.n),
        p: Number(r.p),
        k: Number(r.k),
        ph: Number(r.ph),
        ec: Number(r.ec),
        temperature: Number(r.temperature),
        moisture: Number(r.moisture)
      };
    });

    const formattedEvents = rawEvents.map(e => ({
      id: e.id,
      eventType: e.event_type,
      amount: Number(e.amount),
      unit: e.unit,
      eventDate: formatLocalDate(e.event_date),
      notes: e.notes
    }));

    return {
      device: { id: device.id, name: device.name, type: device.type, sensorProfile },
      range: { fromDate: rangeFromVn, toDate: rangeToVn },
      totalReadings: rawReadings.length,
      isDownsampled,
      readings: formattedReadings,
      events: formattedEvents,
      summary
    };
  }

  /**
   * UC-11: Xuất báo cáo dữ liệu đo lường định dạng CSV (UTF-8 BOM)
   */
  async generateCsvExport({ deviceId, fromDate, toDate, currentUser }) {
    if (!deviceId) throw new Error('Vui lòng chọn trạm quan trắc.');

    const device = await this.readingRepo.findDeviceById(Number(deviceId));
    if (!device) throw new Error('Không tìm thấy thông tin trạm đo.');

    if (currentUser && currentUser.role !== 'admin' && device.owner_id !== currentUser.id) {
      const err = new Error('Bạn không có quyền trích xuất dữ liệu của trạm này.');
      err.statusCode = 403;
      throw err;
    }

    if (fromDate && toDate && fromDate > toDate) {
      const err = new Error('Ngày bắt đầu không được lớn hơn ngày kết thúc.');
      err.statusCode = 400;
      throw err;
    }

    const from = fromDate ? toDbBoundaryFromVnDate(fromDate, false) : '1970-01-01 00:00:00';
    const to = toDate ? toDbBoundaryFromVnDate(toDate, true) : '2099-12-31 23:59:59';

    // Alt 3b: Bảo toàn 100% dữ liệu gốc khi xuất báo cáo
    const rawReadings = await this.readingRepo.findExportData({
      deviceId: device.id,
      fromDate: from,
      toDate: to
    });

    // Alt 3a: Nếu không có bản ghi nào
    if (rawReadings.length === 0) {
      const err = new Error('Khoảng thời gian đã chọn không có số đo nào để xuất báo cáo.');
      err.statusCode = 404;
      throw err;
    }

    // Tên file ngắn gọn theo tên trạm + ngày xuất (VD: DA_TD_1_20261206.csv)
    const safeDeviceSlug = String(device.name || device.device_code || `Tram_${device.id}`)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .replace(/Đ/g, 'D')
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 20) || `Tram_${device.id}`;
    const exportDateTag = (toDate || formatVietnamDate(new Date())).replace(/-/g, '');
    const filename = `${safeDeviceSlug}_${exportDateTag}.csv`;
    const isMoistureOnly = device.sensor_profile === 'moisture_only';

    // Tiêu đề cột tiếng Việt UTF-8 BOM
    const headers = isMoistureOnly
      ? [
          'STT',
          'Thời Gian Đo',
          'Mã Trạm',
          'Tên Trạm',
          'Loại Trạm',
          'Chế Độ',
          'Độ Ẩm (%)'
        ]
      : [
          'STT',
          'Thời Gian Đo',
          'Mã Trạm',
          'Tên Trạm',
          'Loại Trạm',
          'Chế Độ',
          'Đạm N (mg/kg)',
          'Lân P (mg/kg)',
          'Kali K (mg/kg)',
          'pH',
          'EC (uS/cm)',
          'Nhiệt Độ (oC)',
          'Độ Ẩm (%)'
        ];

    const escapeCsv = (val) => {
      if (val === null || val === undefined) return '';
      const str = String(val);
      if (str.includes(',') || str.includes('"') || str.includes('\n')) {
        return `"${str.replace(/"/g, '""')}"`;
      }
      return str;
    };

    const rows = [headers.join(',')];

    rawReadings.forEach((r, idx) => {
      const vn = getVietnamParts(r.measured_at);
      // Dùng công thức chuỗi ="dd/mm/yyyy HH:MM" để Excel hiển thị dạng text sạch, không bị biến thành ########
      const measuredTimeCell = vn
        ? `="${vn.day}/${vn.month}/${vn.year} ${vn.hour}:${vn.minute}"`
        : escapeCsv(formatVietnamDateTime(r.measured_at));
      const deviceCodeCell = r.device_code || device.device_code || `#${r.device_id}`;
      const deviceTypeName = r.device_type === 'fixed' ? 'Cố Định' : 'Cầm Tay';
      const modeName = r.mode === 'auto' ? 'Tự Động' : 'Thủ Công';

      const baseCols = [
        idx + 1,
        measuredTimeCell,
        escapeCsv(deviceCodeCell),
        escapeCsv(r.device_name),
        escapeCsv(deviceTypeName),
        escapeCsv(modeName)
      ];
      const metricCols = isMoistureOnly
        ? [r.moisture]
        : [r.n, r.p, r.k, r.ph, r.ec, r.temperature, r.moisture];

      rows.push([...baseCols, ...metricCols].join(','));
    });

    // Thêm UTF-8 BOM (\uFEFF) để Excel hiển thị tiếng Việt chuẩn 100% không bị vỡ font
    const csvContent = '\uFEFF' + rows.join('\r\n');

    return {
      filename,
      csvContent,
      totalRows: rawReadings.length
    };
  }
}
