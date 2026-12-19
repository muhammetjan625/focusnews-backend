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
const {
    aktifWebhooksGetir,
    discordWebhookGonder,
    gecerliDiscordWebhookMu
} = require('../utils/webhookHelper');

let FormData = null;
try {
    FormData = require('form-data');
} catch {
    FormData = null;
}

const RAW_AUTH_SECRET = process.env.AUTH_SECRET;
if (!RAW_AUTH_SECRET) {
    if (process.env.NODE_ENV === 'production') {
        throw new Error('AUTH_SECRET ortam değişkeni üretimde zorunludur.');
    }
    console.warn('⚠️ AUTH_SECRET tanımlı değil; yalnızca yerel geliştirme için geçici anahtar kullanılıyor.');
}
const AUTH_SECRET = RAW_AUTH_SECRET || 'momonews-dev-only-secret';

const RESET_SECRET = process.env.RESET_SECRET || process.env.AUTH_SECRET || '';
const ADMIN_USER = process.env.ADMIN_USERNAME || 'admin';
const ADMIN_PASS = process.env.ADMIN_PASSWORD || '';

const sifreliJsonYolu = path.join(dataDir, 'haberler_kilitli.json');
const girisDenemeleri = new Map();
const geciciKayitKodlari = new Map();

let turetilmisAesKey = null;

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
}, 60 * 1000).unref();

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
    if (!turetilmisAesKey) {
        turetilmisAesKey = crypto.scryptSync(AUTH_SECRET, 'momonews-salt', 32);
    }
    return turetilmisAesKey;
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

async function telegramMesajiGonder(metin) {
    const token = process.env.TELEGRAM_BOT_TOKEN;
    const channelId = process.env.TELEGRAM_CHANNEL_ID;
    if (!token || !channelId) return false;

    await axios.post(
        `https://api.telegram.org/bot${token}/sendMessage`,
        { chat_id: channelId, text: metin },
        { timeout: 10000 }
    );
    return true;
}

function base64GorselAyristir(dataUrl) {
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
        return null;
    }
    const match = dataUrl.match(/^data:image\/([a-zA-Z0-9+.-]+);base64,(.+)$/);
    if (!match) return null;

    const hamTip = match[1].toLowerCase().replace('jpeg', 'jpg').replace('+xml', '');
    const uzanti = ['png', 'jpg', 'webp', 'gif'].includes(hamTip) ? hamTip : 'jpg';
    const buffer = Buffer.from(match[2], 'base64');
    if (!buffer.length || buffer.length > 8 * 1024 * 1024) return null;

    return {
        buffer,
        dosyaAdi: `haber.${uzanti}`,
        contentType: `image/${uzanti === 'jpg' ? 'jpeg' : uzanti}`
    };
}

async function discordWebhookaHaberGonder(url, embedPayload, gorselDosya) {
    if (!gecerliDiscordWebhookMu(url)) {
        throw new Error('Geçersiz Discord webhook URL.');
    }

    if (gorselDosya && FormData) {
        const form = new FormData();
        const ekliEmbed = {
            ...embedPayload.embeds[0],
            image: { url: `attachment://${gorselDosya.dosyaAdi}` }
        };
        form.append(
            'payload_json',
            JSON.stringify({
                content: embedPayload.content,
                embeds: [ekliEmbed]
            })
        );
        form.append('files[0]', gorselDosya.buffer, {
            filename: gorselDosya.dosyaAdi,
            contentType: gorselDosya.contentType
        });

        await axios.post(url, form, {
            headers: {
                ...form.getHeaders(),
                'User-Agent': 'MomoNewsBot/1.0'
            },
            timeout: 15000
        });
        return;
    }

    await discordWebhookGonder(url, embedPayload, { timeout: 15000, maxRetry: 1 });
}

