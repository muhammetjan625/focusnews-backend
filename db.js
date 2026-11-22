const path = require('path');
const fs = require('fs');
const Datastore = require('nedb');

// Render Disk / Railway Volume veya yerel dizin desteği
const dataDir = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : __dirname;

if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
}

const dbOlustur = (dosyaAdi) => {
    return new Datastore({
        filename: path.join(dataDir, dosyaAdi),
        autoload: true
    });
};

// NeDB Veritabanları
global.haberVeritabani = dbOlustur('haberler.db');
global.rssKaynakVeritabani = dbOlustur('rss_kaynaklar.db');
global.logVeritabani = dbOlustur('sistem_loglari.db');
global.discordWebhookVeritabani = dbOlustur('discord_webhooks.db');

// Benzersiz (unique) indeksler
const indeksOlustur = (db, fieldName) => {
    db.ensureIndex({ fieldName, unique: true }, (err) => {
        if (err) {
            console.error(`[NeDB İndeks Hatası - ${fieldName}]:`, err.message);
        }
    });
};

indeksOlustur(global.haberVeritabani, 'link');
indeksOlustur(global.rssKaynakVeritabani, 'url');
indeksOlustur(global.discordWebhookVeritabani, 'url');

// Varsayılan RSS Kaynakları
const varsayilanKaynaklar = [
    { url: 'https://www.aa.com.tr/tr/rss/default?cat=guncel', source: 'Anadolu Ajansi', category: 'Gundem' },
    { url: 'https://www.trthaber.com/sondakika_articles.rss', source: 'TRT Haber', category: 'Gundem' },
    { url: 'https://www.haberturk.com/rss', source: 'Haberturk', category: 'Gundem' },
    { url: 'https://www.aa.com.tr/tr/rss/default?cat=dunya', source: 'Anadolu Ajansi', category: 'Dunya' },
    { url: 'https://www.trthaber.com/dunya_articles.rss', source: 'TRT Haber', category: 'Dunya' },
    { url: 'https://www.haberturk.com/rss/dunya.xml', source: 'Haberturk', category: 'Dunya' },
    { url: 'https://www.haberturk.com/rss/magazin.xml', source: 'Haberturk', category: 'Magazin' },
    { url: 'https://www.trthaber.com/yasam_articles.rss', source: 'TRT Haber', category: 'Magazin' },
    { url: 'https://www.aa.com.tr/tr/rss/default?cat=ekonomi', source: 'Anadolu Ajansi', category: 'Ekonomi' },
    { url: 'https://www.trthaber.com/ekonomi_articles.rss', source: 'TRT Haber', category: 'Ekonomi' },
    { url: 'https://www.haberturk.com/rss/ekonomi.xml', source: 'Haberturk', category: 'Ekonomi' },
    { url: 'https://www.trthaber.com/bilim_teknoloji_articles.rss', source: 'TRT Haber', category: 'Teknoloji' },
    { url: 'https://techcrunch.com/feed/', source: 'TechCrunch', category: 'Teknoloji' },
    { url: 'https://www.aa.com.tr/tr/rss/default?cat=spor', source: 'Anadolu Ajansi', category: 'Spor' },
    { url: 'https://www.trthaber.com/spor_articles.rss', source: 'TRT Haber', category: 'Spor' },
    { url: 'https://www.haberturk.com/rss/spor.xml', source: 'Haberturk', category: 'Spor' }
];

module.exports = { varsayilanKaynaklar, dataDir };