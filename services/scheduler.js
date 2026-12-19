const haberleriCekVeKaydet = require('../utils/rssBot');
const { envWebhooksGetir, gecerliDiscordWebhookMu } = require('../utils/webhookHelper');
const { sistemLogKaydet } = require('./logger');

global.rssDakikaAraligi = Number(process.env.RSS_INTERVAL_MINUTES) || 3;
let canliTaramaInterval = null;
let taramaSuruyor = false;

async function guvenliTaramaCalistir(kaynaklar) {
    if (taramaSuruyor || global.sistemBakimModunda) return;
    if (!Array.isArray(kaynaklar) || kaynaklar.length === 0) return;

    taramaSuruyor = true;
    try {
        await haberleriCekVeKaydet(kaynaklar);
    } catch (err) {
        console.error('❌ RSS tarama hatası:', err.message);
        sistemLogKaydet('RSS_HATA', `Zamanlanmış tarama hatası: ${err.message}`);
    } finally {
        taramaSuruyor = false;
    }
}

function aktifKaynaklariGetir(callback) {
    const db = global.rssKaynakVeritabani;
    if (!db || typeof db.find !== 'function') return callback([]);

    db.find({ aktif: { $ne: false } }, (err, docs) => {
        if (!err && Array.isArray(docs) && docs.length > 0) {
            return callback(docs);
        }
        db.find({}, (errAll, allDocs) => {
            if (errAll || !Array.isArray(allDocs)) return callback([]);
            callback(allDocs.filter((d) => d && d.aktif !== false));
        });
    });
}

function taramaZamanlayicisiniGuncelle(dakika) {
    if (canliTaramaInterval) clearInterval(canliTaramaInterval);
    const sureMs = Math.max(0.5, Number(dakika) || 3) * 60 * 1000;

    canliTaramaInterval = setInterval(() => {
        aktifKaynaklariGetir(async (kaynaklar) => {
            if (kaynaklar.length > 0) {
                await guvenliTaramaCalistir(kaynaklar);
            }
        });
    }, sureMs);
}

function ilkTaramayiCalistir() {
    aktifKaynaklariGetir(async (kaynaklar) => {
        if (kaynaklar.length > 0) {
            console.log('🚀 Sunucu ilk RSS taramasını tetikliyor...');
            await guvenliTaramaCalistir(kaynaklar);
        }
    });
}

function renderSistemiBaslat(varsayilanKaynaklar = []) {
    const webhookDb = global.discordWebhookVeritabani;
    const rssDb = global.rssKaynakVeritabani;

    const baslatZamanlayiciVeIlkTarama = () => {
        taramaZamanlayicisiniGuncelle(global.rssDakikaAraligi);
        ilkTaramayiCalistir();
    };

    if (webhookDb && typeof webhookDb.count === 'function') {
        webhookDb.count({}, (err, count) => {
            const envUrls = envWebhooksGetir().filter(gecerliDiscordWebhookMu);
            if (!err && count === 0 && envUrls.length > 0 && typeof webhookDb.insert === 'function') {
                const defaultHooks = envUrls.map((url, i) => ({
                    isim: `Discord Kanalı ${i + 1}`,
                    url,
                    aktif: true,
                    eklenmeTarihi: new Date().toISOString()
                }));
                webhookDb.insert(defaultHooks, (insertErr) => {
                    if (!insertErr) console.log('✅ Varsayılan Discord webhooklar yüklendi.');
                });
            }
        });
    }

    if (!rssDb || typeof rssDb.count !== 'function') {
        if (Array.isArray(varsayilanKaynaklar) && varsayilanKaynaklar.length > 0) {
            taramaZamanlayicisiniGuncelle(global.rssDakikaAraligi);
            guvenliTaramaCalistir(varsayilanKaynaklar);
        }
        return;
    }

    rssDb.count({}, (err, count) => {
        if (!err && count === 0 && Array.isArray(varsayilanKaynaklar) && varsayilanKaynaklar.length > 0 && typeof rssDb.insert === 'function') {
            const formatli = varsayilanKaynaklar.map((k) => ({ ...k, aktif: k.aktif !== false }));
            rssDb.insert(formatli, (insertErr) => {
                if (!insertErr) console.log('✅ Varsayılan RSS kaynakları DB-ye yazıldı.');
                baslatZamanlayiciVeIlkTarama();
            });
            return;
        }
        console.log('✅ RSS kaynakları veritabanında hazır.');
        baslatZamanlayiciVeIlkTarama();
    });
}

module.exports = { taramaZamanlayicisiniGuncelle, renderSistemiBaslat };