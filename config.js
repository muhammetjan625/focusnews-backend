const https = require('https');

const PORT = process.env.PORT || 5000;

// Render / Railway ortam algılama ve varsayılan API adresi
const API_URL =
  process.env.PUBLIC_API_URL ||
  process.env.RENDER_EXTERNAL_URL ||
  (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : null) ||
  'https://focusnews-api.onrender.com';

const PLATFORM = process.env.RENDER
  ? 'Render'
  : process.env.RAILWAY_ENVIRONMENT
  ? 'Railway'
  : 'Local';

const httpsAgent = new https.Agent({
  rejectUnauthorized: false,
  keepAlive: true,
  timeout: 15000
});

module.exports = {
  PORT,
  API_URL,
  PLATFORM,
  httpsAgent
};