const https = require('https');

const rawPort = Number(process.env.PORT);
const PORT = Number.isFinite(rawPort) && rawPort > 0 ? rawPort : 5000;

function platformTespitEt() {
    if (process.env.SERVER_PLATFORM) return process.env.SERVER_PLATFORM;
    if (process.env.RENDER) return 'Render';
    if (process.env.RAILWAY_ENVIRONMENT) return 'Railway';
    if (process.env.FLY_APP_NAME) return 'Fly.io';
    if (process.env.KOYEB_SERVICE_NAME) return 'Koyeb';
    if (process.env.NODE_ENV === 'production') return 'VPS / Custom Server';
    return 'Local';
}

function ilkProtoAl(headerVal, fallback = 'http') {
    if (!headerVal || typeof headerVal !== 'string') return fallback;
    const ilk = headerVal.split(',')[0].trim().toLowerCase();
    return ilk === 'https' || ilk === 'http' ? ilk : fallback;
}

function apiUrlBul(req) {
    if (process.env.PUBLIC_API_URL) {
        return process.env.PUBLIC_API_URL.replace(/\/+$/, '');
    }
    if (process.env.RENDER_EXTERNAL_URL) {
        return process.env.RENDER_EXTERNAL_URL.replace(/\/+$/, '');
    }
    if (process.env.RAILWAY_PUBLIC_DOMAIN) {
        return `https://${process.env.RAILWAY_PUBLIC_DOMAIN.replace(/\/+$/, '')}`;
    }
    if (process.env.FLY_APP_NAME) {
        return `https://${process.env.FLY_APP_NAME}.fly.dev`;
    }
    if (req && typeof req.get === 'function' && req.get('host')) {
        const proto = ilkProtoAl(req.get('x-forwarded-proto'), req.protocol || 'http');
        return `${proto}://${req.get('host')}`;
    }
    if (process.env.NODE_ENV === 'production') {
        return 'https://focusnews-api.onrender.com';
    }
    return `http://localhost:${PORT}`;
}

const PLATFORM = platformTespitEt();
const API_URL = apiUrlBul();

const httpsAgent = new https.Agent({
    rejectUnauthorized: process.env.ALLOW_INSECURE_TLS === 'true' ? false : true,
    keepAlive: true,
    timeout: 15000
});

module.exports = {
    PORT,
    API_URL,
    PLATFORM,
    apiUrlBul,
    httpsAgent
};