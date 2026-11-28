const express = require('express');
const router = express.Router();
const axios = require('axios');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { dataDir } = require('../db');
const haberleriCekVeKaydet = require('../utils/rssBot');
const { sistemLogKaydet } = require('../services/logger');
const { taramaZamanlayicisiniGuncelle } = require('../services/scheduler');

const AUTH_SECRET = process.env.AUTH_SECRET || 'momonews-fallback-secret-degistir-2026';
const ADMIN_USER = process.env.ADMIN_USERNAME || 'admin';
const ADMIN_PASS = process.env.ADMIN_PASSWORD || '';

const sifreliJsonYolu = path.join(dataDir, 'haberler_kilitli.json');
const girisDenemeleri = new Map();
const geciciKayitKodlari = new Map();

function guvenliLog(tip, mesaj, detay) {
    try {
        if (typeof sistemLogKaydet === 'function') {
            sistemLogKaydet(tip, mesaj, detay);
        }
    } catch (e) {
        console.error('Log kaydı atlandı:', e.message);
    }
}

// Süresi dolmuş geçici kayıt kodlarını otomatik temizle
setInterval(() => {
    const simdi = Date.now();
    for (const [kod, kayit] of geciciKayitKodlari.entries()) {
        if (!kayit || kayit.bitisZamani <= simdi) {
            geciciKayitKodlari.delete(kod);
        }
    }
}, 60 * 1000);

function sabitZamanEsitMi(a, b) {
    const bufA = Buffer.from(String(a || ''), 'utf8');
    const bufB = Buffer.from(String(b || ''), 'utf8');
    if (bufA.length !== bufB.length || bufA.length === 0) return false;
    return crypto.timingSafeEqual(bufA, bufB);
}

function sifreHashle(sifre) {
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = crypto.scryptSync(String(sifre), salt, 64).toString('hex');
    return `${salt}:${hash}`;
}

function sifreHashDogrula(sifre, kayitliHash) {
    if (!kayitliHash || !kayitliHash.includes(':')) return false;
    const [salt, hash] = kayitliHash.split(':');
    const hesaplanan = crypto.scryptSync(String(sifre), salt, 64);
    const kayitliBuf = Buffer.from(hash, 'hex');
    if (hesaplanan.length !== kayitliBuf.length) return false;
    return crypto.timingSafeEqual(hesaplanan, kayitliBuf);
}

function tokenUret(kullaniciAdi, rol = 'admin') {
    const payload = Buffer.from(
        JSON.stringify({
            sub: kullaniciAdi,
            rol,
            iat: Date.now(),
            exp: Date.now() + 7 * 24 * 60 * 60 * 1000
        })
    ).toString('base64url');
    const imza = crypto.createHmac('sha256', AUTH_SECRET).update(payload).digest('base64url');
    return `${payload}.${imza}`;
}

function tokenDogrula(token) {
    if (!token || typeof token !== 'string' || !token.includes('.')) return null;
    const [payload, imza] = token.split('.');
    if (!payload || !imza) return null;

    const beklenenImza = crypto.createHmac('sha256', AUTH_SECRET).update(payload).digest('base64url');
    if (!sabitZamanEsitMi(imza, beklenenImza)) return null;

    try {
        const veri = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
        if (!veri.exp || Date.now() > veri.exp) return null;
        return veri;
    } catch {
        return null;
    }
}

function adminAuthGerekli(req, res, next) {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const dogrulanan = tokenDogrula(token);

    if (!dogrulanan) {
        return res.status(401).json({ success: false, error: 'Yetkisiz erişim. Lütfen giriş yapın.' });
    }

    req.adminUser = dogrulanan.sub;
    req.adminRol = dogrulanan.rol || 'admin';
    next();
}

function anahtarTuret() {
    return crypto.scryptSync(AUTH_SECRET, 'momonews-salt', 32);
}

