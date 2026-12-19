const util = require('util');
if (typeof util.isDate !== 'function') {
    util.isDate = (obj) => Object.prototype.toString.call(obj) === '[object Date]';
}

const express = require('express');
const cors = require('cors');
require('dotenv').config();

const { PORT, API_URL, PLATFORM, apiUrlBul, httpsAgent } = require('./config');
const { varsayilanKaynaklar } = require('./db');
const { renderSistemiBaslat } = require('./services/scheduler');
const { baslatHavaDurumuZamanlayicisi } = require('./weatherCron');

const apiRoutes = require('./routes/api');
const adminRoutes = require('./routes/admin');

const app = express();

const izinliKaynaklar = new Set([
    'https://momonews.web.app',
    'https://momonews.firebaseapp.com',
    'https://momonews-yoneticipanel.web.app',
    'https://momonews-yoneticipanel.firebaseapp.com',
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    ...(process.env.CORS_ORIGINS
        ? process.env.CORS_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean)
        : [])
]);

const corsOptions = {
    origin: (origin, callback) => {
        if (!origin) return callback(null, true);
        if (
            process.env.CORS_ALLOW_ALL === 'true' ||
            izinliKaynaklar.has(origin) ||
            /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)
        ) {
            return callback(null, true);
        }
        return callback(new Error(`CORS engellendi: ${origin}`));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization']
};

app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(cors(corsOptions));
app.options('/{*splat}', cors()); // veya cors(corsOptions)
app.use(express.json({ limit: '15mb' }));
app.use(express.urlencoded({ extended: true, limit: '15mb' }));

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

app.use('/api', apiRoutes);
app.use('/api/gizli-yonetim', adminRoutes);

app.use((err, req, res, next) => {
    if (err && String(err.message || '').startsWith('CORS engellendi')) {
        return res.status(403).json({ success: false, error: 'CORS politikası tarafından engellendi.' });
    }
    return next(err);
});

let server = null;
let kapaniyor = false;

function guvenliKapat(exitCode = 0) {
    if (kapaniyor) return;
    kapaniyor = true;

    const zorlaTimer = setTimeout(() => process.exit(exitCode), 8000);
    zorlaTimer.unref();

    if (!server) return process.exit(exitCode);
    server.close(() => {
        clearTimeout(zorlaTimer);
        process.exit(exitCode);
    });
}

server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`🚀 MomoNews Backend [${PLATFORM}] çalışıyor -> ${API_URL} (Port: ${PORT})`);
    baslatHavaDurumuZamanlayicisi(httpsAgent);
    renderSistemiBaslat(varsayilanKaynaklar);
});

process.on('SIGTERM', () => {
    console.log('🛑 SIGTERM alındı, sunucu kapatılıyor...');
    guvenliKapat(0);
});

process.on('SIGINT', () => {
    console.log('🛑 SIGINT alındı, sunucu kapatılıyor...');
    guvenliKapat(0);
});

process.on('unhandledRejection', (reason) => {
    console.error('⚠️ Yakalanmayan Promise Hatası:', reason);
});

process.on('uncaughtException', (err) => {
    console.error('🔥 Kritik Yakalanmayan Hata:', err);
    guvenliKapat(1);
});