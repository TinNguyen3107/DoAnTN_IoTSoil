import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import { ensureDeviceProvisioningSchema } from './config/db.js';
import authRoutes from './routes/authRoutes.js';
import deviceRoutes from './routes/deviceRoutes.js';
import readingRoutes from './routes/readingRoutes.js';
import thresholdRoutes from './routes/thresholdRoutes.js';
import alertRoutes from './routes/alertRoutes.js';
import fieldEventRoutes from './routes/fieldEventRoutes.js';
import recommendationRoutes from './routes/recommendationRoutes.js';
import userRoutes from './routes/userRoutes.js';
import systemConfigRoutes from './routes/systemConfigRoutes.js';

dotenv.config();

const app = express();

// Middlewares
app.use(cors());
app.use(express.json());

// Đảm bảo schema DB (gồm auto_schedule) được tự động khởi tạo 1 lần trên Vercel Serverless
let schemaReadyPromise = null;
app.use(async (req, res, next) => {
  try {
    if (!schemaReadyPromise) {
      schemaReadyPromise = ensureDeviceProvisioningSchema().catch((err) => {
        schemaReadyPromise = null;
        throw err;
      });
    }
    await schemaReadyPromise;
    next();
  } catch (err) {
    next(err);
  }
});

// Routes
app.use('/api/auth', authRoutes);
app.use('/api/devices', deviceRoutes);
app.use('/api/readings', readingRoutes);
app.use('/api/thresholds', thresholdRoutes);
app.use('/api/alerts', alertRoutes);
app.use('/api/field-events', fieldEventRoutes);
app.use('/api/recommendations', recommendationRoutes);
app.use('/api/users', userRoutes);
app.use('/api/system-configs', systemConfigRoutes);

// Health check endpoint
app.get('/api/health', (req, res) => {
  res.json({
    status: 'online',
    service: 'AgroPrecision Soil Telemetry API',
    timestamp: new Date().toISOString()
  });
});

// Xử lý Route không tồn tại
app.use((req, res) => {
  res.status(404).json({ success: false, message: 'Đường dẫn API không tồn tại.' });
});

export default app;