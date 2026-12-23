import React, { useState, useEffect, useCallback } from 'react';
import axios from 'axios';
import { Save, RefreshCw } from 'lucide-react';
import { PageHeader, Button, Notice, Field } from './UI.jsx';

export default function SystemSettings() {
  const [configs, setConfigs] = useState({
    UREA_N_PERCENT: '46',
    SUPER_PHOSPHATE_P_PERCENT: '16',
    POTASSIUM_CHLORIDE_K_PERCENT: '60',
    SOIL_DEPTH_M: '0.2',
    SOIL_BULK_DENSITY: '1.3',
    AREA_M2_PER_HA: '10000'
  });

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [statusMessage, setStatusMessage] = useState({ type: '', text: '' });
  const [queueStatus, setQueueStatus] = useState(null);
  const [queueRefreshing, setQueueRefreshing] = useState(false);

  const fetchQueueStatus = useCallback(async (manual = false) => {
    try {
      if (manual) setQueueRefreshing(true);
      const res = await axios.get('/api/readings/queue-status');
      if (res.data?.success) {
        setQueueStatus(res.data.data);
      }
    } catch (err) {
      console.error('Lỗi tải trạng thái hàng đợi IoT:', err);
    } finally {
      if (manual) setQueueRefreshing(false);
    }
  }, []);

  // Nạp tham số cấu hình từ máy chủ
  const fetchConfigs = async () => {
    try {
      setLoading(true);
      const res = await axios.get('/api/system-configs');
      if (res.data?.success && res.data.data?.map) {
        const m = res.data.data.map;
        setConfigs({
          UREA_N_PERCENT: String(m.UREA_N_PERCENT ?? 46),
          SUPER_PHOSPHATE_P_PERCENT: String(m.SUPER_PHOSPHATE_P_PERCENT ?? 16),
          POTASSIUM_CHLORIDE_K_PERCENT: String(m.POTASSIUM_CHLORIDE_K_PERCENT ?? 60),
          SOIL_DEPTH_M: String(m.SOIL_DEPTH_M ?? 0.2),
          SOIL_BULK_DENSITY: String(m.SOIL_BULK_DENSITY ?? 1.3),
          AREA_M2_PER_HA: String(m.AREA_M2_PER_HA ?? 10000)
        });
      }
    } catch (err) {
      console.error('Lỗi tải cấu hình hệ thống:', err);
      setStatusMessage({ type: 'error', text: 'Không thể tải cấu hình tham số từ máy chủ.' });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchConfigs();
    fetchQueueStatus();
    const timer = setInterval(() => fetchQueueStatus(false), 3000);
    return () => clearInterval(timer);
  }, [fetchQueueStatus]);

  const handleChange = (key, value) => {
    setConfigs(prev => ({ ...prev, [key]: value }));
    if (statusMessage.text) setStatusMessage({ type: '', text: '' });
  };

  const handleSave = async (e) => {
    e.preventDefault();
    try {
      setSaving(true);
      setStatusMessage({ type: '', text: '' });

      const res = await axios.put('/api/system-configs', configs);
      if (res.data?.success) {
        setStatusMessage({ 
          type: 'success', 
          text: res.data.message || 'Đã lưu tham số nông học vào cơ sở dữ liệu thành công!' 
        });
      }
    } catch (err) {
      setStatusMessage({ 
        type: 'error', 
        text: err.response?.data?.message || 'Lỗi kiểm tra tham số đầu vào.' 
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSave} className="page">
      <PageHeader
        eyebrow="Cấu hình / Tham số hệ thống"
        title="Hằng số nông học của hệ thống."
        description="Các giá trị dùng để quy đổi liều lượng phân bón thương mại và khối lượng tầng đất khảo sát."
        actions={
          <Button type="submit" busy={saving} disabled={loading}>
            {!saving && <Save size={16} aria-hidden="true" />}
            {saving ? 'Đang lưu…' : 'Lưu tham số hệ thống'}
          </Button>
        }
      />

      {/* Thông báo trạng thái lưu */}
      {statusMessage.text && (
        <Notice tone={statusMessage.type === 'success' ? 'success' : 'error'}>{statusMessage.text}</Notice>
      )}

      <section className="panel" aria-labelledby="fertilizer-constants-title">
        <div className="section-head">
          <div>
            <h2 id="fertilizer-constants-title">Hệ số nồng độ phân bón thương mại</h2>
            <p>Hàm lượng dinh dưỡng quy đổi chuẩn, phục vụ công thức khuyến nghị phân bón.</p>
          </div>
        </div>

        <div className="form-grid">
          <Field label="Tỷ lệ đạm nguyên chất trong phân Urê (%)" htmlFor="urea-n-percent">
            <input
              id="urea-n-percent"
              className="mono-tabular"
              type="number"
              step="0.1"
              min="1"
              max="100"
              value={configs.UREA_N_PERCENT}
              onChange={(e) => handleChange('UREA_N_PERCENT', e.target.value)}
              required
            />
          </Field>

          <Field label="Tỷ lệ P₂O₅ trong Super Lân (%)" htmlFor="super-phosphate-p-percent">
            <input
              id="super-phosphate-p-percent"
              className="mono-tabular"
              type="number"
              step="0.1"
              min="1"
              max="100"
              value={configs.SUPER_PHOSPHATE_P_PERCENT}
              onChange={(e) => handleChange('SUPER_PHOSPHATE_P_PERCENT', e.target.value)}
              required
            />
          </Field>

          <Field label="Tỷ lệ K₂O trong phân Kali Clorua (%)" htmlFor="potassium-chloride-k-percent">
            <input
              id="potassium-chloride-k-percent"
              className="mono-tabular"
              type="number"
              step="0.1"
              min="1"
              max="100"
              value={configs.POTASSIUM_CHLORIDE_K_PERCENT}
              onChange={(e) => handleChange('POTASSIUM_CHLORIDE_K_PERCENT', e.target.value)}
              required
            />
          </Field>
        </div>
      </section>

      <section className="panel" aria-labelledby="soil-constants-title">
        <div className="section-head">
          <div>
            <h2 id="soil-constants-title">Tham số tầng đất</h2>
            <p>Dùng để quy đổi nồng độ đo được sang khối lượng dinh dưỡng trong lớp đất mặt.</p>
          </div>
        </div>

        <div className="form-grid">
          <Field label="Độ sâu tầng đất (m)" htmlFor="soil-depth-m" hint="Phạm vi cho phép: 0.05 – 1.00 m.">
            <input
              id="soil-depth-m"
              className="mono-tabular"
              type="number"
              step="0.05"
              min="0.05"
              max="1.0"
              value={configs.SOIL_DEPTH_M}
              onChange={(e) => handleChange('SOIL_DEPTH_M', e.target.value)}
              required
            />
          </Field>

          <Field label="Dung trọng đất (tấn/m³)" htmlFor="soil-bulk-density" hint="Phạm vi cho phép: 0.50 – 2.50 tấn/m³.">
            <input
              id="soil-bulk-density"
              className="mono-tabular"
              type="number"
              step="0.05"
              min="0.5"
              max="2.5"
              value={configs.SOIL_BULK_DENSITY}
              onChange={(e) => handleChange('SOIL_BULK_DENSITY', e.target.value)}
              required
            />
          </Field>
        </div>
      </section>

      <section className="panel" aria-labelledby="iot-queue-title">
        <div className="section-head">
          <div>
            <h2 id="iot-queue-title">Hàng đợi thông điệp IoT (Message Queue)</h2>
            <p>Giám sát thời gian thực luồng tiếp nhận bất đồng bộ FIFO từ các trạm ESP32-S3 (tự cập nhật mỗi 3 giây).</p>
          </div>
          <Button
            type="button"
            variant="secondary"
            busy={queueRefreshing}
            onClick={() => fetchQueueStatus(true)}
          >
            {!queueRefreshing && <RefreshCw size={15} aria-hidden="true" />}
            Làm mới
          </Button>
        </div>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 mb-4">
          <div className="rounded-lg border border-black/10 bg-white/70 p-3">
            <div className="text-xs muted">Đang chờ (Pending)</div>
            <div className="text-xl font-semibold mono-tabular mt-1">{queueStatus?.pendingCount ?? 0}</div>
          </div>
          <div className="rounded-lg border border-black/10 bg-white/70 p-3">
            <div className="text-xs muted">Đã lưu MySQL</div>
            <div className="text-xl font-semibold mono-tabular mt-1">{queueStatus?.stats?.totalProcessed ?? 0}</div>
          </div>
          <div className="rounded-lg border border-black/10 bg-white/70 p-3">
            <div className="text-xs muted">Số lần thử lại (Retry)</div>
            <div className="text-xl font-semibold mono-tabular mt-1">{queueStatus?.stats?.totalRetried ?? 0}</div>
          </div>
          <div className="rounded-lg border border-black/10 bg-white/70 p-3">
            <div className="text-xs muted">Dead-Letter (DLQ)</div>
            <div className="text-xl font-semibold mono-tabular mt-1">{queueStatus?.deadLetterCount ?? 0}</div>
          </div>
        </div>

        <div className="rounded-lg border border-black/10 bg-slate-950 text-slate-100 p-3 text-xs mono-tabular">
          <div className="text-slate-400 mb-2">Nhật ký sự kiện Hàng đợi gần nhất:</div>
          {queueStatus?.recentEvents?.length ? (
            <ul className="space-y-1 max-h-40 overflow-y-auto">
              {queueStatus.recentEvents.map((ev, idx) => (
                <li key={idx} className="break-all">{ev}</li>
              ))}
            </ul>
          ) : (
            <div className="text-slate-400">Chưa có thông điệp nào đi qua hàng đợi trong phiên chạy hiện tại.</div>
          )}
        </div>
      </section>

      <section className="panel" aria-labelledby="infrastructure-title">
        <div className="section-head">
          <div>
            <h2 id="infrastructure-title">Hạ tầng &amp; bảo mật</h2>
            <p>Thông tin triển khai hiện tại của máy chủ, chỉ mang tính tham khảo.</p>
          </div>
        </div>

        <dl className="info-list text-sm">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <dt className="muted">Cơ sở dữ liệu MySQL</dt>
            <dd className="mono-tabular">MySQL 8.0 / soil_iot_db</dd>
          </div>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <dt className="muted">Cơ chế bảo mật IoT &amp; Auth</dt>
            <dd className="mono-tabular">SHA-256 API Key • BCrypt + JWT 8h • FIFO Queue</dd>
          </div>
        </dl>
      </section>
    </form>
  );
}
