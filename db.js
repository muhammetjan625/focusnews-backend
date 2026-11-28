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
global.discordWebhookVeritabani = dbOlustur('webhooks.db');
global.kullaniciVeritabani = dbOlustur('kullanicilar.db');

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
indeksOlustur(global.kullaniciVeritabani, 'kullaniciAdi');

// Güncel ve Aktif RSS Kaynakları
const varsayilanKaynaklar = [
    // Gündem
    { url: 'https://www.aa.com.tr/tr/rss/default?cat=guncel', source: 'Anadolu Ajansi', category: 'Gundem' },
    { url: 'https://www.trthaber.com/sondakika_articles.rss', source: 'TRT Haber', category: 'Gundem' },
    { url: 'https://www.ntv.com.tr/gundem.rss', source: 'NTV', category: 'Gundem' },

    // Dünya
    { url: 'https://www.aa.com.tr/tr/rss/default?cat=dunya', source: 'Anadolu Ajansi', category: 'Dunya' },
    { url: 'https://www.trthaber.com/dunya_articles.rss', source: 'TRT Haber', category: 'Dunya' },
    { url: 'https://feeds.bbci.co.uk/news/world/rss.xml', source: 'BBC News', category: 'Dunya' },
    { url: 'https://www.theguardian.com/world/rss', source: 'The Guardian', category: 'Dunya' },

    // Ekonomi
    { url: 'https://www.aa.com.tr/tr/rss/default?cat=ekonomi', source: 'Anadolu Ajansi', category: 'Ekonomi' },
    { url: 'https://www.trthaber.com/ekonomi_articles.rss', source: 'TRT Haber', category: 'Ekonomi' },
    { url: 'https://www.ntv.com.tr/ekonomi.rss', source: 'NTV', category: 'Ekonomi' },
    { url: 'https://feeds.bbci.co.uk/news/business/rss.xml', source: 'BBC Business', category: 'Ekonomi' },

    // Teknoloji
    { url: 'https://www.trthaber.com/bilim_teknoloji_articles.rss', source: 'TRT Haber', category: 'Teknoloji' },
    { url: 'https://techcrunch.com/feed/', source: 'TechCrunch', category: 'Teknoloji' },
    { url: 'https://www.theverge.com/rss/index.xml', source: 'The Verge', category: 'Teknoloji' },
    { url: 'https://feeds.arstechnica.com/arstechnica/index', source: 'Ars Technica', category: 'Teknoloji' },
    { url: 'https://feeds.bbci.co.uk/news/technology/rss.xml', source: 'BBC Tech', category: 'Teknoloji' },

    // Spor
    { url: 'https://www.aa.com.tr/tr/rss/default?cat=spor', source: 'Anadolu Ajansi', category: 'Spor' },
    { url: 'https://www.trthaber.com/spor_articles.rss', source: 'TRT Haber', category: 'Spor' },

    // Magazin / Yaşam
    { url: 'https://www.haberturk.com/rss/manset.xml', source: 'Haberturk', category: 'Magazin' },
    { url: 'https://www.trthaber.com/manset_articles.rss', source: 'TRT Haber', category: 'Magazin' }
];

module.exports = { varsayilanKaynaklar, dataDir };