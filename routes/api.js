const express = require('express');
const router = express.Router();
const axios = require('axios');
const { sistemLogKaydet } = require('../services/logger');
const { aktifWebhooksGetir, discordWebhookGonder } = require('../utils/webhookHelper');

router.get('/haberler', (req, res) => {
    const db = global.haberVeritabani;
    if (!db || typeof db.find !== 'function') {
        return res.status(503).json({ success: false, error: 'Haber veritabanı hazır değil.' });
    }

    const limit = Math.min(Math.max(Number(req.query.limit) || 60, 1), 150);
    db.find({}).sort({ pubDate: -1 }).limit(limit).exec((err, docs) => {
        if (err) return res.status(500).json({ success: false, error: err.message });
        res.json({
            success: true,
            count: Array.isArray(docs) ? docs.length : 0,
            bakimModu: Boolean(global.sistemBakimModunda),
            data: Array.isArray(docs) ? docs : []
        });
    });
});

router.post('/geribildirim', async (req, res) => {
    const mesaj = typeof req.body?.mesaj === 'string' ? req.body.mesaj.trim() : '';
    if (!mesaj) return res.status(400).json({ success: false, error: 'Mesaj boş olamaz.' });

    const webhookUrls = await aktifWebhooksGetir();
    const embedPayload = {
        content: '📩 **MomoNews | Yeni Kullanıcı Geri Bildirimi**',
        embeds: [
            {
                title: 'Görüş / Öneri / Hata',
                description: mesaj.slice(0, 1800),
                color: 3447003,
                timestamp: new Date().toISOString()
            }
        ]
    };

    let basarili = 0;
    for (const url of webhookUrls) {
        try {
            await discordWebhookGonder(url, embedPayload, { timeout: 10000 });
            basarili++;
        } catch (e) {
            console.error('Geri bildirim webhook hatası:', e.message);
        }
    }

    sistemLogKaydet('GERIBILDIRIM', `Geri bildirim ${basarili}/${webhookUrls.length} Discord kanalına iletildi.`);
    res.json({ success: true, delivered: basarili });
});

router.get('/test-webhook', async (req, res) => {
    const testZamani = new Date().toISOString();
    sistemLogKaydet('WEBHOOK_TEST', 'Test webhook tetiklendi.', { zaman: testZamani });

    const webhookUrls = await aktifWebhooksGetir();
    if (webhookUrls.length === 0) {
        return res.status(400).json({
            success: false,
            error: 'Aktif Discord webhook bulunamadı (DB ve ENV boş).'
        });
    }

    const embedPayload = {
        content: '🧪 **MomoNews | Discord Webhook Bağlantı Testi**',
        embeds: [
            {
                title: 'Sistem Durumu: Çevrimiçi',
                description: `Test başarılı.\nZaman: \`${testZamani}\``,
                color: 5763719,
                timestamp: testZamani
            }
        ]
    };

    let basariliSayisi = 0;
    for (const url of webhookUrls) {
        try {
            await discordWebhookGonder(url, embedPayload, { timeout: 10000 });
            basariliSayisi++;
        } catch (e) {
            console.error('Test webhook hatası:', e.message);
        }
    }

    res.json({
        success: basariliSayisi > 0,
        message: `${basariliSayisi}/${webhookUrls.length} webhook kanalına test gönderildi!`,
        timestamp: testZamani
    });
});

router.post('/sistem-hatasi', async (req, res) => {
    const { hataMesaji, konum, zaman } = req.body || {};
    const guvenliHata = String(hataMesaji || 'Bilinmeyen hata').slice(0, 800);
    const guvenliKonum = String(konum || 'Bilinmiyor').slice(0, 200);
    const zamanEtiketi = zaman || new Date().toISOString();

    sistemLogKaydet('FRONTEND_HATA', `Frontend hatası: ${guvenliHata}`, { konum: guvenliKonum });

    const webhookUrls = await aktifWebhooksGetir();
    for (const url of webhookUrls) {
        try {
            await discordWebhookGonder(url, {
                content: '🚨 **MomoNews | Frontend Hata Raporu**',
                embeds: [
                    {
                        title: 'İstemci Hatası',
                        description: `**Konum:** ${guvenliKonum}\n**Hata:** \`${guvenliHata.replace(/`/g, '')}\``,
                        color: 15158332,
                        timestamp: new Date().toISOString()
                    }
                ]
            }, { timeout: 8000, maxRetry: 0 });
        } catch (err) {
            console.error('Sistem hatası Discord bildirimi başarısız:', err.message);
        }
    }

    const token = process.env.TELEGRAM_BOT_TOKEN;
    const channelId = process.env.TELEGRAM_CHANNEL_ID;
    if (token && channelId) {
        try {
            const mesaj = `🚨 MomoNews | Frontend Hata Raporu\n\n📍 Konum: ${guvenliKonum}\n❌ Hata: ${guvenliHata}\n🕒 Zaman: ${zamanEtiketi}`;
            await axios.post(
                `https://api.telegram.org/bot${token}/sendMessage`,
                { chat_id: channelId, text: mesaj },
                { timeout: 8000 }
            );
        } catch (err) {
            console.error('Sistem hatası Telegram bildirimi başarısız:', err.message);
        }
    }

    res.json({ success: true });
});

module.exports = router;