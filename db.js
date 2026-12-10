// Lokalna baza danych IndexedDB dla całego pakietu Moje Biuro PWA

const DB_NAME = 'MojeBiuroPWADB';
const DB_VERSION = 2;

let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains('transactions')) {
        const s = db.createObjectStore('transactions', { keyPath: 'id', autoIncrement: true });
        s.createIndex('date', 'date', { unique: false });
      }
      if (!db.objectStoreNames.contains('inventory')) {
        const s = db.createObjectStore('inventory', { keyPath: 'id', autoIncrement: true });
        s.createIndex('year', 'year', { unique: false });
      }
      if (!db.objectStoreNames.contains('settings')) {
        db.createObjectStore('settings', { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains('visits')) {
        const s = db.createObjectStore('visits', { keyPath: 'id', autoIncrement: true });
        s.createIndex('date', 'date', { unique: false });
      }
      if (!db.objectStoreNames.contains('notes')) {
        db.createObjectStore('notes', { keyPath: 'id', autoIncrement: true });
      }
      if (!db.objectStoreNames.contains('valuation_items')) {
        const s = db.createObjectStore('valuation_items', { keyPath: 'id', autoIncrement: true });
        s.createIndex('position', 'position', { unique: false });
      }
      if (!db.objectStoreNames.contains('valuation_archive')) {
        db.createObjectStore('valuation_archive', { keyPath: 'id', autoIncrement: true });
      }
    };

    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      db.onclose = () => {
        dbPromise = null;
      };
      resolve(db);
    };

    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });

  return dbPromise;
}

async function withStore(storeName, mode, callback) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    let result;
    try {
      result = callback(store);
    } catch (err) {
      reject(err);
      return;
    }
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.abortError || tx.error);
  });
}

