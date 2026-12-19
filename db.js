// Lokalna baza danych IndexedDB dla całego pakietu Moje Biuro PWA

const DB_NAME = 'MojeBiuroPWADB';
const DB_VERSION = 4;

let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      const upgradeTx = e.target.transaction;
      // Tworzy brakujące tabele ORAZ brakujące indeksy w już istniejących tabelach,
      // więc dodanie indeksu w przyszłości wymaga tylko podbicia DB_VERSION.
      const ensureStore = (name, options, indexes = []) => {
        const store = db.objectStoreNames.contains(name)
          ? upgradeTx.objectStore(name)
          : db.createObjectStore(name, options);
        for (const [indexName, keyPath] of indexes) {
          if (!store.indexNames.contains(indexName)) store.createIndex(indexName, keyPath, { unique: false });
        }
      };
      const auto = { keyPath: 'id', autoIncrement: true };
      ensureStore('transactions', auto, [['date', 'date']]);
      ensureStore('inventory', auto, [['year', 'year']]);
      ensureStore('fixed_assets', auto, [['lp', 'lp']]);
      ensureStore('settings', { keyPath: 'key' });
      ensureStore('visits', auto, [['date', 'date']]);
      ensureStore('notes', auto);
      ensureStore('valuation_items', auto, [['position', 'position']]);
      ensureStore('valuation_archive', auto);
      ensureStore('day_checklists', { keyPath: 'date' });
    };

    req.onblocked = () => {
      console.warn('Aktualizacja bazy czeka na zamknięcie innych kart z tą aplikacją.');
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
    let requestResult = Promise.resolve(undefined);
    try {
      result = callback(store);
      if (typeof IDBRequest !== 'undefined' && result instanceof IDBRequest) {
        requestResult = reqToPromise(result);
      }
    } catch (err) {
      try { tx.abort(); } catch (_) {}
      reject(err);
      return;
    }
    tx.oncomplete = async () => {
      try {
        const value = await requestResult;
        if (mode === 'readwrite' && storeName !== 'settings') {
          try {
            await DB.markDirty();
          } catch (e) {
            console.warn('Nie udało się zaktualizować licznika zmian:', e);
          }
        }
        resolve(value);
      } catch (err) {
        reject(err);
      }
    };
    tx.onerror = () => reject(tx.error || new Error('Błąd transakcji IndexedDB.'));
    tx.onabort = () => reject(tx.error || new Error('Transakcja IndexedDB została przerwana.'));
  });
}

function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Błąd transakcji IndexedDB.'));
    tx.onabort = () => reject(tx.error || new Error('Transakcja IndexedDB została przerwana (np. brak miejsca w przeglądarce).'));
  });
}

