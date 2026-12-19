const Parser = require('rss-parser');
const axios = require('axios');
const { httpsAgent } = require('../config');
const { aktifWebhooksGetir, discordWebhookGonder } = require('./webhookHelper');
const { sistemLogKaydet } = require('../services/logger');

const parser = new Parser({
    timeout: 15000,
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/122.0.0.0 Safari/537.36' }
});

let ilkAcilisTamamlandi = false;

function metniTemizle(metin) {
    if (!metin) return '';
    return String(metin)
        .replace(/&apos;/g, "'")
        .replace(/&#39;/g, "'")
        .replace(/&quot;/g, '"')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>');
}

function haberVarMi(link) {
    return new Promise((resolve) => {
        const db = global.haberVeritabani;
        if (!db || typeof db.findOne !== 'function') return resolve(true);
        db.findOne({ link }, (err, doc) => resolve(Boolean(!err && doc)));
    });
}

function haberEkleAsync(yeniHaber) {
    return new Promise((resolve) => {
        const db = global.haberVeritabani;
        if (!db || typeof db.insert !== 'function') return resolve(false);
        db.insert(yeniHaber, (err) => resolve(!err));
    });
}

async function discordaHaberGonder(haber) {
    if (!ilkAcilisTamamlandi) return;

    const webhookUrls = await aktifWebhooksGetir();
    if (webhookUrls.length === 0) return;

    const embedPayload = {
        content: '📰 **MomoNews | Yeni Son Dakika Haberi**',
        embeds: [{
            title: haber.title,
            url: haber.link,
            description: haber.contentSnippet
                ? `${haber.contentSnippet.slice(0, 200)}...`
                : 'Detaylar için habere tıklayın.',
            color: 3447003,
            fields: [
                { name: 'Kaynak', value: haber.source, inline: true },
                { name: 'Kategori', value: haber.category, inline: true }
            ],
            image: haber.imageUrl && haber.imageUrl.startsWith('http') ? { url: haber.imageUrl } : undefined,
            timestamp: haber.pubDate
        }]
    };

    for (const url of webhookUrls) {
        try {
            await discordWebhookGonder(url, embedPayload, { httpsAgent, timeout: 10000, maxRetry: 1 });
            await new Promise((r) => setTimeout(r, 3005));
        } catch (err) {
            console.error(`❌ Discord webhook gönderim hatası (${haber.source}):`, err.message);
        }
    }
}

async function haberleriCekVeKaydet(rssKaynaklari) {
    if (!Array.isArray(rssKaynaklari) || rssKaynaklari.length === 0) return;

    let eklenenCount = 0;
    console.log(`🔄 RSS Tarama döngüsü başladı. Toplam kaynak: ${rssKaynaklari.length}`);

    for (const kaynak of rssKaynaklari) {
        if (!kaynak || !kaynak.url) continue;

        try {
            const response = await axios.get(kaynak.url, {
                httpsAgent,
                headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/122.0.0.0 Safari/537.36' },
                timeout: 15000
            });

            const feed = await parser.parseString(response.data);
            const items = Array.isArray(feed?.items) ? feed.items.slice(0, 5) : [];

            for (const item of items) {
                if (!item?.link) continue;
                const mevcut = await haberVarMi(item.link);
                if (mevcut) continue;

                let resim = '';
                if (item.enclosure?.url) {
                    resim = item.enclosure.url;
                } else {
                    const eslesme = item.content?.match(/src="([^"]+)"/);
                    if (eslesme?.[1]) resim = eslesme[1];
                }

                const yeniHaber = {
                    title: metniTemizle(item.title),
                    link: item.link,
                    pubDate: new Date(item.isoDate || item.pubDate || Date.now()).toISOString(),
                    contentSnippet: metniTemizle(item.contentSnippet || item.title),
                    source: kaynak.source || 'Kaynak',
                    category: kaynak.category || 'Gündem',
                    imageUrl: resim
                };

                const eklendi = await haberEkleAsync(yeniHaber);
                if (eklendi) {
                    eklenenCount++;
                    await discordaHaberGonder(yeniHaber);
                }
            }
        } catch (err) {
            console.error(`❌ RSS Kaynak Hatası [${kaynak.source || kaynak.url}]:`, err.message);
            sistemLogKaydet('RSS_PARSE_HATA', `Kaynak çekilemedi: ${kaynak.source || kaynak.url}`, {
                url: kaynak.url,
                error: err.message
            });
        }
    }

    if (!ilkAcilisTamamlandi) {
        ilkAcilisTamamlandi = true;
        console.log('🛡️ [RSS] İlk açılış senkronizasyonu tamamlandı. Artık sadece yeni haberler Discord\'a bildirilecek.');
    }

    console.log(`✅ RSS Tarama Tamamlandı. Eklenen & Gönderilen Yeni Haber: ${eklenenCount}`);
}

module.exports = haberleriCekVeKaydet;