function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function iterateCursor(indexOrStore, range, onItem) {
  return new Promise((resolve, reject) => {
    const req = indexOrStore.openCursor(range);
    req.onsuccess = (e) => {
      const cursor = e.target.result;
      if (!cursor) {
        resolve();
        return;
      }
      onItem(cursor.value, cursor);
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });
}

export const DB = {
  // === USTAWIENIA ===
  async getSetting(key, defaultValue = null) {
    const db = await openDB();
    const tx = db.transaction('settings', 'readonly');
    const row = await reqToPromise(tx.objectStore('settings').get(key));
    return row ? row.value : defaultValue;
  },

  async saveSetting(key, value) {
    return withStore('settings', 'readwrite', (store) => {
      store.put({ key, value: String(value) });
    });
  },

  // === TRANSAKCJE (DZIENNIK PRAC) ===
  async getAllTransactions() {
    const db = await openDB();
    const tx = db.transaction('transactions', 'readonly');
    return reqToPromise(tx.objectStore('transactions').getAll());
  },

  async getTransactionsInRange(startDate, endDate) {
    const db = await openDB();
    const tx = db.transaction('transactions', 'readonly');
    const idx = tx.objectStore('transactions').index('date');
    const range = IDBKeyRange.bound(startDate, endDate);
    return reqToPromise(idx.getAll(range));
  },

  async getEntriesForDate(dateStr) {
    const db = await openDB();
    const tx = db.transaction('transactions', 'readonly');
    const idx = tx.objectStore('transactions').index('date');
    const rows = await reqToPromise(idx.getAll(dateStr));
    return rows.sort((a, b) => a.id - b.id);
  },

  async addEntry(entry) {
    const addrLower = (entry.address || '').toLowerCase();
    const category = addrLower.includes('zus') ? 'zus' : 'inne';
    const record = {
      created_at: new Date().toISOString(),
      date: entry.date,
      address: entry.address || '',
      revenue: Number(entry.revenue) || 0,
      cost: Number(entry.cost) || 0,
      description_html: entry.description_html || '',
      category
    };
    const db = await openDB();
    const tx = db.transaction('transactions', 'readwrite');
    return reqToPromise(tx.objectStore('transactions').add(record));
  },

  async updateEntry(id, entry) {
    const addrLower = (entry.address || '').toLowerCase();
    const category = addrLower.includes('zus') ? 'zus' : 'inne';
    const db = await openDB();
    const tx = db.transaction('transactions', 'readwrite');
    const store = tx.objectStore('transactions');
    const existing = await reqToPromise(store.get(Number(id)));
    if (!existing) return;
    const updated = {
      ...existing,
      date: entry.date,
      address: entry.address || '',
      revenue: Number(entry.revenue) || 0,
      cost: Number(entry.cost) || 0,
      description_html: entry.description_html || '',
      category
    };
    return reqToPromise(store.put(updated));
  },

  async deleteEntry(id) {
    return withStore('transactions', 'readwrite', (store) => {
      store.delete(Number(id));
    });
  },

  async searchByAddress(query, limit = 500) {
    const q = (query || '').trim().toLowerCase();
    if (!q) return [];

    const db = await openDB();
    const tx = db.transaction('transactions', 'readonly');
    const store = tx.objectStore('transactions');
    const matches = [];

    // Przejście od końca po kluczu głównym pozwala szybciej znaleźć najnowsze wpisy
    await new Promise((resolve, reject) => {
      const req = store.openCursor(null, 'prev');
      req.onsuccess = (e) => {
        const cursor = e.target.result;
        if (!cursor) {
          resolve();
          return;
        }
        const r = cursor.value;
        const addrMatch = (r.address || '').toLowerCase().includes(q);
        const descMatch = !addrMatch && (r.description_html || '').toLowerCase().includes(q);
        if (addrMatch || descMatch) {
          matches.push(r);
          if (matches.length >= limit) {
            resolve();
            return;
          }
        }
        cursor.continue();
      };
      req.onerror = () => reject(req.error);
    });

    return matches.sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
  },

  async getMonthlyTotals(yearMonth) {
    if (!yearMonth) return { revenue: 0, cost: 0 };
    const db = await openDB();
    const tx = db.transaction('transactions', 'readonly');
    const idx = tx.objectStore('transactions').index('date');
    const range = IDBKeyRange.bound(`${yearMonth}-00`, `${yearMonth}-99`);

    let rev = 0;
    let cost = 0;
    await iterateCursor(idx, range, (r) => {
      rev += Number(r.revenue) || 0;
      cost += Number(r.cost) || 0;
    });
    return { revenue: rev, cost };
  },

  async getYearlyReport(year) {
    const yStr = String(year);
    const db = await openDB();
    const tx = db.transaction('transactions', 'readonly');
    const idx = tx.objectStore('transactions').index('date');
    const range = IDBKeyRange.bound(`${yStr}-00-00`, `${yStr}-99-99`);

    const monthlyInc = new Array(12).fill(0);
    const monthlyCst = new Array(12).fill(0);

    await iterateCursor(idx, range, (r) => {
      if (!r.date || r.date.length < 7) return;
      const monthIdx = parseInt(r.date.slice(5, 7), 10) - 1;
      if (monthIdx >= 0 && monthIdx < 12) {
        monthlyInc[monthIdx] += Number(r.revenue) || 0;
        monthlyCst[monthIdx] += Number(r.cost) || 0;
      }
    });

    const report = [];
    for (let m = 0; m < 12; m++) {
      const monthLabel = `${yStr}-${String(m + 1).padStart(2, '0')}`;
      const revenue = monthlyInc[m];
      const cost = monthlyCst[m];
      report.push({ month: monthLabel, revenue, cost, profit: revenue - cost });
    }
    return report;
  },

  async getEventTypesByDate(rangePrefix = null) {
    const db = await openDB();
    const tx = db.transaction('transactions', 'readonly');
    const idx = tx.objectStore('transactions').index('date');

    let range = null;
    if (rangePrefix && /^\d{4}-\d{2}$/.test(rangePrefix)) {
      range = IDBKeyRange.bound(`${rangePrefix}-00`, `${rangePrefix}-99`);
    } else if (rangePrefix && /^\d{4}$/.test(rangePrefix)) {
      range = IDBKeyRange.bound(`${rangePrefix}-00-00`, `${rangePrefix}-99-99`);
    }

    const map = {};
    await iterateCursor(idx, range, (r) => {
      if (!r.date) return;
      if (!map[r.date]) map[r.date] = new Set();
      const addr = (r.address || '').toLowerCase();
      if (addr.includes('zus')) map[r.date].add('zus');
      if ((Number(r.revenue) || 0) > 0) map[r.date].add('przychod');
      if ((Number(r.cost) || 0) > 0) map[r.date].add('koszt');
      if (map[r.date].size === 0) map[r.date].add('inne');
    });
    return map;
  },

  async getAllDescriptionsForMonth(yearMonth) {
    if (!yearMonth) return [];
    const db = await openDB();
    const tx = db.transaction('transactions', 'readonly');
    const idx = tx.objectStore('transactions').index('date');
    const range = IDBKeyRange.bound(`${yearMonth}-00`, `${yearMonth}-99`);

    const descriptions = [];
    await iterateCursor(idx, range, (r) => {
      if (r.description_html) descriptions.push(r.description_html);
    });
    return descriptions;
  },

  async getDescriptionsForYear(year) {
    const yStr = String(year);
    const db = await openDB();
    const tx = db.transaction('transactions', 'readonly');
    const idx = tx.objectStore('transactions').index('date');
    const range = IDBKeyRange.bound(`${yStr}-00-00`, `${yStr}-99-99`);

    const descriptions = [];
    await iterateCursor(idx, range, (r) => {
      if (r.description_html) descriptions.push(r.description_html);
    });
    return descriptions;
  },

  // === WIZYTY (KALENDARZ) ===
  async getAllVisits() {
    const db = await openDB();
    const tx = db.transaction('visits', 'readonly');
    const rows = await reqToPromise(tx.objectStore('visits').getAll());
    return rows.sort((a, b) => ((a.date || '') + (a.time || '00:00')).localeCompare((b.date || '') + (b.time || '00:00')));
  },

  async addVisit(visit) {
    const record = {
      created_at: new Date().toISOString(),
      type: visit.type || 'sluzbowy',
      date: visit.date,
      all_day: Boolean(visit.all_day),
      time: visit.all_day ? '' : (visit.time || ''),
      client: visit.client || 'Brak numeru',
      address: visit.address || '',
      description: visit.description || ''
    };
    const db = await openDB();
    const tx = db.transaction('visits', 'readwrite');
    return reqToPromise(tx.objectStore('visits').add(record));
  },

  async updateVisit(id, visit) {
    const db = await openDB();
    const tx = db.transaction('visits', 'readwrite');
    const store = tx.objectStore('visits');
    const existing = await reqToPromise(store.get(Number(id)));
    if (!existing) return;
    const updated = {
      ...existing,
      type: visit.type || 'sluzbowy',
      date: visit.date,
      all_day: Boolean(visit.all_day),
      time: visit.all_day ? '' : (visit.time || ''),
      client: visit.client || 'Brak numeru',
      address: visit.address || '',
      description: visit.description || ''
    };
    return reqToPromise(store.put(updated));
  },

  async deleteVisit(id) {
    return withStore('visits', 'readwrite', (store) => {
      store.delete(Number(id));
    });
  },

  // === NOTATKI ===
  async getAllNotes() {
    const db = await openDB();
    const tx = db.transaction('notes', 'readonly');
    const rows = await reqToPromise(tx.objectStore('notes').getAll());
    return rows.sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || b.id - a.id);
  },

  async addNote(note) {
    const existing = await this.getAllNotes();
    const record = {
      created_at: note.created_at || new Date().toISOString(),
      order: 0,
      title: note.title || 'Bez tytułu',
      content: note.content || '',
      urgent: Boolean(note.urgent),
      photos: Array.isArray(note.photos) ? note.photos : []
    };
    const db = await openDB();
    const tx = db.transaction('notes', 'readwrite');
    const store = tx.objectStore('notes');
    const newId = await reqToPromise(store.add(record));
    existing.forEach((n, idx) => {
      n.order = idx + 1;
      store.put(n);
    });
    return newId;
  },

  async updateNote(id, note) {
    const db = await openDB();
    const tx = db.transaction('notes', 'readwrite');
    const store = tx.objectStore('notes');
    const existing = await reqToPromise(store.get(Number(id)));
    if (!existing) return;
    const updated = {
      ...existing,
      title: note.title || 'Bez tytułu',
      content: note.content || '',
      urgent: Boolean(note.urgent),
      photos: note.photos !== undefined ? note.photos : (existing.photos || [])
    };
    return reqToPromise(store.put(updated));
  },

  async deleteNote(id) {
    return withStore('notes', 'readwrite', (store) => {
      store.delete(Number(id));
    });
  },

  // === INWENTARZ (REMANENT) ===
  async getInventoryItems(year) {
    const db = await openDB();
    const tx = db.transaction('inventory', 'readonly');
    const idx = tx.objectStore('inventory').index('year');
    const rows = await reqToPromise(idx.getAll(Number(year)));
    return rows.sort((a, b) => (a.lp || 0) - (b.lp || 0) || a.id - b.id);
  },

  async addInventoryItem(item) {
    const price = Number(item.purchase_price) || 0;
    const qty = Number(item.quantity) || 0;
    const actual = Number(item.actual_quantity) || 0;
    const record = {
      created_at: new Date().toISOString(),
      year: Number(item.year),
      lp: Number(item.lp) || 1,
      name: item.name || '',
      unit: item.unit || 'szt.',
      purchase_price: price,
      quantity: qty,
      actual_quantity: actual,
      value: price * qty,
      image_data: item.image_data || ''
    };
    const db = await openDB();
    const tx = db.transaction('inventory', 'readwrite');
    return reqToPromise(tx.objectStore('inventory').add(record));
  },

  async updateInventoryItem(id, item) {
    const db = await openDB();
    const tx = db.transaction('inventory', 'readwrite');
    const store = tx.objectStore('inventory');
    const existing = await reqToPromise(store.get(Number(id)));
    if (!existing) return;
    const price = Number(item.purchase_price) || 0;
    const qty = Number(item.quantity) || 0;
    const actual = Number(item.actual_quantity) || 0;
    const updated = {
      ...existing,
      name: item.name || '',
      unit: item.unit || 'szt.',
      purchase_price: price,
      quantity: qty,
      actual_quantity: actual,
      value: price * qty,
      image_data: item.image_data !== undefined ? item.image_data : existing.image_data
    };
    return reqToPromise(store.put(updated));
  },

  async deleteInventoryItem(id) {
    return withStore('inventory', 'readwrite', (store) => {
      store.delete(Number(id));
    });
  },

  async updateInventoryLps(orderedIds) {
    const db = await openDB();
    const tx = db.transaction('inventory', 'readwrite');
    const store = tx.objectStore('inventory');
    for (let i = 0; i < orderedIds.length; i++) {
      const item = await reqToPromise(store.get(Number(orderedIds[i])));
      if (item) {
        item.lp = i + 1;
        store.put(item);
      }
    }
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },

  // === WYCENY (KREATOR I ARCHIWUM) ===
  async getValuationItems() {
    const db = await openDB();
    const tx = db.transaction('valuation_items', 'readonly');
    const rows = await reqToPromise(tx.objectStore('valuation_items').getAll());
    return rows.sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || a.id - b.id);
  },

  async addValuationItem(item) {
    const purchase = Number(item.purchase_price) || 0;
    const margin = Number(item.margin) || 0;
    const sale = Number(item.sale_price) || 0;
    const qty = Number(item.quantity) || 0;
    const total = sale * qty;
    const record = {
      created_at: new Date().toISOString(),
      position: Number(item.position) || 0,
      name: item.name || '',
      purchase_price: purchase,
      margin: margin,
      sale_price: sale,
      quantity: qty,
      total_value: total,
      notes: item.notes || ''
    };
    const db = await openDB();
    const tx = db.transaction('valuation_items', 'readwrite');
    return reqToPromise(tx.objectStore('valuation_items').add(record));
  },

  async updateValuationItem(id, item) {
    const db = await openDB();
    const tx = db.transaction('valuation_items', 'readwrite');
    const store = tx.objectStore('valuation_items');
    const existing = await reqToPromise(store.get(Number(id)));
    if (!existing) return;
    const purchase = Number(item.purchase_price) || 0;
    const margin = Number(item.margin) || 0;
    const sale = Number(item.sale_price) || 0;
    const qty = Number(item.quantity) || 0;
    const updated = {
      ...existing,
      name: item.name || '',
      purchase_price: purchase,
      margin: margin,
      sale_price: sale,
      quantity: qty,
      total_value: sale * qty,
      notes: item.notes || ''
    };
    return reqToPromise(store.put(updated));
  },

  async deleteValuationItem(id) {
    return withStore('valuation_items', 'readwrite', (store) => {
      store.delete(Number(id));
    });
  },

  async clearValuationItems() {
    return withStore('valuation_items', 'readwrite', (store) => {
      store.clear();
    });
  },

  async updateValuationPositions(orderedIds) {
    const db = await openDB();
    const tx = db.transaction('valuation_items', 'readwrite');
    const store = tx.objectStore('valuation_items');
    for (let i = 0; i < orderedIds.length; i++) {
      const item = await reqToPromise(store.get(Number(orderedIds[i])));
      if (item) {
        item.position = i;
        store.put(item);
      }
    }
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },

  async getValuationArchive() {
    const db = await openDB();
    const tx = db.transaction('valuation_archive', 'readonly');
    const rows = await reqToPromise(tx.objectStore('valuation_archive').getAll());
    return rows.sort((a, b) => b.id - a.id);
  },

  async saveValuationToArchive(clientAddress, items, totalValue) {
    const record = {
      created_at: new Date().toISOString(),
      archive_date: new Date().toISOString().slice(0, 10),
      client_address: clientAddress || '',
      items: Array.isArray(items) ? items : [],
      total_value: Number(totalValue) || 0
    };
    const db = await openDB();
    const tx = db.transaction('valuation_archive', 'readwrite');
    return reqToPromise(tx.objectStore('valuation_archive').add(record));
  },

  async updateValuationInArchive(id, clientAddress, items, totalValue) {
    const db = await openDB();
    const tx = db.transaction('valuation_archive', 'readwrite');
    const store = tx.objectStore('valuation_archive');
    const existing = await reqToPromise(store.get(Number(id)));
    if (!existing) return;
    const updated = {
      ...existing,
      updated_at: new Date().toISOString(),
      client_address: clientAddress || '',
      items: Array.isArray(items) ? items : [],
      total_value: Number(totalValue) || 0
    };
    return reqToPromise(store.put(updated));
  },

  async deleteFromValuationArchive(id) {
    return withStore('valuation_archive', 'readwrite', (store) => {
      store.delete(Number(id));
    });
  },

  // === PEŁNY EKSPORT / IMPORT DO KOPII ZAPASOWEJ ===
  async exportFullSnapshot() {
    const db = await openDB();
    const readAll = (storeName) => reqToPromise(db.transaction(storeName, 'readonly').objectStore(storeName).getAll());
    const [transactions, inventory, settings, visits, notes, valuation_items, valuation_archive] = await Promise.all([
      readAll('transactions'),
      readAll('inventory'),
      readAll('settings'),
      readAll('visits'),
      readAll('notes'),
      readAll('valuation_items'),
      readAll('valuation_archive')
    ]);
    return {
      app: 'Moje Biuro PWA',
      schema_version: 2,
      exported_at: new Date().toISOString(),
      transactions,
      inventory,
      settings,
      visits,
      notes,
      valuation_items,
      valuation_archive
    };
  },

  async restoreFullSnapshot(snapshot) {
    if (!snapshot || !Array.isArray(snapshot.transactions) || !Array.isArray(snapshot.inventory)) {
      throw new Error('Plik kopii nie zawiera poprawnych tabel.');
    }
    const db = await openDB();
    const stores = ['transactions', 'inventory', 'settings', 'visits', 'notes', 'valuation_items', 'valuation_archive'];
    const tx = db.transaction(stores, 'readwrite');

    for (const sName of stores) {
      const store = tx.objectStore(sName);
      store.clear();
      const rows = snapshot[sName];
      if (Array.isArray(rows)) {
        for (const row of rows) {
          store.put(row);
        }
      }
    }

    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
};