// Odczyt i zapis licznika rewizji w JEDNEJ transakcji (bez gubienia przyrostów przy równoległych zapisach).
async function updateRevision(compute) {
  const db = await openDB();
  const tx = db.transaction('settings', 'readwrite');
  const store = tx.objectStore('settings');
  const row = await reqToPromise(store.get('local_revision'));
  const current = Number(row && row.value) || 0;
  store.put({ key: 'local_revision', value: compute(current) });
  await txDone(tx);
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
  // === USTAWIENIA I REWIZJE ===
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

 

  async saveRawSetting(key, value) {
    return withStore('settings', 'readwrite', (store) => {
      store.put({ key, value });
    });
  },

  async markDirty() {
    await updateRevision((cur) => cur + 1);
  },

  async commitRevision(rev) {
    await updateRevision((cur) => Math.max(cur, Number(rev) || 0));
  },

  // === TRANSAKCJE (DZIENNIK PRAC) ===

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
      photos: Array.isArray(entry.photos) ? entry.photos : [],
      category
    };
    return withStore('transactions', 'readwrite', (store) => store.add(record));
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
      photos: Array.isArray(entry.photos) ? entry.photos : (Array.isArray(existing.photos) ? existing.photos : []),
      category
    };
    const putReq = store.put(updated);
    await txDone(tx);
    await this.markDirty();
    return putReq.result;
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

  async getTransactionsForMonth(yearMonth) {
    if (!yearMonth) return [];
    const db = await openDB();
    const tx = db.transaction('transactions', 'readonly');
    const idx = tx.objectStore('transactions').index('date');
    const range = IDBKeyRange.bound(`${yearMonth}-00`, `${yearMonth}-99`);
    const rows = [];
    await iterateCursor(idx, range, (r) => {
      if (!/^RAPORT (?:MIESIĘCZNY|ROCZNY):/i.test(String(r.address || ''))) rows.push(r);
    });
    return rows;
  },

  async getTransactionsForYear(year) {
    const yStr = String(year);
    const db = await openDB();
    const tx = db.transaction('transactions', 'readonly');
    const idx = tx.objectStore('transactions').index('date');
    const range = IDBKeyRange.bound(`${yStr}-00-00`, `${yStr}-99-99`);
    const rows = [];
    await iterateCursor(idx, range, (r) => {
      if (!/^RAPORT (?:MIESIĘCZNY|ROCZNY):/i.test(String(r.address || ''))) rows.push(r);
    });
    return rows;
  },

  async getAllDescriptionsForMonth(yearMonth) {
    if (!yearMonth) return [];
    const db = await openDB();
    const tx = db.transaction('transactions', 'readonly');
    const idx = tx.objectStore('transactions').index('date');
    const range = IDBKeyRange.bound(`${yearMonth}-00`, `${yearMonth}-99`);

    const descriptions = [];
    await iterateCursor(idx, range, (r) => {
      if (r.description_html && !/^RAPORT (?:MIESIĘCZNY|ROCZNY):/i.test(String(r.address || ''))) {
        descriptions.push(r.description_html);
      }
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
      if (r.description_html && !/^RAPORT (?:MIESIĘCZNY|ROCZNY):/i.test(String(r.address || ''))) {
        descriptions.push(r.description_html);
      }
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
    return withStore('visits', 'readwrite', (store) => store.add(record));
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
    const putReq = store.put(updated);
    await txDone(tx);
    await this.markDirty();
    return putReq.result;
  },

  async deleteVisit(id) {
    return withStore('visits', 'readwrite', (store) => {
      store.delete(Number(id));
    });
  },

  // === CHECKLISTY DNIA ===
  async getAllDayChecklists() {
    const db = await openDB();
    const tx = db.transaction('day_checklists', 'readonly');
    return reqToPromise(tx.objectStore('day_checklists').getAll());
  },

  async getDayChecklist(date) {
    const db = await openDB();
    const tx = db.transaction('day_checklists', 'readonly');
    return reqToPromise(tx.objectStore('day_checklists').get(String(date)));
  },

  async saveDayChecklist(date, items) {
    const cleanItems = (Array.isArray(items) ? items : [])
      .map((item, index) => ({
        id: item.id || `task-${Date.now()}-${index}`,
        text: String(item.text || '').trim(),
        done: Boolean(item.done),
        order: index
      }))
      .filter((item) => item.text);
    if (!cleanItems.length) {
      const db = await openDB();
      const tx = db.transaction('day_checklists', 'readwrite');
      tx.objectStore('day_checklists').delete(String(date));
      await txDone(tx);
      await this.markDirty();
      return;
    }
    const record = { date: String(date), items: cleanItems, updated_at: new Date().toISOString() };
    return withStore('day_checklists', 'readwrite', (store) => store.put(record));
  },

  async deleteDayChecklist(date) {
    return withStore('day_checklists', 'readwrite', (store) => store.delete(String(date)));
  },

  // === NOTATKI ===
  async getAllNotes() {
    const db = await openDB();
    const tx = db.transaction('notes', 'readonly');
    const rows = await reqToPromise(tx.objectStore('notes').getAll());
    return rows.sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || b.id - a.id);
  },

  async addNote(note) {
    const record = {
      created_at: note.created_at || new Date().toISOString(),
      order: 0,
      title: note.title || 'Bez tytułu',
      category: String(note.category || 'Ogólne').trim() || 'Ogólne',
      pinned: Boolean(note.pinned),
      content: note.content || '',
      urgent: Boolean(note.urgent),
      photos: Array.isArray(note.photos) ? note.photos : [],
      checklist: Array.isArray(note.checklist) ? note.checklist.map((item, index) => ({ id: item.id || `note-task-${Date.now()}-${index}`, text: String(item.text || '').trim(), done: Boolean(item.done), order: index })).filter((item) => item.text) : []
    };
    // Odczyt istniejących notatek, dodanie nowej i przenumerowanie `order` w jednej transakcji.
    const db = await openDB();
    const tx = db.transaction('notes', 'readwrite');
    const store = tx.objectStore('notes');
    const existing = await reqToPromise(store.getAll());
    existing.sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || b.id - a.id);
    const addReq = store.add(record);
    existing.forEach((n, idx) => {
      n.order = idx + 1;
      store.put(n);
    });
    await txDone(tx);
    await this.markDirty();
    return addReq.result;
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
      category: note.category !== undefined ? (String(note.category || '').trim() || 'Ogólne') : (existing.category || 'Ogólne'),
      pinned: note.pinned !== undefined ? Boolean(note.pinned) : Boolean(existing.pinned),
      content: note.content || '',
      urgent: Boolean(note.urgent),
      photos: note.photos !== undefined ? note.photos : (existing.photos || []),
      checklist: note.checklist !== undefined ? (Array.isArray(note.checklist) ? note.checklist.map((item, index) => ({ id: item.id || `note-task-${Date.now()}-${index}`, text: String(item.text || '').trim(), done: Boolean(item.done), order: index })).filter((item) => item.text) : []) : (existing.checklist || [])
    };
    const putReq = store.put(updated);
    await txDone(tx);
    await this.markDirty();
    return putReq.result;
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
    return withStore('inventory', 'readwrite', (store) => store.add(record));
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
    const putReq = store.put(updated);
    await txDone(tx);
    await this.markDirty();
    return putReq.result;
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
    await txDone(tx);
    await this.markDirty();
  },

