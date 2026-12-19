const axios = require('axios');

function envWebhooksGetir() {
    const raw = process.env.DISCORD_WEBHOOK_URLS || process.env.DISCORD_WEBHOOK_URL || '';
    return raw
        .split(',')
        .map((u) => u.trim())
        .filter((u) => gecerliDiscordWebhookMu(u));
}

function gecerliDiscordWebhookMu(url) {
    if (typeof url !== 'string' || !url.trim()) return false;
    try {
        const parsed = new URL(url.trim());
        const hostOk = parsed.hostname === 'discord.com' ||
            parsed.hostname === 'discordapp.com' ||
            parsed.hostname.endsWith('.discord.com');
        return parsed.protocol === 'https:' && hostOk && parsed.pathname.startsWith('/api/webhooks/');
    } catch {
        return false;
    }
}

function dbFindAsync(db, query = {}) {
    return new Promise((resolve) => {
        if (!db || typeof db.find !== 'function') return resolve([]);
        db.find(query, (err, docs) => {
            if (err || !Array.isArray(docs)) return resolve([]);
            resolve(docs);
        });
    });
}

async function aktifWebhooksGetir() {
    const db = global.discordWebhookVeritabani;
    const aktifDocs = await dbFindAsync(db, { aktif: true });
    const aktifUrls = aktifDocs.map((d) => d?.url).filter(gecerliDiscordWebhookMu);
    if (aktifUrls.length > 0) return [...new Set(aktifUrls)];

    const tumDocs = await dbFindAsync(db, {});
    const tumUrls = tumDocs
        .filter((d) => d && d.aktif !== false)
        .map((d) => d?.url)
        .filter(gecerliDiscordWebhookMu);
    if (tumUrls.length > 0) return [...new Set(tumUrls)];

    return [...new Set(envWebhooksGetir())];
}

async function discordWebhookGonder(url, payload, options = {}) {
    if (!gecerliDiscordWebhookMu(url)) {
        throw new Error('Geçersiz Discord webhook URL.');
    }

    const timeout = Number(options.timeout) || 12000;
    const maxRetry = Number.isFinite(options.maxRetry) ? options.maxRetry : 1;

    for (let deneme = 0; deneme <= maxRetry; deneme++) {
        try {
            return await axios.post(url, payload, {
                httpsAgent: options.httpsAgent,
                timeout,
                headers: {
                    'Content-Type': 'application/json',
                    'User-Agent': 'MomoNewsBot/1.0',
                    ...(options.headers || {})
                }
            });
        } catch (err) {
            const status = err?.response?.status;
            const retryAfterMs = Number(err?.response?.headers?.['retry-after']) * 1000;
            if (status === 429 && deneme < maxRetry) {
                const bekleme = Number.isFinite(retryAfterMs) && retryAfterMs > 0
                    ? Math.min(retryAfterMs, 10000)
                    : 2500;
                await new Promise((r) => setTimeout(r, bekleme));
                continue;
            }
            throw err;
        }
    }
}

module.exports = {
    envWebhooksGetir,
    gecerliDiscordWebhookMu,
    aktifWebhooksGetir,
    discordWebhookGonder
};