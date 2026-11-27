// Node.js uyumluluk yaması
const util = require('util');
if (typeof util.isDate !== 'function') {
    util.isDate = (obj) => Object.prototype.toString.call(obj) === '[object Date]';
}

const express = require('express');
const cors = require('cors');
const https = require('https');
require('dotenv').config();

// Modüler bileşenleri içeri aktar
const { varsayilanKaynaklar } = require('./db');
const { taramaZamanlayicisiniGuncelle, renderSistemiBaslat } = require('./services/scheduler');
const { baslatHavaDurumuZamanlayicisi } = require('./weatherCron');

const apiRoutes = require('./routes/api');
const adminRoutes = require('./routes/admin');

const app = express();
const PORT = process.env.PORT || 5000;

const PLATFORM = process.env.RENDER
    ? 'Render'
    : process.env.RAILWAY_ENVIRONMENT
    ? 'Railway'
    : 'Local';

const API_URL =
    process.env.PUBLIC_API_URL ||
    process.env.RENDER_EXTERNAL_URL ||
    (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : null) ||
    'https://focusnews-api.onrender.com';

// Custom HTTPS Agent
const httpsAgent = new https.Agent({
    rejectUnauthorized: false,
    keepAlive: true,
    timeout: 15000
});

// ==========================================
// 🛡️ MİDDLEWARE
// ==========================================
app.set('trust proxy', 1);
app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: '256kb' }));

// Render & Railway Sağlık Kontrolü
app.get('/health', (req, res) => {
    res.status(200).json({
        status: 'ok',
        platform: PLATFORM,
        apiUrl: API_URL,
        uptime: process.uptime(),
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
app.listen(PORT, '0.0.0.0', () => {
    console.log(`🚀 MomoNews Backend [${PLATFORM}] çalışıyor -> ${API_URL} (Port: ${PORT})`);
    baslatHavaDurumuZamanlayicisi(httpsAgent);
    taramaZamanlayicisiniGuncelle(global.rssDakikaAraligi);
    setTimeout(() => renderSistemiBaslat(varsayilanKaynaklar), 1500);
});