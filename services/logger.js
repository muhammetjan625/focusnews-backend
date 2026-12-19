function sistemLogKaydet(tip, mesaj, detay = {}) {
    const logKaydi = { tip, mesaj, detay, tarih: new Date().toISOString() };
    const db = global.logVeritabani;

    if (db && typeof db.insert === 'function') {
        try {
            db.insert(logKaydi, (err) => {
                if (err) console.error('[LOG DB HATASI]:', err.message);
            });
        } catch (err) {
            console.error('[LOG INSERT HATASI]:', err.message);
        }
    }

    console.log(`[LOG - ${tip}]: ${mesaj}`);
}

module.exports = { sistemLogKaydet };