async copyInventoryYear(fromYear, toYear) {
    const srcItems = await this.getInventoryItems(fromYear);
    if (!srcItems.length) return 0;

    const existingTarget = await this.getInventoryItems(toYear);
    if (existingTarget.length) return 0;

    const db = await openDB();
    const tx = db.transaction('inventory', 'readwrite');
    const store = tx.objectStore('inventory');

    for (let i = 0; i < srcItems.length; i++) {
      const src = srcItems[i];
      const price = Number(src.purchase_price) || 0;
      const qty = Number(src.quantity) || 0;
      const actualQty = Number(src.actual_quantity) || 0;
      const hasValue = src.value !== null && src.value !== undefined && src.value !== '';
      const value = hasValue ? (Number(src.value) || 0) : (price * qty);

      const record = {
        created_at: new Date().toISOString(),
        year: Number(toYear),
        lp: Number(src.lp) || (i + 1),
        name: src.name || '',
        unit: src.unit || 'szt.',
        purchase_price: price,
        quantity: qty,
        actual_quantity: actualQty,
        value,
        image_data: src.image_data || ''
      };
      store.add(record);
    }

    await txDone(tx);
    await this.markDirty();
    return srcItems.length;
  },

  // === ŚRODKI TRWAŁE ===
  async getFixedAssets() {
    const db = await openDB();
    const tx = db.transaction('fixed_assets', 'readonly');
    const rows = await reqToPromise(tx.objectStore('fixed_assets').getAll());
    return rows.sort((a, b) => (a.lp || 0) - (b.lp || 0) || a.id - b.id);
  },

  async addFixedAsset(asset) {
    const record = {
      created_at: new Date().toISOString(),
      lp: Number(asset.lp) || 1,
      name: asset.name || '',
      purchase_date: asset.purchase_date || '',
      condition: asset.condition || 'używany',
      invoice_number: asset.invoice_number || '',
      value: Number(asset.value) || 0,
      notes: asset.notes || '',
      image_data: asset.image_data || ''
    };
    return withStore('fixed_assets', 'readwrite', (store) => store.add(record));
  },

  async updateFixedAsset(id, asset) {
    const db = await openDB();
    const tx = db.transaction('fixed_assets', 'readwrite');
    const store = tx.objectStore('fixed_assets');
    const existing = await reqToPromise(store.get(Number(id)));
    if (!existing) return;

    const updated = {
      ...existing,
      name: asset.name || '',
      purchase_date: asset.purchase_date || '',
      condition: asset.condition || 'używany',
      invoice_number: asset.invoice_number || '',
      value: Number(asset.value) || 0,
      notes: asset.notes || '',
      image_data: asset.image_data !== undefined ? asset.image_data : existing.image_data
    };
    const putReq = store.put(updated);
    await txDone(tx);
    await this.markDirty();
    return putReq.result;
  },

  async deleteFixedAsset(id) {
    return withStore('fixed_assets', 'readwrite', (store) => {
      store.delete(Number(id));
    });
  },

  async updateFixedAssetsLps(orderedIds) {
    const db = await openDB();
    const tx = db.transaction('fixed_assets', 'readwrite');
    const store = tx.objectStore('fixed_assets');
    for (let i = 0; i < orderedIds.length; i++) {
      const item = await reqToPromise(store.get(Number(orderedIds[i])));
      if (item) {
        item.lp = i + 1;
        store.put(item);
      }
    }
    await txDone(tx);
    await this.markDirty();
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
    return withStore('valuation_items', 'readwrite', (store) => store.add(record));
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
    const putReq = store.put(updated);
    await txDone(tx);
    await this.markDirty();
    return putReq.result;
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
    await txDone(tx);
    await this.markDirty();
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
    return withStore('valuation_archive', 'readwrite', (store) => store.add(record));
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
    const putReq = store.put(updated);
    await txDone(tx);
    await this.markDirty();
    return putReq.result;
  },

  async deleteFromValuationArchive(id) {
    return withStore('valuation_archive', 'readwrite', (store) => {
      store.delete(Number(id));
    });
  },

  // === PEŁNY EKSPORT / IMPORT Z REWIZJAMI I CZYSZCZENIEM SESJI ===
  async exportFullSnapshot({ onProgress } = {}) {
    const db = await openDB();
    const names = [
      'transactions', 'inventory', 'fixed_assets', 'settings',
      'visits', 'notes', 'valuation_items', 'valuation_archive', 'day_checklists'
    ];
    // Wszystkie tabele czytane w jednej transakcji = spójny snapshot nawet przy zapisach w tle.
    const tx = db.transaction(names, 'readonly');
    let readCount = 0;
    const rowList = await Promise.all(names.map((name) =>
      reqToPromise(tx.objectStore(name).getAll()).then((data) => {
        readCount++;
        if (typeof onProgress === 'function') onProgress(8 + Math.round((readCount / names.length) * 52), `Odczytywanie tabeli: ${name}…`);
        return data;
      })
    ));
    const rows = Object.fromEntries(names.map((name, i) => [name, rowList[i]]));
    const {
      transactions, inventory, fixed_assets, settings,
      visits, notes, valuation_items, valuation_archive, day_checklists
    } = rows;

    const cleanSettings = settings.filter(
      (s) => !['syncthing_dir_handle', 'local_revision'].includes(s.key)
    );

    // Rewizja jest zatwierdzana dopiero PO udanym zapisie pliku (DB.commitRevision w wywołującym),
    // więc nieudany zapis nie podbija lokalnej rewizji.
    const localRevRow = settings.find((s) => s.key === 'local_revision');
    const nextRev = (Number(localRevRow && localRevRow.value) || 0) + 1;

    return {
      app: 'Moje Biuro PWA',
      schema_version: 4,
      revision: nextRev,
      exported_at: new Date().toISOString(),
      transactions,
      inventory,
      fixed_assets,
      settings: cleanSettings,
      visits,
      notes,
      valuation_items,
      valuation_archive,
      day_checklists
    };
  },

  async restoreFullSnapshot(snapshot, { force = false, onProgress } = {}) {
    const requiredStores = ['transactions', 'inventory', 'settings', 'visits', 'notes', 'valuation_items', 'valuation_archive'];
    if (!snapshot || typeof snapshot !== 'object' || requiredStores.some((name) => !Array.isArray(snapshot[name]))) {
      throw new Error('Plik bazy jest niekompletny lub zawiera nieprawidłowe tabele. Nie zmieniono lokalnych danych.');
    }

    const localRev = Number(await this.getRawSetting('local_revision', 0)) || 0;
    const fileRev = Number(snapshot.revision) || 0;

    if (!force && fileRev > 0 && localRev > fileRev) {
      const err = new Error(
        `Lokalny stan w przeglądarce ma wyższą rewizję (#${localRev}) niż plik (#${fileRev}) — ` +
        `np. z powodu niezapisanej poprzedniej sesji lub niezsynchronizowanego pliku.`
      );
      err.code = 'OLDER_REVISION';
      throw err;
    }

    const stores = [
      'transactions', 'inventory', 'fixed_assets', 'settings',
      'visits', 'notes', 'valuation_items', 'valuation_archive', 'day_checklists'
    ];
    // Starsze kopie mogą nie mieć tych tabel — wtedy nie czyścimy lokalnych danych.
    const optionalStores = ['fixed_assets', 'day_checklists'];

    // Walidacja PRZED jakąkolwiek zmianą lokalnej bazy.
    for (const sName of stores) {
      const rows = snapshot[sName];
      if (rows === undefined && optionalStores.includes(sName)) continue;
      if (!Array.isArray(rows)) {
        throw new Error(`Tabela „${sName}” w pliku jest nieprawidłowa. Nie zmieniono lokalnych danych.`);
      }
      for (const row of rows) {
        if (!row || typeof row !== 'object' || Array.isArray(row)) {
          throw new Error(`Tabela „${sName}” zawiera nieprawidłowy wiersz. Nie zmieniono lokalnych danych.`);
        }
        if (sName === 'settings' && (typeof row.key !== 'string' || !row.key)) {
          throw new Error('Tabela „settings” zawiera wiersz bez klucza. Nie zmieniono lokalnych danych.');
        }
        if (sName === 'day_checklists' && (typeof row.date !== 'string' || !row.date)) {
          throw new Error('Tabela „day_checklists” zawiera wiersz bez daty. Nie zmieniono lokalnych danych.');
        }
      }
    }

    const dirHandle = await this.getRawSetting('syncthing_dir_handle', null);
    const db = await openDB();
    const tx = db.transaction(stores, 'readwrite');
    const done = txDone(tx);
    done.catch(() => {});

    try {
      const totalRows = stores.reduce((sum, name) => sum + (Array.isArray(snapshot[name]) ? snapshot[name].length : 0), 0);
      let restoredRows = 0;
      for (const sName of stores) {
        const rows = snapshot[sName];
        if (!Array.isArray(rows)) continue;
        const store = tx.objectStore(sName);
        store.clear();
        for (const row of rows) {
          if (!(sName === 'settings' && ['syncthing_dir_handle', 'local_revision'].includes(row.key))) store.put(row);
          restoredRows++;
          if (typeof onProgress === 'function' && (restoredRows % 25 === 0 || restoredRows === totalRows)) {
            onProgress(25 + Math.round((restoredRows / Math.max(1, totalRows)) * 43), `Zapisywanie danych: ${restoredRows} z ${totalRows}…`);
          }
        }
      }
      if (typeof onProgress === 'function') onProgress(68, 'Kończenie zapisu bazy…');

      const settingsStore = tx.objectStore('settings');
      if (dirHandle) {
        settingsStore.put({ key: 'syncthing_dir_handle', value: dirHandle });
      }
      settingsStore.put({ key: 'local_revision', value: Math.max(localRev, fileRev) });
    } catch (err) {
      // Wyjątek w trakcie zapisu = wycofanie całej transakcji (bez częściowego przywrócenia).
      try { tx.abort(); } catch (_) {}
      throw err;
    }

    return done;
  },

  async hasLocalData() {
    const db = await openDB();
    const stores = [
      'transactions', 'inventory', 'fixed_assets', 'visits',
      'notes', 'valuation_items', 'valuation_archive', 'day_checklists'
    ];
    const counts = await Promise.all(stores.map((name) => reqToPromise(db.transaction(name, 'readonly').objectStore(name).count())));
    if (counts.some((count) => count > 0)) return true;
    const revision = Number(await this.getRawSetting('local_revision', 0)) || 0;
    const draft = await this.getRawSetting('active_form_draft', null);
    const checklistDraft = await this.getRawSetting('active_checklist_draft', null);
    return revision > 0 || Boolean(draft) || Boolean(checklistDraft);
  },

  async clearWorkingData() {
    const db = await openDB();
    const dirHandle = await this.getRawSetting('syncthing_dir_handle', null);
    const stores = [
      'transactions', 'inventory', 'fixed_assets', 'settings',
      'visits', 'notes', 'valuation_items', 'valuation_archive', 'day_checklists'
    ];
    const tx = db.transaction(stores, 'readwrite');
    for (const sName of stores) tx.objectStore(sName).clear();
    if (dirHandle) {
      tx.objectStore('settings').put({ key: 'syncthing_dir_handle', value: dirHandle });
    }

    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Nie udało się wyczyścić lokalnej bazy.'));
      tx.onabort = () => reject(tx.error || new Error('Czyszczenie lokalnej bazy zostało przerwane.'));
    });
  },

  async getDatabaseStats() {
    const db = await openDB();
    const storeNames = [
      'transactions', 'inventory', 'fixed_assets', 'settings', 'visits',
      'notes', 'valuation_items', 'valuation_archive', 'day_checklists'
    ];
    const encoder = new TextEncoder();

    let totalBytes = 0;
    let photoBytes = 0;
    let photoCount = 0;
    let recordCount = 0;

    const getStrBytes = (str) => (typeof str === 'string' ? encoder.encode(str).length : 0);

    for (const name of storeNames) {
      const rows = await reqToPromise(db.transaction(name, 'readonly').objectStore(name).getAll());
      recordCount += rows.length;

      for (const row of rows) {
        totalBytes += getStrBytes(JSON.stringify(row));

        if ((name === 'transactions' || name === 'notes') && Array.isArray(row.photos)) {
          for (const p of row.photos) {
            const dataUrl = typeof p === 'string' ? p : (p?.dataUrl || p?.data_url || p?.src || '');
            if (dataUrl) {
              photoBytes += getStrBytes(dataUrl);
              photoCount++;
            }
          }
        } else if ((name === 'inventory' || name === 'fixed_assets') && row.image_data) {
          photoBytes += getStrBytes(row.image_data);
          photoCount++;
        }
      }
    }

    let browserQuotaBytes = null;
    let browserUsageBytes = null;
    if (navigator.storage && typeof navigator.storage.estimate === 'function') {
      try {
        const est = await navigator.storage.estimate();
        browserUsageBytes = est.usage ?? null;
        browserQuotaBytes = est.quota ?? null;
      } catch (_) {}
    }

    return {
      totalBytes,
      photoBytes,
      textBytes: Math.max(0, totalBytes - photoBytes),
      photoCount,
      recordCount,
      browserUsageBytes,
      browserQuotaBytes
    };
  }
};
