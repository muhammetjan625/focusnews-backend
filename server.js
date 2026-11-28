// Node.js uyumluluk yaması
const util = require('util');
if (typeof util.isDate !== 'function') {
    util.isDate = (obj) => Object.prototype.toString.call(obj) === '[object Date]';
}

const express = require('express');
const cors = require('cors');
require('dotenv').config();

const { PORT, API_URL, PLATFORM, apiUrlBul, httpsAgent } = require('./config');
const { varsayilanKaynaklar } = require('./db');
const { taramaZamanlayicisiniGuncelle, renderSistemiBaslat } = require('./services/scheduler');
const { baslatHavaDurumuZamanlayicisi } = require('./weatherCron');

const apiRoutes = require('./routes/api');
const adminRoutes = require('./routes/admin');

const app = express();

const izinliKaynaklar = [
    'https://momonews.web.app',
    'https://momonews.firebaseapp.com',
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    ...(process.env.CORS_ORIGINS
        ? process.env.CORS_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean)
        : [])
];

const corsOptions = {
    origin: (origin, callback) => {
        if (!origin) {
            return callback(null, true);
        }
        if (
            izinliKaynaklar.includes(origin) ||
            process.env.CORS_ALLOW_ALL === 'true' ||
            origin.startsWith('http://localhost:') ||
            origin.startsWith('http://127.0.0.1:')
        ) {
            return callback(null, true);
        }
        return callback(null, true);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization']
};

// ==========================================
// 🛡️ MİDDLEWARE
// ==========================================
app.set('trust proxy', 1);
app.use(cors(corsOptions));
app.options('*', cors(corsOptions));
app.use(express.json({ limit: '15mb' }));
app.use(express.urlencoded({ extended: true, limit: '15mb' }));

// Evrensel Sağlık Kontrolü
app.get('/health', (req, res) => {
    res.status(200).json({
        status: 'ok',
        platform: PLATFORM,
        environment: process.env.NODE_ENV || 'development',
        apiUrl: apiUrlBul(req),
        uptime: Math.floor(process.uptime()),
        timestamp: new Date().toISOString()
    });
});

// ==========================================
// 🌐 ROTALAR (ROUTES)
// ==========================================
app.use('/api', apiRoutes);
app.use('/api/gizli-yonetim', adminRoutes);

// ==========================================
// 🚀 SUNUCUYU BAŞLAT VE ZAMANLAYICILARI KUR
// ==========================================
const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`🚀 MomoNews Backend [${PLATFORM}] çalışıyor -> ${API_URL} (Port: ${PORT})`);
    baslatHavaDurumuZamanlayicisi(httpsAgent);
    taramaZamanlayicisiniGuncelle(global.rssDakikaAraligi);
    setTimeout(() => renderSistemiBaslat(varsayilanKaynaklar), 1500);
});

process.on('SIGTERM', () => {
    console.log('🛑 SIGTERM alındı, sunucu kapatılıyor...');
    server.close(() => process.exit(0));
});

process.on('SIGINT', () => {
    console.log('🛑 SIGINT alındı, sunucu kapatılıyor...');
    server.close(() => process.exit(0));
});

process.on('unhandledRejection', (reason) => {
    console.error('⚠️ Yakalanmayan Promise Hatası:', reason);
});

process.on('uncaughtException', (err) => {
    console.error('🔥 Kritik Yakalanmayan Hata:', err);
});