function sifreliJsonaKaydet(kayit) {
    const key = anahtarTuret();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);

    let mevcutListe = [];
    if (fs.existsSync(sifreliJsonYolu)) {
        try {
            const ham = JSON.parse(fs.readFileSync(sifreliJsonYolu, 'utf8'));
            const decipher = crypto.createDecipheriv(
                'aes-256-gcm',
                key,
                Buffer.from(ham.iv, 'hex')
            );
            decipher.setAuthTag(Buffer.from(ham.tag, 'hex'));
            const cozulmus = Buffer.concat([
                decipher.update(Buffer.from(ham.data, 'hex')),
                decipher.final()
            ]).toString('utf8');
            mevcutListe = JSON.parse(cozulmus);
        } catch {
            mevcutListe = [];
        }
    }

    mevcutListe.unshift(kayit);
    const duzMetin = JSON.stringify(mevcutListe.slice(0, 500));
    const sifreli = Buffer.concat([cipher.update(duzMetin, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();

    fs.writeFileSync(
        sifreliJsonYolu,
        JSON.stringify({
            iv: iv.toString('hex'),
            tag: tag.toString('hex'),
            data: sifreli.toString('hex')
        }),
        'utf8'
    );
}

const envWebhooksGetir = () => {
    const raw = process.env.DISCORD_WEBHOOK_URLS || process.env.DISCORD_WEBHOOK_URL || '';
    return raw
        .split(',')
        .map((u) => u.trim())
        .filter((u) => u.startsWith('http'));
};

const aktifWebhooksGetir = () => {
    return new Promise((resolve) => {
        global.discordWebhookVeritabani.find({ aktif: true }, (err, docs) => {
            if (!err && docs && docs.length > 0) {
                resolve(docs.map((d) => d.url));
                return;
            }
            global.discordWebhookVeritabani.find({}, (errAll, allDocs) => {
                if (!errAll && allDocs && allDocs.length > 0) {
                    resolve(allDocs.map((d) => d.url));
                    return;
                }
                resolve(envWebhooksGetir());
            });
        });
    });
};

async function telegramMesajiGonder(metin) {
    const token = process.env.TELEGRAM_BOT_TOKEN;
    const channelId = process.env.TELEGRAM_CHANNEL_ID;
    if (!token || !channelId) return false;

    await axios.post(`https://api.telegram.org/bot${token}/sendMessage`, {
        chat_id: channelId,
        text: metin
    });
    return true;
}

// ==========================================
// 🔓 HERKESE AÇIK GİRİŞ, KAYIT & DOĞRULAMA ROTALARI
// ==========================================
router.post('/login', (req, res) => {
    try {
        const ip = req.ip || req.connection?.remoteAddress || 'unknown';
        const simdi = Date.now();
        const deneme = girisDenemeleri.get(ip);

        if (deneme && deneme.kilitBitis > simdi) {
            return res.status(429).json({
                success: false,
                error: 'Çok fazla hatalı giriş denemesi. Lütfen daha sonra tekrar deneyin.'
            });
        }

        const kullaniciAdi = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
        const sifre = typeof req.body?.password === 'string' ? req.body.password : '';

        if (!ADMIN_PASS) {
            return res.status(500).json({
                success: false,
                error: 'Sunucuda ADMIN_PASSWORD tanımlanmamış.'
            });
        }

        if (!sabitZamanEsitMi(kullaniciAdi, ADMIN_USER) || !sabitZamanEsitMi(sifre, ADMIN_PASS)) {
            const yeniSayac = (deneme?.sayac || 0) + 1;
            girisDenemeleri.set(ip, {
                sayac: yeniSayac,
                kilitBitis: yeniSayac >= 10 ? simdi + 15 * 60 * 1000 : 0
            });
            guvenliLog('AUTH_HATA', `Başarısız admin giriş denemesi (IP: ${ip})`);
            return res.status(401).json({ success: false, error: 'Kullanıcı adı veya şifre hatalı.' });
        }

        girisDenemeleri.delete(ip);
        const token = tokenUret(kullaniciAdi, 'admin');
        guvenliLog('AUTH_GIRIS', `Admin giriş yaptı: ${kullaniciAdi}`);
        return res.json({ success: true, token, user: kullaniciAdi, rol: 'admin' });
    } catch (err) {
        console.error('Login rotası hatası:', err);
        return res.status(500).json({ success: false, error: 'Giriş sırasında sunucu hatası oluştu.' });
    }
});

// 1) Kayıt öncesi tek kullanımlık geçici kod üretir
router.post('/kayit-kod-olustur', (req, res) => {
    try {
        const adSoyad = typeof req.body?.adSoyad === 'string' ? req.body.adSoyad.trim() : '';
        const kullaniciAdi = typeof req.body?.username === 'string' ? req.body.username.trim().toLowerCase() : '';
        const sifre = typeof req.body?.password === 'string' ? req.body.password : '';

        if (!kullaniciAdi || !sifre) {
            return res.status(400).json({ success: false, error: 'Kullanıcı adı ve şifre zorunludur.' });
        }

        const geciciKod = String(crypto.randomInt(100000, 999999));
        geciciKayitKodlari.set(geciciKod, {
            adSoyad: adSoyad || kullaniciAdi,
            kullaniciAdi,
            sifreHash: sifreHashle(sifre),
            bitisZamani: Date.now() + 10 * 60 * 1000
        });

        guvenliLog('KAYIT_KOD', `Tek kullanımlık kayıt kodu üretildi: ${kullaniciAdi}`);
        return res.json({
            success: true,
            geciciKod,
            mesaj: 'Tek kullanımlık geçici kod üretildi. Doğrulandığında kendiliğinden silinir.'
        });
    } catch (err) {
        console.error('Geçici kod üretim hatası:', err);
        return res.status(500).json({ success: false, error: 'Geçici kod üretilemedi.' });
    }
});

// 2) Geçici kodu doğrulayıp anında siler ve veritabanına 'beklemede' olarak kaydeder
router.post('/kayit-tamamla', (req, res) => {
    try {
        const kod = typeof req.body?.kod === 'string' ? req.body.kod.trim() : '';
        const veri = geciciKayitKodlari.get(kod);

        if (kod) {
            geciciKayitKodlari.delete(kod);
        }

        if (!veri || veri.bitisZamani <= Date.now()) {
            return res.status(400).json({
                success: false,
                error: 'Geçici kod geçersiz, süresi dolmuş veya daha önce kullanılmış.'
            });
        }

        if (!global.kullaniciVeritabani) {
            return res.status(500).json({ success: false, error: 'Kullanıcı veritabanı tanımlı değil.' });
        }

        global.kullaniciVeritabani.findOne({ kullaniciAdi: veri.kullaniciAdi }, (err, mevcut) => {
            if (err) {
                return res.status(500).json({ success: false, error: err.message });
            }
            if (mevcut) {
                return res.status(400).json({ success: false, error: 'Bu kullanıcı adı zaten kayıtlı.' });
            }

            const yeniKullanici = {
                adSoyad: veri.adSoyad,
                kullaniciAdi: veri.kullaniciAdi,
                sifreHash: veri.sifreHash,
                durum: 'beklemede',
                olusturmaTarihi: new Date().toISOString()
            };

            global.kullaniciVeritabani.insert(yeniKullanici, (insErr, doc) => {
                if (insErr) {
                    return res.status(500).json({ success: false, error: insErr.message });
                }

                try {
                    sifreliJsonaKaydet({
                        tip: 'KULLANICI_KAYIT',
                        kullaniciAdi: yeniKullanici.kullaniciAdi,
                        durum: yeniKullanici.durum,
                        tarih: yeniKullanici.olusturmaTarihi
                    });
                } catch (jsonErr) {
                    console.error('Şifreli JSON kayıt hatası:', jsonErr.message);
                }

                guvenliLog('KULLANICI_KAYIT', `Yeni kullanıcı kaydı alındı (onay bekliyor): ${yeniKullanici.kullaniciAdi}`);
                return res.json({
                    success: true,
                    message: 'Kayıt veritabanına eklendi ve geçici kod silindi. Admin giriş izni bekleniyor.',
                    kullanici: {
                        id: doc?._id,
                        adSoyad: yeniKullanici.adSoyad,
                        kullaniciAdi: yeniKullanici.kullaniciAdi,
                        durum: yeniKullanici.durum
                    }
                });
            });
        });
    } catch (err) {
        console.error('Kayıt tamamlama hatası:', err);
        return res.status(500).json({ success: false, error: 'Kayıt tamamlanırken hata oluştu.' });
    }
});

// 3) Admin tarafından onaylanmış ('aktif') kullanıcının giriş yapması
router.post('/kullanici-giris', (req, res) => {
    try {
        const kullaniciAdi = typeof req.body?.username === 'string' ? req.body.username.trim().toLowerCase() : '';
        const sifre = typeof req.body?.password === 'string' ? req.body.password : '';

        if (!kullaniciAdi || !sifre) {
            return res.status(400).json({ success: false, error: 'Kullanıcı adı ve şifre zorunludur.' });
        }

        if (!global.kullaniciVeritabani) {
            return res.status(500).json({ success: false, error: 'Kullanıcı veritabanı tanımlı değil.' });
        }

        global.kullaniciVeritabani.findOne({ kullaniciAdi }, (err, user) => {
            if (err) {
                return res.status(500).json({ success: false, error: err.message });
            }
            if (!user || !sifreHashDogrula(sifre, user.sifreHash)) {
                return res.status(401).json({ success: false, error: 'Kullanıcı adı veya şifre hatalı.' });
            }
            if (user.durum !== 'aktif') {
                return res.status(403).json({
                    success: false,
                    error: 'Giriş izniniz henüz admin tarafından verilmedi.'
                });
            }

            const token = tokenUret(user.kullaniciAdi, 'kullanici');
            guvenliLog('KULLANICI_GIRIS', `Onaylı kullanıcı giriş yaptı: ${user.kullaniciAdi}`);
            return res.json({
                success: true,
                token,
                user: user.kullaniciAdi,
                adSoyad: user.adSoyad,
                rol: 'kullanici'
            });
        });
    } catch (err) {
        console.error('Kullanıcı giriş hatası:', err);
        return res.status(500).json({ success: false, error: 'Kullanıcı girişi sırasında hata oluştu.' });
    }
});

router.get('/verify', adminAuthGerekli, (req, res) => {
    res.json({ success: true, user: req.adminUser, rol: req.adminRol });
});

// ==========================================
// 🛡️ KORUMALI ADMIN & ONAYLI KULLANICI ROTALARI
// ==========================================
router.use(adminAuthGerekli);

router.get('/kullanicilar', (req, res) => {
    if (!global.kullaniciVeritabani) {
        return res.json({ success: true, kullanicilar: [] });
    }
    global.kullaniciVeritabani.find({}, { sifreHash: 0 }, (err, docs) => {
        if (err) return res.status(500).json({ success: false, error: err.message });
        res.json({ success: true, kullanicilar: docs || [] });
    });
});

router.post('/kullanici-ekle', (req, res) => {
    try {
        const adSoyad = typeof req.body?.adSoyad === 'string' ? req.body.adSoyad.trim() : '';
        const kullaniciAdi = typeof req.body?.username === 'string' ? req.body.username.trim().toLowerCase() : '';
        const sifre = typeof req.body?.password === 'string' ? req.body.password : '';
        const durum = req.body?.durum === 'beklemede' ? 'beklemede' : 'aktif';

        if (!kullaniciAdi || !sifre) {
            return res.status(400).json({ success: false, error: 'Kullanıcı adı ve şifre zorunludur.' });
        }
        if (!global.kullaniciVeritabani) {
            return res.status(500).json({ success: false, error: 'Kullanıcı veritabanı tanımlı değil.' });
        }

        global.kullaniciVeritabani.findOne({ kullaniciAdi }, (err, mevcut) => {
            if (err) return res.status(500).json({ success: false, error: err.message });
            if (mevcut) {
                return res.status(400).json({ success: false, error: 'Bu kullanıcı adı zaten kayıtlı.' });
            }

            const yeniKullanici = {
                adSoyad: adSoyad || kullaniciAdi,
                kullaniciAdi,
                sifreHash: sifreHashle(sifre),
                durum,
                olusturmaTarihi: new Date().toISOString(),
                ...(durum === 'aktif' ? { onayTarihi: new Date().toISOString(), onaylayan: req.adminUser } : {})
            };

            global.kullaniciVeritabani.insert(yeniKullanici, (insErr, doc) => {
                if (insErr) return res.status(500).json({ success: false, error: insErr.message });

                try {
                    sifreliJsonaKaydet({
                        tip: 'ADMIN_KULLANICI_EKLE',
                        kullaniciAdi: yeniKullanici.kullaniciAdi,
                        durum: yeniKullanici.durum,
                        ekleyen: req.adminUser,
                        tarih: yeniKullanici.olusturmaTarihi
                    });
                } catch { }

                guvenliLog('KULLANICI_EKLE', `Admin kullanıcı ekledi (${durum}): ${kullaniciAdi}`);
                return res.json({
                    success: true,
                    message:
                        durum === 'aktif'
                            ? 'Kullanıcı eklendi ve giriş izni verildi!'
                            : 'Kullanıcı beklemede olarak eklendi.',
                    kullanici: {
                        _id: doc?._id,
                        adSoyad: yeniKullanici.adSoyad,
                        kullaniciAdi: yeniKullanici.kullaniciAdi,
                        durum: yeniKullanici.durum
                    }
                });
            });
        });
    } catch (e) {
        return res.status(500).json({ success: false, error: 'Kullanıcı eklenirken hata oluştu.' });
    }
});

router.post('/kullanici-onayla', (req, res) => {
    const { id, kullaniciAdi, durum = 'aktif' } = req.body || {};
    const sorgu = id
        ? { _id: id }
        : kullaniciAdi
            ? { kullaniciAdi: String(kullaniciAdi).trim().toLowerCase() }
            : null;

    if (!sorgu) {
        return res.status(400).json({ success: false, error: 'Kullanıcı ID veya kullanıcı adı gerekli.' });
    }
    if (!global.kullaniciVeritabani) {
        return res.status(500).json({ success: false, error: 'Kullanıcı veritabanı tanımlı değil.' });
    }

    const gecerliDurum = durum === 'beklemede' || durum === 'engelli' ? durum : 'aktif';

    global.kullaniciVeritabani.update(
        sorgu,
        { $set: { durum: gecerliDurum, onayTarihi: new Date().toISOString(), onaylayan: req.adminUser } },
        {},
        (err, numAffected) => {
            if (err) return res.status(500).json({ success: false, error: err.message });
            if (numAffected === 0) return res.status(404).json({ success: false, error: 'Kullanıcı bulunamadı.' });
            guvenliLog('KULLANICI_ONAY', `Kullanıcı durumu '${gecerliDurum}' yapıldı: ${id || kullaniciAdi}`);
            res.json({ success: true, message: `Kullanıcı durumu '${gecerliDurum}' olarak güncellendi.` });
        }
    );
});

router.post('/haber-ekle', async (req, res) => {
    const title = typeof req.body.title === 'string' ? req.body.title.trim() : '';
    const contentSnippet = typeof req.body.contentSnippet === 'string' ? req.body.contentSnippet.trim() : '';
    const source =
        typeof req.body.source === 'string' && req.body.source.trim()
            ? req.body.source.trim()
            : req.adminRol === 'kullanici'
                ? req.adminUser
                : 'MomoNews Özel';
    const category =
        typeof req.body.category === 'string' && req.body.category.trim()
            ? req.body.category.trim()
            : 'Gündem';
    const imageUrl = typeof req.body.imageUrl === 'string' ? req.body.imageUrl.trim() : '';
    const hamLink = typeof req.body.link === 'string' ? req.body.link.trim() : '';

    if (!title) {
        return res.status(400).json({ success: false, error: 'Haber başlığı zorunludur.' });
    }

    const benzersizLink =
        hamLink || `https://momonews.web.app/manuel/${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    const yeniHaber = {
        title,
        link: benzersizLink,
        pubDate: new Date().toISOString(),
        contentSnippet: contentSnippet || title,
        source,
        category,
        imageUrl,
        paylasan: req.adminUser,
        rol: req.adminRol
    };

    global.haberVeritabani.insert(yeniHaber, async (err, doc) => {
        if (err) {
            return res.status(400).json({
                success: false,
                error: err.message || 'Haber veritabanına eklenemedi.'
            });
        }

        const kaydedilen = doc || yeniHaber;
        sifreliJsonaKaydet(kaydedilen);

        const webhookUrls = await aktifWebhooksGetir();
        const embedPayload = {
            content: `🚨 **MomoNews | ${category}**`,
            embeds: [
                {
                    title,
                    description: contentSnippet || title,
                    url: benzersizLink,
                    color: 2281454,
                    footer: { text: `Kaynak: ${source}` },
                    ...(imageUrl && imageUrl.startsWith('http') ? { image: { url: imageUrl } } : {}),
                    timestamp: kaydedilen.pubDate
                }
            ]
        };

        for (const url of webhookUrls) {
            try {
                await axios.post(url, embedPayload, {
                    headers: { 'Content-Type': 'application/json', 'User-Agent': 'DiscordBot (1.0)' }
                });
            } catch (e) {
                console.error('Manuel haber Discord hatası:', e.message);
            }
        }

        try {
            const tgMesaj = `🚨 MomoNews | ${category}\n\n${title}\n\n${contentSnippet || ''}\n\nKaynak: ${source}\n${benzersizLink}`;
            await telegramMesajiGonder(tgMesaj.trim());
        } catch (e) {
            console.error('Manuel haber Telegram hatası:', e.message);
        }

        guvenliLog('MANUEL_HABER', `Yeni haber eklendi (${req.adminUser}): ${title}`);
        res.json({ success: true, message: 'Haber kaydedildi ve kanallara gönderildi!', haber: kaydedilen });
    });
});

router.get('/webhooks', (req, res) => {
    global.discordWebhookVeritabani.find({}, (err, docs) => {
        if (err) return res.status(500).json({ success: false, error: err.message });
        res.json({ success: true, webhooks: docs || [] });
    });
});

router.post('/webhook-ekle', (req, res) => {
    const isim = typeof req.body.isim === 'string' ? req.body.isim.trim() : '';
    const url = typeof req.body.url === 'string' ? req.body.url.trim() : '';

    if (!url || !isim) {
        return res.status(400).json({ success: false, error: 'İsim ve URL zorunludur.' });
    }

    const yeniHook = { isim, url, aktif: true, eklenmeTarihi: new Date().toISOString() };

    global.discordWebhookVeritabani.insert(yeniHook, (err, doc) => {
        if (err) {
            return res.status(400).json({ success: false, error: err.message || 'Bu webhook zaten kayıtlı.' });
        }
        guvenliLog('WEBHOOK', `Yeni Discord webhook eklendi: ${isim}`);
        res.json({ success: true, message: 'Webhook eklendi!', webhook: doc });
    });
});

router.post('/webhook-sil', (req, res) => {
    const { id, url } = req.body;
    const sorgu = id ? { _id: id } : url ? { url: String(url).trim() } : null;
    if (!sorgu) return res.status(400).json({ success: false, error: 'ID veya URL gerekli.' });

    global.discordWebhookVeritabani.remove(sorgu, {}, (err, numRemoved) => {
        if (err || numRemoved === 0) return res.status(404).json({ success: false, error: 'Webhook bulunamadı.' });
        guvenliLog('WEBHOOK', `Discord webhook silindi (${id || url})`);
        res.json({ success: true, message: 'Webhook silindi.' });
    });
});

router.post('/webhook-test-gonder', async (req, res) => {
    const { url } = req.body;
    if (!url) return res.status(400).json({ success: false, error: 'Webhook URL gerekli.' });

    try {
        await axios.post(
            url,
            {
                content: '🧪 **MomoNews | Admin Panelinden Canlı Test Mesajı**',
                embeds: [
                    {
                        title: 'Bağlantı Başarılı!',
                        description: 'Bu webhook admin panelinden başarıyla test edildi.',
                        color: 65280,
                        timestamp: new Date().toISOString()
                    }
                ]
            },
            { headers: { 'Content-Type': 'application/json', 'User-Agent': 'DiscordBot (1.0)' } }
        );
        guvenliLog('WEBHOOK_TEST', 'Admin panelinden manuel test gönderildi.');
        res.json({ success: true, message: 'Test mesajı gönderildi!' });
    } catch (err) {
        res.status(500).json({ success: false, error: `Gönderilemedi: ${err.message}` });
    }
});

router.get('/ayarlar', (req, res) => {
    global.rssKaynakVeritabani.find({}, (err, kaynaklar) => {
        res.json({
            success: true,
            bakimModu: global.sistemBakimModunda || false,
            taramaDakika: global.rssDakikaAraligi || 3,
            kaynaklar: kaynaklar || []
        });
    });
});

router.get('/loglar', (req, res) => {
    global.logVeritabani.find({}).sort({ tarih: -1 }).limit(100).exec((err, loglar) => {
        res.json({ success: true, loglar: loglar || [] });
    });
});

router.post('/loglar-temizle', (req, res) => {
    global.logVeritabani.remove({}, { multi: true }, () => {
        guvenliLog('SISTEM', 'Sistem logları temizlendi.');
        res.json({ success: true, message: 'Loglar temizlendi.' });
    });
});

router.post('/guncelle', (req, res) => {
    const { bakimModu, taramaDakika, yeniKaynak, silinecekUrl } = req.body;
    if (typeof bakimModu === 'boolean') global.sistemBakimModunda = bakimModu;
    if (taramaDakika) {
        global.rssDakikaAraligi = Number(taramaDakika);
        taramaZamanlayicisiniGuncelle(global.rssDakikaAraligi);
    }
    if (yeniKaynak && yeniKaynak.url) {
        const formatliKaynak = {
            ...yeniKaynak,
            url: String(yeniKaynak.url).trim(),
            aktif: typeof yeniKaynak.aktif === 'boolean' ? yeniKaynak.aktif : true
        };
        global.rssKaynakVeritabani.insert(formatliKaynak, () => { });
    }
    if (silinecekUrl) global.rssKaynakVeritabani.remove({ url: String(silinecekUrl).trim() }, {}, () => { });
    res.json({ success: true, message: 'Güncellendi!' });
});

router.post('/', async (req, res) => {
    if (req.body.islem === 'rss-tetikle' || req.body.islem === 'rss-tetiketle') {
        global.rssKaynakVeritabani.find({}, async (err, kaynaklar) => {
            if (kaynaklar) await haberleriCekVeKaydet(kaynaklar);
        });
        return res.json({ success: true, message: 'Tarama tetiklendi!' });
    }
    res.status(400).json({ success: false });
});

router.post('/telegram-ozel-mesaj', async (req, res) => {
    const { baslik, mesaj } = req.body;
    if (!mesaj) return res.status(400).json({ success: false, error: 'Mesaj içeriği boş olamaz.' });

    try {
        const formatliMesaj = baslik ? `📢 ${baslik}\n\n${mesaj}` : mesaj;
        const gonderildi = await telegramMesajiGonder(formatliMesaj);
        if (!gonderildi) {
            return res.status(400).json({ success: false, error: 'Telegram Token veya Kanal ID tanımlı değil.' });
        }
        res.json({ success: true, message: 'Telegram mesajı gönderildi.' });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.post('/ozel-mesaj-gonder', async (req, res) => {
    try {
        const { baslik, mesaj, webhookId } = req.body;
        if (!mesaj) return res.status(400).json({ success: false, error: 'Mesaj boş olamaz.' });

        let hedefUrlLer = [];
        if (webhookId && webhookId !== 'hepsi') {
            let secilenHook = await new Promise((resolve) => {
                global.discordWebhookVeritabani.findOne({ _id: webhookId }, (err, doc) => resolve(doc));
            });
            if (!secilenHook) {
                secilenHook = await new Promise((resolve) => {
                    global.discordWebhookVeritabani.findOne({ url: webhookId }, (err, doc) => resolve(doc));
                });
            }
            if (secilenHook && secilenHook.url) hedefUrlLer.push(secilenHook.url);
            else if (typeof webhookId === 'string' && webhookId.startsWith('http')) hedefUrlLer.push(webhookId);
            else hedefUrlLer = await aktifWebhooksGetir();
        } else {
            hedefUrlLer = await aktifWebhooksGetir();
        }

        if (hedefUrlLer.length === 0) return res.status(400).json({ success: false, error: 'Kayıtlı kanal bulunamadı.' });

        const embedPayload = {
            content: '📢 **MomoNews | Yönetici Özel Duyurusu**',
            embeds: [
                {
                    title: baslik || 'Özel Bildirim',
                    description: mesaj,
                    color: 16776960,
                    timestamp: new Date().toISOString()
                }
            ]
        };

        for (const url of hedefUrlLer) {
            try {
                await axios.post(url, embedPayload, {
                    headers: { 'Content-Type': 'application/json', 'User-Agent': 'DiscordBot (1.0)' }
                });
            } catch (err) {
                console.error('Özel mesaj webhook hatası:', err.message);
            }
        }

        guvenliLog('OZEL_MESAJ', 'Özel duyuru gönderildi.');
        res.json({ success: true, message: 'Özel mesaj iletildi!' });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Sunucu hatası oluştu.' });
    }
});

module.exports = router;