// ==========================================
// 🔓 HERKESE AÇIK GİRİŞ, KAYIT, SIFIRLAMA & DOĞRULAMA ROTALARI
// ==========================================
router.post('/login', (req, res) => {
    try {
        const ip = req.ip || req.socket?.remoteAddress || 'unknown';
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

router.post('/sifre-sifirla', (req, res) => {
    try {
        const ip = req.ip || req.socket?.remoteAddress || 'unknown';
        const kullaniciAdi = typeof req.body?.username === 'string'
            ? req.body.username.trim().toLowerCase()
            : typeof req.body?.kullaniciAdi === 'string'
                ? req.body.kullaniciAdi.trim().toLowerCase()
                : '';
        const yeniSifre = typeof req.body?.yeniSifre === 'string'
            ? req.body.yeniSifre
            : typeof req.body?.password === 'string'
                ? req.body.password
                : '';
        const resetKey = typeof req.body?.resetKey === 'string' ? req.body.resetKey.trim() : '';

        if (!RESET_SECRET || !sabitZamanEsitMi(resetKey, RESET_SECRET)) {
            return res.status(403).json({ success: false, error: 'Geçersiz sıfırlama anahtarı.' });
        }

        if (req.body?.kilidiSifirla === true && !kullaniciAdi && !yeniSifre) {
            girisDenemeleri.delete(ip);
            girisDenemeleri.delete(`user:${ip}`);
            guvenliLog('AUTH_SIFIRLA', `Giriş deneme kilidi sıfırlandı (IP: ${ip})`);
            return res.json({ success: true, message: 'Giriş deneme sayacı sıfırlandı.' });
        }

        if (!kullaniciAdi || !yeniSifre || yeniSifre.length < 6) {
            return res.status(400).json({
                success: false,
                error: 'Kullanıcı adı ve en az 6 karakterlik yeni şifre zorunludur.'
            });
        }

        if (kullaniciAdi === String(ADMIN_USER).trim().toLowerCase()) {
            return res.status(400).json({
                success: false,
                error: 'Admin şifresi ortam değişkenlerindeki ADMIN_PASSWORD üzerinden güncellenir.'
            });
        }

        if (!global.kullaniciVeritabani || typeof global.kullaniciVeritabani.update !== 'function') {
            return res.status(503).json({ success: false, error: 'Kullanıcı veritabanı tanımlı değil.' });
        }

        const yeniHash = sifreHashle(yeniSifre);
        global.kullaniciVeritabani.update(
            { kullaniciAdi },
            { $set: { sifreHash: yeniHash, sifreGuncellemeTarihi: new Date().toISOString() } },
            {},
            (err, numAffected) => {
                if (err) {
                    return res.status(500).json({ success: false, error: err.message });
                }
                if (!numAffected) {
                    return res.status(404).json({ success: false, error: 'Kullanıcı bulunamadı.' });
                }

                girisDenemeleri.delete(ip);
                girisDenemeleri.delete(`user:${ip}`);
                guvenliLog('SIFRE_SIFIRLA', `Kullanıcı şifresi sıfırlandı: ${kullaniciAdi}`);
                return res.json({
                    success: true,
                    message: 'Şifre başarıyla sıfırlandı. Yeni şifrenizle giriş yapabilirsiniz.'
                });
            }
        );
    } catch (err) {
        console.error('Şifre sıfırlama hatası:', err);
        return res.status(500).json({ success: false, error: 'Şifre sıfırlanırken sunucu hatası oluştu.' });
    }
});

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

        if (!global.kullaniciVeritabani || typeof global.kullaniciVeritabani.findOne !== 'function') {
            return res.status(503).json({ success: false, error: 'Kullanıcı veritabanı tanımlı değil.' });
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

router.post('/kullanici-giris', (req, res) => {
    try {
        const ip = req.ip || req.socket?.remoteAddress || 'unknown';
        const simdi = Date.now();
        const deneme = girisDenemeleri.get(`user:${ip}`);

        if (deneme && deneme.kilitBitis > simdi) {
            return res.status(429).json({
                success: false,
                error: 'Çok fazla hatalı giriş denemesi. Lütfen daha sonra tekrar deneyin.'
            });
        }

        const kullaniciAdi = typeof req.body?.username === 'string' ? req.body.username.trim().toLowerCase() : '';
        const sifre = typeof req.body?.password === 'string' ? req.body.password : '';

        if (!kullaniciAdi || !sifre) {
            return res.status(400).json({ success: false, error: 'Kullanıcı adı ve şifre zorunludur.' });
        }

        if (!global.kullaniciVeritabani || typeof global.kullaniciVeritabani.findOne !== 'function') {
            return res.status(503).json({ success: false, error: 'Kullanıcı veritabanı tanımlı değil.' });
        }

        global.kullaniciVeritabani.findOne({ kullaniciAdi }, (err, user) => {
            if (err) {
                return res.status(500).json({ success: false, error: err.message });
            }
            if (!user || !sifreHashDogrula(sifre, user.sifreHash)) {
                const yeniSayac = (deneme?.sayac || 0) + 1;
                girisDenemeleri.set(`user:${ip}`, {
                    sayac: yeniSayac,
                    kilitBitis: yeniSayac >= 10 ? simdi + 15 * 60 * 1000 : 0
                });
                return res.status(401).json({ success: false, error: 'Kullanıcı adı veya şifre hatalı.' });
            }
            if (user.durum !== 'aktif') {
                return res.status(403).json({
                    success: false,
                    error: 'Giriş izniniz henüz admin tarafından verilmedi.'
                });
            }

            girisDenemeleri.delete(`user:${ip}`);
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
    if (!global.kullaniciVeritabani || typeof global.kullaniciVeritabani.find !== 'function') {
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
        if (!global.kullaniciVeritabani || typeof global.kullaniciVeritabani.findOne !== 'function') {
            return res.status(503).json({ success: false, error: 'Kullanıcı veritabanı tanımlı değil.' });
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
                } catch {}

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
    } catch {
        return res.status(500).json({ success: false, error: 'Kullanıcı eklenirken hata oluştu.' });
    }
});

router.post('/kullanici-onayla', (req, res) => {
    try {
        const rawId = typeof req.body?.id === 'string' ? req.body.id.trim() : '';
        const rawUser = typeof req.body?.kullaniciAdi === 'string'
            ? req.body.kullaniciAdi.trim().toLowerCase()
            : '';
        const durum = req.body?.durum === 'beklemede' || req.body?.durum === 'engelli'
            ? req.body.durum
            : 'aktif';

        const sorgu = rawId ? { _id: rawId } : rawUser ? { kullaniciAdi: rawUser } : null;
        if (!sorgu) {
            return res.status(400).json({ success: false, error: 'Kullanıcı ID veya kullanıcı adı gerekli.' });
        }
        if (!global.kullaniciVeritabani || typeof global.kullaniciVeritabani.update !== 'function') {
            return res.status(503).json({ success: false, error: 'Kullanıcı veritabanı tanımlı değil.' });
        }

        global.kullaniciVeritabani.update(
            sorgu,
            { $set: { durum, onayTarihi: new Date().toISOString(), onaylayan: req.adminUser } },
            {},
            (err, numAffected) => {
                if (err) return res.status(500).json({ success: false, error: err.message });
                if (numAffected === 0) return res.status(404).json({ success: false, error: 'Kullanıcı bulunamadı.' });
                guvenliLog('KULLANICI_ONAY', `Kullanıcı durumu '${durum}' yapıldı: ${rawId || rawUser}`);
                return res.json({ success: true, message: `Kullanıcı durumu '${durum}' olarak güncellendi.` });
            }
        );
    } catch (err) {
        console.error('kullanici-onayla hatası:', err);
        return res.status(500).json({ success: false, error: 'Sunucu hatası oluştu.' });
    }
});

router.post('/haber-ekle', async (req, res) => {
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const contentSnippet = typeof req.body?.contentSnippet === 'string' ? req.body.contentSnippet.trim() : '';
    const source =
        typeof req.body?.source === 'string' && req.body.source.trim()
            ? req.body.source.trim()
            : req.adminRol === 'kullanici'
                ? req.adminUser
                : 'MomoNews Özel';
    const category =
        typeof req.body?.category === 'string' && req.body.category.trim()
            ? req.body.category.trim()
            : 'Gündem';
    const imageUrl = typeof req.body?.imageUrl === 'string' ? req.body.imageUrl.trim() : '';
    const hamLink = typeof req.body?.link === 'string' ? req.body.link.trim() : '';

    if (!title) {
        return res.status(400).json({ success: false, error: 'Haber başlığı zorunludur.' });
    }

    if (!global.haberVeritabani || typeof global.haberVeritabani.insert !== 'function') {
        return res.status(503).json({ success: false, error: 'Haber veritabanı tanımlı değil.' });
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
        try {
            sifreliJsonaKaydet(kaydedilen);
        } catch (jsonErr) {
            console.error('Haber şifreli JSON kayıt hatası:', jsonErr.message);
        }

        const gorselDosya = base64GorselAyristir(imageUrl);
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
                    ...(!gorselDosya && imageUrl && imageUrl.startsWith('http')
                        ? { image: { url: imageUrl } }
                        : {}),
                    timestamp: kaydedilen.pubDate
                }
            ]
        };

        for (const url of webhookUrls) {
            try {
                await discordWebhookaHaberGonder(url, embedPayload, gorselDosya);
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
    if (!global.discordWebhookVeritabani || typeof global.discordWebhookVeritabani.find !== 'function') {
        return res.json({ success: true, webhooks: [] });
    }
    global.discordWebhookVeritabani.find({}, (err, docs) => {
        if (err) return res.status(500).json({ success: false, error: err.message });
        res.json({ success: true, webhooks: docs || [] });
    });
});

router.post('/webhook-ekle', (req, res) => {
    const isim = typeof req.body?.isim === 'string' ? req.body.isim.trim() : '';
    const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';

    if (!url || !isim) {
        return res.status(400).json({ success: false, error: 'İsim ve URL zorunludur.' });
    }
    if (!gecerliDiscordWebhookMu(url)) {
        return res.status(400).json({ success: false, error: 'Geçerli bir Discord webhook URL girin.' });
    }
    if (!global.discordWebhookVeritabani || typeof global.discordWebhookVeritabani.insert !== 'function') {
        return res.status(503).json({ success: false, error: 'Webhook veritabanı tanımlı değil.' });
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
    const id = typeof req.body?.id === 'string' ? req.body.id.trim() : '';
    const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    const sorgu = id ? { _id: id } : url ? { url } : null;
    if (!sorgu) return res.status(400).json({ success: false, error: 'ID veya URL gerekli.' });
    if (!global.discordWebhookVeritabani || typeof global.discordWebhookVeritabani.remove !== 'function') {
        return res.status(503).json({ success: false, error: 'Webhook veritabanı tanımlı değil.' });
    }

    global.discordWebhookVeritabani.remove(sorgu, {}, (err, numRemoved) => {
        if (err) return res.status(500).json({ success: false, error: err.message });
        if (numRemoved === 0) return res.status(404).json({ success: false, error: 'Webhook bulunamadı.' });
        guvenliLog('WEBHOOK', `Discord webhook silindi (${id || url})`);
        res.json({ success: true, message: 'Webhook silindi.' });
    });
});

router.post('/webhook-test-gonder', async (req, res) => {
    const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    if (!url || !gecerliDiscordWebhookMu(url)) {
        return res.status(400).json({ success: false, error: 'Geçerli bir Discord webhook URL gerekli.' });
    }

    try {
        await discordWebhookGonder(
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
            { timeout: 12000, maxRetry: 0 }
        );
        guvenliLog('WEBHOOK_TEST', 'Admin panelinden manuel test gönderildi.');
        res.json({ success: true, message: 'Test mesajı gönderildi!' });
    } catch (err) {
        res.status(500).json({ success: false, error: `Gönderilemedi: ${err.message}` });
    }
});

router.get('/ayarlar', (req, res) => {
    if (!global.rssKaynakVeritabani || typeof global.rssKaynakVeritabani.find !== 'function') {
        return res.json({
            success: true,
            bakimModu: Boolean(global.sistemBakimModunda),
            taramaDakika: global.rssDakikaAraligi || 3,
            kaynaklar: []
        });
    }
    global.rssKaynakVeritabani.find({}, (err, kaynaklar) => {
        if (err) return res.status(500).json({ success: false, error: err.message });
        res.json({
            success: true,
            bakimModu: Boolean(global.sistemBakimModunda),
            taramaDakika: global.rssDakikaAraligi || 3,
            kaynaklar: kaynaklar || []
        });
    });
});

router.get('/loglar', (req, res) => {
    if (!global.logVeritabani || typeof global.logVeritabani.find !== 'function') {
        return res.json({ success: true, loglar: [] });
    }
    global.logVeritabani.find({}).sort({ tarih: -1 }).limit(100).exec((err, loglar) => {
        if (err) return res.status(500).json({ success: false, error: err.message });
        res.json({ success: true, loglar: loglar || [] });
    });
});

router.post('/loglar-temizle', (req, res) => {
    if (!global.logVeritabani || typeof global.logVeritabani.remove !== 'function') {
        return res.json({ success: true, message: 'Loglar temizlendi.' });
    }
    global.logVeritabani.remove({}, { multi: true }, (err) => {
        if (err) return res.status(500).json({ success: false, error: err.message });
        guvenliLog('SISTEM', 'Sistem logları temizlendi.');
        res.json({ success: true, message: 'Loglar temizlendi.' });
    });
});

router.post('/guncelle', (req, res) => {
    const { bakimModu, taramaDakika, yeniKaynak, silinecekUrl } = req.body || {};
    if (typeof bakimModu === 'boolean') global.sistemBakimModunda = bakimModu;
    if (taramaDakika !== undefined) {
        const dakika = Number(taramaDakika);
        if (Number.isFinite(dakika) && dakika > 0) {
            global.rssDakikaAraligi = dakika;
            taramaZamanlayicisiniGuncelle(global.rssDakikaAraligi);
        }
    }

    const islemler = [];

    if (yeniKaynak && yeniKaynak.url && global.rssKaynakVeritabani && typeof global.rssKaynakVeritabani.insert === 'function') {
        const formatliKaynak = {
            ...yeniKaynak,
            url: String(yeniKaynak.url).trim(),
            aktif: typeof yeniKaynak.aktif === 'boolean' ? yeniKaynak.aktif : true
        };
        islemler.push(
            new Promise((resolve, reject) => {
                global.rssKaynakVeritabani.insert(formatliKaynak, (err) => (err ? reject(err) : resolve()));
            })
        );
    }

    if (silinecekUrl && global.rssKaynakVeritabani && typeof global.rssKaynakVeritabani.remove === 'function') {
        islemler.push(
            new Promise((resolve, reject) => {
                global.rssKaynakVeritabani.remove({ url: String(silinecekUrl).trim() }, {}, (err) => (err ? reject(err) : resolve()));
            })
        );
    }

    Promise.all(islemler)
        .then(() => res.json({ success: true, message: 'Güncellendi!' }))
        .catch((err) => res.status(500).json({ success: false, error: err.message || 'Güncelleme başarısız.' }));
});

router.post('/', async (req, res) => {
    if (req.body?.islem === 'rss-tetikle') {
        if (global.rssKaynakVeritabani && typeof global.rssKaynakVeritabani.find === 'function') {
            global.rssKaynakVeritabani.find({}, async (err, kaynaklar) => {
                if (!err && Array.isArray(kaynaklar) && kaynaklar.length > 0) {
                    try {
                        await haberleriCekVeKaydet(kaynaklar);
                    } catch (e) {
                        console.error('Manuel RSS tetik hatası:', e.message);
                    }
                }
            });
        }
        return res.json({ success: true, message: 'Tarama tetiklendi!' });
    }
    res.status(400).json({ success: false });
});

router.post('/telegram-ozel-mesaj', async (req, res) => {
    const baslik = typeof req.body?.baslik === 'string' ? req.body.baslik.trim() : '';
    const mesaj = typeof req.body?.mesaj === 'string' ? req.body.mesaj.trim() : '';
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
        const baslik = typeof req.body?.baslik === 'string' ? req.body.baslik.trim() : '';
        const mesaj = typeof req.body?.mesaj === 'string' ? req.body.mesaj.trim() : '';
        const webhookId = req.body?.webhookId;
        if (!mesaj) return res.status(400).json({ success: false, error: 'Mesaj boş olamaz.' });

        let hedefUrlLer = [];
        if (webhookId && webhookId !== 'hepsi' && global.discordWebhookVeritabani && typeof global.discordWebhookVeritabani.findOne === 'function') {
            let secilenHook = await new Promise((resolve) => {
                global.discordWebhookVeritabani.findOne({ _id: webhookId }, (err, doc) => resolve(err ? null : doc));
            });
            if (!secilenHook) {
                secilenHook = await new Promise((resolve) => {
                    global.discordWebhookVeritabani.findOne({ url: webhookId }, (err, doc) => resolve(err ? null : doc));
                });
            }
            if (secilenHook?.url && gecerliDiscordWebhookMu(secilenHook.url)) {
                hedefUrlLer.push(secilenHook.url);
            } else if (typeof webhookId === 'string' && gecerliDiscordWebhookMu(webhookId)) {
                hedefUrlLer.push(webhookId);
            } else {
                hedefUrlLer = await aktifWebhooksGetir();
            }
        } else {
            hedefUrlLer = await aktifWebhooksGetir();
        }

        if (hedefUrlLer.length === 0) return res.status(400).json({ success: false, error: 'Kayıtlı kanal bulunamadı.' });

        const embedPayload = {
            content: '📢 **MomoNews | Yönetici Özel Duyurusu**',
            embeds: [
                {
                    title: baslik || 'Özel Bildirim',
                    description: mesaj.slice(0, 1800),
                    color: 16776960,
                    timestamp: new Date().toISOString()
                }
            ]
        };

        let basarili = 0;
        for (const url of hedefUrlLer) {
            try {
                await discordWebhookGonder(url, embedPayload, { timeout: 12000, maxRetry: 1 });
                basarili++;
            } catch (err) {
                console.error('Özel mesaj webhook hatası:', err.message);
            }
        }

        guvenliLog('OZEL_MESAJ', `Özel duyuru ${basarili}/${hedefUrlLer.length} kanala gönderildi.`);
        res.json({ success: true, message: 'Özel mesaj iletildi!', delivered: basarili });
    } catch {
        res.status(500).json({ success: false, error: 'Sunucu hatası oluştu.' });
    }
});

module.exports = router;