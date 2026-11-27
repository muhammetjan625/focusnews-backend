const haberleriCekVeKaydet = require('../utils/rssBot');
const { sistemLogKaydet } = require('./logger');

global.rssDakikaAraligi = 3;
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

function taramaZamanlayicisiniGuncelle(dakika) {
    if (canliTaramaInterval) clearInterval(canliTaramaInterval);
    const sureMs = Math.max(0.1, Number(dakika) || 3) * 60 * 1000;

    canliTaramaInterval = setInterval(() => {
        global.rssKaynakVeritabani.find({}, async (err, kaynaklar) => {
            if (!err && kaynaklar && kaynaklar.length > 0) {
                await guvenliTaramaCalistir(kaynaklar);
            }
        });
    }, sureMs);
}

function renderSistemiBaslat(varsayilanKaynaklar = []) {
    global.discordWebhookVeritabani.count({}, (err, count) => {
        const hamWebhooklar = process.env.DISCORD_WEBHOOK_URLS || process.env.DISCORD_WEBHOOK_URL || '';
        if (!err && count === 0 && hamWebhooklar) {
            const envUrls = hamWebhooklar
                .split(',')
                .map((u) => u.trim())
                .filter((u) => u.startsWith('http'));

            const defaultHooks = envUrls.map((url, i) => ({
                isim: `Discord Kanalı ${i + 1}`,
                url,
                aktif: true,
                eklenmeTarihi: new Date().toISOString()
            }));

            if (defaultHooks.length > 0) {
                global.discordWebhookVeritabani.insert(defaultHooks, () => {
                    console.log('✅ Varsayılan Discord webhooklar yüklendi.');
                });
            }
        }
    });

    global.rssKaynakVeritabani.count({}, (err, count) => {
        if (!err && count === 0 && Array.isArray(varsayilanKaynaklar) && varsayilanKaynaklar.length > 0) {
            global.rssKaynakVeritabani.insert(varsayilanKaynaklar, (insertErr) => {
                if (!insertErr) {
                    console.log('✅ Varsayılan RSS kaynakları DB-ye yazıldı.');
                    ilkTaramayiCalistir();
                }
            });
        } else {
            console.log('✅ RSS kaynakları veritabanında hazır.');
            ilkTaramayiCalistir();
        }
    });

    taramaZamanlayicisiniGuncelle(global.rssDakikaAraligi);
}

function ilkTaramayiCalistir() {
    global.rssKaynakVeritabani.find({}, async (err, kaynaklar) => {
        if (!err && kaynaklar && kaynaklar.length > 0) {
            console.log('🚀 Sunucu ilk RSS taramasını tetikliyor...');
            await guvenliTaramaCalistir(kaynaklar);
        }
    });
}

module.exports = { taramaZamanlayicisiniGuncelle, renderSistemiBaslat };