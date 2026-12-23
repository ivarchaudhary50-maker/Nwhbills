// ============================================================
// RABI KAPADA PASAL - v47.3 MERGED UPGRADES MODULE
// (Requires app.js v46.1 loaded immediately before this file)
// ============================================================

const V47_CACHE_DB = 'RabiKapadaCache_v47';
const V47_CACHE_STORE = 'snapshots';
const V47_SIG_KEY = 'rkp_saved_signature_v47';
const V47_AUTOSIG_KEY = 'rkp_auto_sig_enabled_v47';

let v47CacheDb = null;
let v47SnapshotSaveTimer = null;
let v47HistoryLimit = 50;
let v47LedgerLimit = 50;
let v47LedgerDueOnly = true;
let v47LedgerSort = 'baki'; // 'baki' | 'name'
let v47PreviewReadOnlyBill = null;
let v47AutoSigEnabled = safeGetLocal(V47_AUTOSIG_KEY) !== '0';

// ============================================================
// 1. INSTANT STARTUP READ-CACHE (INDEXEDDB - SAFE AGAINST EMPTY WIPES)
// ============================================================
function v47OpenCacheDB() {
    return new Promise((resolve) => {
        if (v47CacheDb) return resolve(v47CacheDb);
        if (!('indexedDB' in window)) return resolve(null);
        const req = indexedDB.open(V47_CACHE_DB, 1);
        req.onupgradeneeded = (e) => {
            const d = e.target.result;
            if (!d.objectStoreNames.contains(V47_CACHE_STORE)) {
                d.createObjectStore(V47_CACHE_STORE, { keyPath: 'id' });
            }
        };
        req.onsuccess = (e) => { v47CacheDb = e.target.result; resolve(v47CacheDb); };
        req.onerror = () => resolve(null);
    });
}

function v47ScheduleSnapshotSave() {
    if (v47SnapshotSaveTimer) clearTimeout(v47SnapshotSaveTimer);
    v47SnapshotSaveTimer = setTimeout(async () => {
        const d = await v47OpenCacheDB();
        if (!d) return;
        try {
            const existingSnap = await new Promise((resolve) => {
                try {
                    const rtx = d.transaction(V47_CACHE_STORE, 'readonly');
                    const rreq = rtx.objectStore(V47_CACHE_STORE).get('main');
                    rreq.onsuccess = () => resolve(rreq.result || null);
                    rreq.onerror = () => resolve(null);
                } catch (e) { resolve(null); }
            });

            const safeInventory = (inventoryLoadedFromCloud || (inventoryList && inventoryList.length > 0))
                ? (inventoryList || [])
                : (existingSnap && Array.isArray(existingSnap.inventory) ? existingSnap.inventory : []);

            const payload = {
                id: 'main',
                savedAt: Date.now(),
                nextInvoiceNumber: cloudNextInvoice,
                customers: cloudCustomers || {},
                bills: Array.from(allBillsMap.values()),
                pokas: Array.from(allPokasMap.values()),
                inventory: safeInventory
            };
            const tx = d.transaction(V47_CACHE_STORE, 'readwrite');
            tx.objectStore(V47_CACHE_STORE).put(payload);
        } catch (e) {}
    }, 1000);
}

async function v47LoadSnapshotCache() {
    const d = await v47OpenCacheDB();
    if (!d) return;
    return new Promise((resolve) => {
        try {
            const tx = d.transaction(V47_CACHE_STORE, 'readonly');
            const req = tx.objectStore(V47_CACHE_STORE).get('main');
            req.onsuccess = () => {
                const snap = req.result;
                if (snap && allBillsMap.size === 0 && Object.keys(cloudCustomers || {}).length === 0) {
                    if (snap.customers) cloudCustomers = snap.customers;
                    if (Array.isArray(snap.bills)) {
                        snap.bills.forEach(b => { if (b && b.key) allBillsMap.set(b.key, b); });
                    }
                    if (Array.isArray(snap.pokas)) {
                        snap.pokas.forEach(p => { if (p && p.key) allPokasMap.set(p.key, p); });
                    }
                    if (Array.isArray(snap.inventory) && snap.inventory.length > 0 && !inventoryLoadedFromCloud && inventoryList.length === 0) {
                        inventoryList = snap.inventory;
                        renderInventory();
                        renderInventoryCatalog();
                        buildCategoryFilters();
                    }
                    if (snap.nextInvoiceNumber) {
                        cloudNextInvoice = Math.max(cloudNextInvoice, parseInt(snap.nextInvoiceNumber, 10) || 1001);
                    }
                    forceRenderAll();
                    forceRenderPokas();
                }
                resolve();
            };
            req.onerror = () => resolve();
        } catch (e) { resolve(); }
    });
}

// ============================================================
// 2. DUPLICATE INVOICE NUMBER GUARD
// ============================================================
function v47GetSafeNextInvoiceNumber() {
    let maxInv = 1000;
    allBills.forEach(b => {
        const n = parseInt(b && b.invoiceNum, 10);
        if (!isNaN(n) && n > maxInv) maxInv = n;
    });
    return Math.max(parseInt(cloudNextInvoice, 10) || 1001, maxInv + 1, 1001);
}

const _v46ForceRenderAll = forceRenderAll;
forceRenderAll = function() {
    _v46ForceRenderAll();
    const safeNext = v47GetSafeNextInvoiceNumber();
    if (safeNext > cloudNextInvoice) {
        cloudNextInvoice = safeNext;
        safeSetLocal('nwh_next_inv', String(cloudNextInvoice));
    }
    if (!editBillKey) {
        const el = document.getElementById('invoice-number');
        if (el) el.innerText = cloudNextInvoice;
    }
    v47ScheduleSnapshotSave();
};

const _v46ForceRenderPokas = forceRenderPokas;
forceRenderPokas = function() {
    _v46ForceRenderPokas();
    v47ScheduleSnapshotSave();
};

// ============================================================
// 3. VISIBLE FAILED-SYNC ALERT + RETRY MODAL
// ============================================================
function v47GetFailedWrites() {
    try { return JSON.parse(safeGetLocal('nwh_failed_writes') || '[]'); } catch (e) { return []; }
}

const _v46UpdateSyncBadge = updateSyncBadge;
updateSyncBadge = function() {
    _v46UpdateSyncBadge();
    const failed = v47GetFailedWrites();
    let btn = document.getElementById('v47-failed-badge');
    const navActions = document.querySelector('.nav-actions');
    if (failed.length > 0 && navActions) {
        if (!btn) {
            btn = document.createElement('button');
            btn.id = 'v47-failed-badge';
            btn.className = 'sync-badge';
            btn.style.cssText = 'background:#dc2626;border-color:#fca5a5;color:#fff;font-weight:800;';
            btn.onclick = v47OpenFailedSyncModal;
            navActions.prepend(btn);
        }
        btn.innerText = `⚠️ Failed (${failed.length})`;
        btn.style.display = 'inline-block';
    } else if (btn) {
        btn.style.display = 'none';
    }
};

function v47OpenFailedSyncModal() {
    const failed = v47GetFailedWrites();
    const body = document.getElementById('v47-failed-body');
    if (!body) return;
    if (failed.length === 0) {
        body.innerHTML = '<div class="empty-state">All writes synced cleanly!</div>';
    } else {
        body.innerHTML = failed.slice().reverse().map(f => `
            <div class="d-row" style="flex-direction:column;gap:3px;">
                <div style="display:flex;justify-content:space-between;font-size:0.78rem;">
                    <strong>${escapeHtmlAttr(f.method || '')} → ${escapeHtmlAttr(f.path || '')}</strong>
                    <span style="color:var(--text3);">${f.failedAt ? new Date(f.failedAt).toLocaleString() : ''}</span>
                </div>
                <div style="font-size:0.74rem;color:var(--red);">${escapeHtmlAttr(f.error || 'Unknown error')}</div>
            </div>
        `).join('');
    }
    document.getElementById('v47-failed-modal').classList.add('open');
}

function v47RetryFailedWrites() {
    const failed = v47GetFailedWrites();
    if (!failed.length) { closeModal('v47-failed-modal'); return; }
    safeSetLocal('nwh_failed_writes', '[]');
    failed.forEach(item => queueDatabaseWrite(item.path, item.method, item.data));
    updateSyncBadge();
    closeModal('v47-failed-modal');
    alert(`🔄 Re-queued ${failed.length} write(s) for sync.`);
}

function v47ClearFailedWrites() {
    if (!confirm('Clear the failed-sync log? (Only do this if you no longer need those retries)')) return;
    safeSetLocal('nwh_failed_writes', '[]');
    updateSyncBadge();
    closeModal('v47-failed-modal');
}

// ============================================================
// 4. CRASH-PROOF KEYED CATALOG (NO RATES IN CATALOG)
// ============================================================
function v47MakeCatalogKey(name) {
    const clean = sanitizeCustomerKey(name).toLowerCase().replace(/\s+/g, '_');
    return clean ? 'it_' + clean.slice(0, 120) : 'it_' + Date.now();
}

renderInventoryCatalog = function() {
    const container = document.getElementById('catalog-list-container');
    if (!container) return;
    const catalog = getNormalizedCatalog();
    if (catalog.length === 0) {
        container.innerHTML = `<div class="empty-state">No items in catalog.<br><br><button class="btn btn-green btn-sm" onclick="recoverCatalogFromBillHistory(false)">🔄 Recover from Bill History</button></div>`;
        return;
    }
    let html = `<table class="h-table"><thead><tr><th>Item</th><th>Code</th><th>Action</th></tr></thead><tbody>`;
    catalog.forEach((it) => {
        html += `<tr>
            <td><strong>${escapeHtmlAttr(it.name)}</strong>${it.category ? `<br><span style="font-size:10px;color:var(--text3)">${escapeHtmlAttr(it.category)}</span>` : ''}</td>
            <td>${escapeHtmlAttr(it.code || '—')}</td>
            <td><button class="btn btn-red btn-sm" onclick="deleteCatalogItem('${escapeJsStr(it.name)}')">🗑️</button></td>
        </tr>`;
    });
    html += `</tbody></table>`;
    container.innerHTML = html;
    if (inventoryList && inventoryList.length > 0) v47ScheduleSnapshotSave();
};

addItemToCatalogFromUI = function() {
    const name = (document.getElementById('new-item-catalog-input')?.value || '').trim();
    const code = (document.getElementById('new-item-code-input')?.value || '').trim();
    const cat = (document.getElementById('new-item-cat-input')?.value || '').trim();

    if (!name) { alert("Garment description is required"); return; }

    const target = name.toLowerCase();
    const newItem = { name, code, rate: '', category: cat };
    const idx = (inventoryList || []).findIndex(raw => {
        const norm = normalizeCatalogItem(raw);
        return norm && norm.name.toLowerCase() === target;
    });
    if (idx >= 0) inventoryList[idx] = newItem;
    else inventoryList.push(newItem);

    safeSetLocal('nwh_inventory', JSON.stringify(inventoryList));
    renderInventory();
    renderInventoryCatalog();
    buildCategoryFilters();

    const itemKey = v47MakeCatalogKey(name);
    queueDatabaseWrite('nwh/inventory/' + itemKey, 'set', newItem);
    v47ScheduleSnapshotSave();

    document.getElementById('new-item-catalog-input').value = '';
    document.getElementById('new-item-code-input').value = '';
    if (document.getElementById('new-item-rate-input')) document.getElementById('new-item-rate-input').value = '';
    document.getElementById('new-item-cat-input').value = '';

    alert("✅ Saved to catalog");
};

saveNewItems = function(items) {
    if (!Array.isArray(items) || items.length === 0) return;

    const updates = {};
    const catalog = getNormalizedCatalog();
    const catalogNames = new Set(catalog.map(c => c.name.toLowerCase()));

    items.forEach(it => {
        const desc = (it.desc || '').trim();
        if (desc && desc.toLowerCase() !== 'item' && !catalogNames.has(desc.toLowerCase())) {
            const newItem = { name: desc, code: (it.code || '').trim(), rate: '', category: '' };
            inventoryList.push(newItem);
            catalogNames.add(desc.toLowerCase());
            updates[v47MakeCatalogKey(desc)] = newItem;
        }
    });

    if (Object.keys(updates).length > 0) {
        safeSetLocal('nwh_inventory', JSON.stringify(inventoryList));
        renderInventory();
        renderInventoryCatalog();
        buildCategoryFilters();
        queueDatabaseWrite('nwh/inventory', 'update', updates);
        v47ScheduleSnapshotSave();
    }
};

recoverCatalogFromBillHistory = function(silent = false) {
    if (!Array.isArray(allBills) || allBills.length === 0) {
        if (!silent) alert("⚠️ No bills loaded yet. Wait for '🟢 Synced' and tap again.");
        return;
    }

    const mergedMap = new Map();
    allBills.forEach(b => {
        if (!b || !Array.isArray(b.items)) return;
        b.items.forEach(it => {
            const desc = (it.desc || '').trim();
            if (!desc || desc.toLowerCase() === 'item') return;
            const key = desc.toLowerCase();
            const prev = mergedMap.get(key) || { name: desc, code: '', rate: '', category: '' };
            mergedMap.set(key, {
                name: desc,
                code: (it.code || '').trim() || prev.code,
                rate: '',
                category: prev.category
            });
        });
    });

    let existingCount = 0;
    getNormalizedCatalog().forEach(it => {
        existingCount++;
        const key = it.name.toLowerCase();
        const prev = mergedMap.get(key);
        mergedMap.set(key, {
            name: it.name,
            code: it.code || (prev ? prev.code : ''),
            rate: '',
            category: it.category || (prev ? prev.category : '')
        });
    });

    const recoveredList = Array.from(mergedMap.values()).sort((a, b) => a.name.localeCompare(b.name));
    const newlyAdded = Math.max(0, recoveredList.length - existingCount);

    const keyedObj = {};
    recoveredList.forEach(it => { keyedObj[v47MakeCatalogKey(it.name)] = it; });

    inventoryList = recoveredList;
    inventoryLoadedFromCloud = true;
    safeSetLocal('nwh_inventory', JSON.stringify(inventoryList));
    renderInventory();
    renderInventoryCatalog();
    buildCategoryFilters();
    queueDatabaseWrite('nwh/inventory', 'set', keyedObj);
    v47ScheduleSnapshotSave();

    if (!silent) {
        alert(`✅ Catalog recovered!\n• Total items now: ${recoveredList.length}\n• Restored from past bills: ${newlyAdded}`);
    }
};

deleteCatalogItem = function(itemName) {
    if (!itemName) return;
    if (fbReady && !inventoryLoadedFromCloud) {
        alert("⏳ Please wait a second for cloud sync to finish before deleting.");
        return;
    }
    if (confirm(`Delete "${itemName}" from catalog?`)) {
        const target = itemName.toLowerCase();
        inventoryList = getNormalizedCatalog().filter(it => it.name.toLowerCase() !== target);
        const keyedObj = {};
        inventoryList.forEach(it => { keyedObj[v47MakeCatalogKey(it.name)] = it; });

        safeSetLocal('nwh_inventory', JSON.stringify(inventoryList));
        renderInventory();
        renderInventoryCatalog();
        buildCategoryFilters();
        queueDatabaseWrite('nwh/inventory', 'set', Object.keys(keyedObj).length > 0 ? keyedObj : null);
        v47ScheduleSnapshotSave();
    }
};

// ============================================================
// 5. BLANK RATE BOXES + TAP-TO-FILL CUSTOMER RATE HINTS + HORIZONTAL BAR
// ============================================================
function v47PositionSuggestionBarAboveKeyboard() {
    const bar = document.getElementById('suggestion-bar');
    if (!bar || bar.style.display === 'none') return;
    if (window.visualViewport) {
        const vv = window.visualViewport;
        const keyboardOffset = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
        bar.style.bottom = keyboardOffset + 'px';
    } else {
        bar.style.bottom = '0px';
    }
}

function v47FormatShortDate(isoStr) {
    if (!isoStr || typeof isoStr !== 'string') return '';
    const p = isoStr.split('-').map(Number);
    if (p.length !== 3 || isNaN(p[0]) || isNaN(p[1]) || isNaN(p[2])) return isoStr;
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return `${p[2]} ${months[p[1] - 1] || ''}`.trim();
}

function v47GetCustomerRateHistory(custName, itemDesc) {
    const descClean = (itemDesc || '').trim();
    const rawCust = (custName || '').trim();
    if (!descClean || !rawCust || rawCust.toLowerCase() === 'walk-in customer') return [];

    const descLower = descClean.toLowerCase();
    const matchedCust = findMatchedCustomerKey(rawCust) || rawCust;
    const custLower = matchedCust.toLowerCase();

    const seenRates = new Set();
    const history = [];

    for (let i = allBills.length - 1; i >= 0; i--) {
        const b = allBills[i];
        if (!b || !b.customer || b.customer.toLowerCase() !== custLower) continue;
        if (!Array.isArray(b.items)) continue;
        for (let j = b.items.length - 1; j >= 0; j--) {
            const it = b.items[j];
            if (it && (it.desc || '').trim().toLowerCase() === descLower) {
                const rNum = Math.round(parseFloat(it.rate) || 0);
                if (rNum > 0 && !seenRates.has(rNum)) {
                    seenRates.add(rNum);
                    history.push({
                        rate: String(rNum),
                        date: v47FormatShortDate(b.date || ''),
                        inv: b.invoiceNum ? `#${b.invoiceNum}` : ''
                    });
                    if (history.length >= 4) return history;
                }
            }
        }
    }

    const cu = cloudCustomers[matchedCust];
    const rateKey = sanitizeCustomerKey(descClean).toLowerCase();
    if (history.length === 0 && cu && cu.customRates && cu.customRates[rateKey]) {
        const rNum = Math.round(parseFloat(cu.customRates[rateKey]) || 0);
        if (rNum > 0) history.push({ rate: String(rNum), date: '', inv: '' });
    }

    return history;
}

// Keep getCustomerItemRate strictly customer-only (never generic catalog rate)
getCustomerItemRate = function(custName, itemDesc) {
    const hist = v47GetCustomerRateHistory(custName, itemDesc);
    if (hist.length > 0) return { rate: hist[0].rate, source: 'customer' };
    return { rate: '', source: '' };
};

function v47UpdateRowRateHint(row) {
    if (!row) return;
    const desc = (row.querySelector('.item-desc')?.value || '').trim();
    const rateInp = row.querySelector('.rate');
    if (!rateInp) return;

    const currentCust = (document.getElementById('customer-name')?.value || '').trim();
    const history = v47GetCustomerRateHistory(currentCust, desc);

    if (rateInp.dataset.autoRate === 'true') {
        rateInp.value = '';
        rateInp.dataset.autoRate = 'false';
        rateInp.style.color = '';
        calc();
    }

    if (history.length > 0) {
        const lastRate = history[0].rate;
        rateInp.placeholder = lastRate.length <= 3 ? `Last:${lastRate}` : `L:${lastRate}`;
        rateInp.classList.add('v47-has-rate-hint');
    } else {
        rateInp.placeholder = '0';
        rateInp.classList.remove('v47-has-rate-hint');
    }
}

function v47RefreshAllRateHints() {
    document.querySelectorAll('#invoice-items tr').forEach(r => v47UpdateRowRateHint(r));
}

// Never auto-fill Rate; only fill item code and show customer's last rate hint
checkAndAutoFillRate = function(inputElement) {
    const row = inputElement ? inputElement.closest('tr') : null;
    if (!row) return;
    const desc = (inputElement.value || '').trim();
    if (desc) {
        const codeInp = row.querySelector('.item-code');
        const catalog = getNormalizedCatalog();
        const matched = catalog.find(c => c.name.toLowerCase() === desc.toLowerCase());
        if (matched && matched.code && codeInp && !codeInp.value) {
            codeInp.value = matched.code;
        }
    }
    v47UpdateRowRateHint(row);
};

const _v46TriggerAutoFill = triggerCustomerAutoFill;
triggerCustomerAutoFill = function() {
    _v46TriggerAutoFill();
    v47RefreshAllRateHints();
};

buildCategoryFilters = function() {
    const bar = document.getElementById('suggestion-bar');
    if (!bar) return;
    const catalog = getNormalizedCatalog();
    const categories = new Set();
    catalog.forEach(it => { if (it.category) categories.add(it.category); });

    let filterHtml = '';
    if (categories.size > 0) {
        filterHtml = `<div class="cat-filters">
            <button class="cat-chip ${activeCatFilter === '' ? 'active' : ''}" onmousedown="event.preventDefault()" onclick="setCategoryFilter('', event)">All</button>`;
        categories.forEach(cat => {
            filterHtml += `<button class="cat-chip ${activeCatFilter === cat ? 'active' : ''}" onmousedown="event.preventDefault()" onclick="setCategoryFilter('${escapeJsStr(cat)}', event)">${escapeHtmlAttr(cat)}</button>`;
        });
        filterHtml += `</div>`;
    }
    bar.dataset.filters = filterHtml;
};

initSuggestionBar = function() {
    if (suggestionListenersBound) return;
    const bar = document.getElementById('suggestion-bar');
    if (!bar) return;
    suggestionListenersBound = true;

    const isSuggestInput = (el) => el && el.tagName === 'INPUT' && (
        el.id === 'customer-name' || el.id === 'slip-customer' ||
        el.classList.contains('item-desc') || el.classList.contains('poka-desc-inp') ||
        el.classList.contains('rate')
    );

    document.addEventListener('focusin', (e) => {
        if (isSuggestInput(e.target)) updateSuggestions(e.target);
        else bar.style.display = 'none';
    });
    document.addEventListener('input', (e) => {
        if (isSuggestInput(e.target)) updateSuggestions(e.target);
    });
    document.addEventListener('focusout', () => {
        setTimeout(() => {
            if (!document.activeElement || !isSuggestInput(document.activeElement)) {
                bar.style.display = 'none';
            }
        }, 180);
    });
};

updateSuggestions = function(target) {
    const bar = document.getElementById('suggestion-bar');
    if (!bar) return;

    // 1. Rate input: show tap-to-fill previous rates for THIS customer only
    if (target && target.classList && target.classList.contains('rate')) {
        const row = target.closest('tr');
        const desc = (row?.querySelector('.item-desc')?.value || '').trim();
        const currentCust = (document.getElementById('customer-name')?.value || '').trim();
        const history = v47GetCustomerRateHistory(currentCust, desc);

        if (history.length === 0) {
            bar.style.display = 'none';
            return;
        }

        bar.innerHTML = `<span style="color:#94a3b8;font-size:0.72rem;font-weight:700;white-space:nowrap;flex:0 0 auto;padding-right:4px;">Last rates:</span>`;
        history.forEach((entry, idx) => {
            const btn = document.createElement('button');
            btn.className = 's-btn';
            if (idx === 0) {
                btn.style.borderColor = '#34d399';
                btn.style.background = 'rgba(16, 185, 129, 0.22)';
            }
            const meta = [entry.date, entry.inv].filter(Boolean).join(' • ');
            btn.innerHTML = `<span style="color:${idx === 0 ? '#6ee7b7' : '#fff'};">${idx === 0 ? '★ ' : ''}Rs.${escapeHtmlAttr(entry.rate)}</span>${meta ? `<small>${escapeHtmlAttr(meta)}</small>` : ''}`;
            btn.onmousedown = (e) => e.preventDefault();
            btn.onclick = () => {
                target.value = entry.rate;
                manualRateOverride(target);
                throttledAutoSave();
                bar.style.display = 'none';
            };
            bar.appendChild(btn);
        });

        bar.scrollLeft = 0;
        bar.style.display = 'flex';
        v47PositionSuggestionBarAboveKeyboard();
        return;
    }

    const query = (target.value || '').trim().toLowerCase();
    const isCustomerField = (target.id === 'customer-name' || target.id === 'slip-customer');

    // 2. Customer input: horizontal customer chips
    if (isCustomerField) {
        bar.innerHTML = '';
        const custNames = Object.keys(cloudCustomers || {});
        const filtered = query
            ? custNames.filter(n => n.toLowerCase().includes(query) || String(cloudCustomers[n]?.phone || '').includes(query))
            : custNames;
        if (filtered.length === 0) { bar.style.display = 'none'; return; }

        filtered.slice(0, 25).forEach(name => {
            const btn = document.createElement('button');
            btn.className = 's-btn';
            const baki = getCustomerTrueBalance(name);
            btn.innerHTML = `<span>${escapeHtmlAttr(name)}</span>${baki > 0 ? `<small>Due: ${baki}</small>` : ''}`;
            btn.onmousedown = (e) => e.preventDefault();
            btn.onclick = () => {
                target.value = name;
                triggerCustomerAutoFill();
                bar.style.display = 'none';
                autoSaveState();
            };
            bar.appendChild(btn);
        });
        bar.scrollLeft = 0;
        bar.style.display = 'flex';
        v47PositionSuggestionBarAboveKeyboard();
        return;
    }

    // 3. Garment input: horizontal chips with NO rates shown
    bar.innerHTML = bar.dataset.filters || '';

    let catItems = getNormalizedCatalog();
    if (activeCatFilter) {
        catItems = catItems.filter(it => it.category === activeCatFilter);
    }

    const filtered = query
        ? catItems.filter(it => it.name.toLowerCase().includes(query) || (it.code && it.code.toLowerCase().includes(query)))
        : catItems;

    if (filtered.length === 0 && !activeCatFilter) { bar.style.display = 'none'; return; }

    filtered.slice(0, 25).forEach(it => {
        const btn = document.createElement('button');
        btn.className = 's-btn';
        btn.innerHTML = `<span>${escapeHtmlAttr(it.name)}</span>${it.code ? `<small>${escapeHtmlAttr(it.code)}</small>` : ''}`;
        btn.onmousedown = (e) => e.preventDefault();
        btn.onclick = () => {
            target.value = it.name;
            if (target.classList.contains('item-desc')) checkAndAutoFillRate(target);
            if (target.classList.contains('poka-desc-inp')) syncPokaCountValue();
            bar.style.display = 'none';
            autoSaveState();
        };
        bar.appendChild(btn);
    });
    bar.scrollLeft = 0;
    bar.style.display = 'flex';
    v47PositionSuggestionBarAboveKeyboard();
};

// ============================================================
// 6. SAVED AUTO-SIGNATURE + READ-ONLY BILL PREVIEW
// ============================================================
function v47GetSavedSig() {
    return safeGetLocal(V47_SIG_KEY) || '';
}

function v47ToggleAutoSig() {
    v47AutoSigEnabled = !v47AutoSigEnabled;
    safeSetLocal(V47_AUTOSIG_KEY, v47AutoSigEnabled ? '1' : '0');
    const btn = document.getElementById('v47-autosig-btn');
    if (btn) btn.innerText = v47AutoSigEnabled ? '✍️ Auto-Sign: ON' : '✍️ Auto-Sign: OFF';
    const img = document.getElementById('bill-sig-img');
    const signBtn = document.getElementById('sign-btn');
    if (v47AutoSigEnabled && v47GetSavedSig() && img) {
        img.src = v47GetSavedSig();
        img.style.display = 'block';
        if (signBtn) signBtn.innerText = '✏️ Change Sig';
    } else if (!v47AutoSigEnabled && img) {
        img.src = EMPTY_IMG;
        img.style.display = 'none';
        if (signBtn) signBtn.innerText = '✏️ Tap to Sign';
    }
}

saveLargeSignature = function() {
    if (!sigPadCanvas) return;
    const dataUrl = sigPadCanvas.toDataURL('image/png');
    safeSetLocal(V47_SIG_KEY, dataUrl);
    const img = document.getElementById('bill-sig-img');
    if (img) {
        img.src = dataUrl;
        img.style.display = 'block';
    }
    const signBtn = document.getElementById('sign-btn');
    if (signBtn) signBtn.innerText = '✏️ Change Sig';
    closeModal('sig-pad-modal');
};

clearSignature = function() {
    const img = document.getElementById('bill-sig-img');
    if (img) {
        img.src = EMPTY_IMG;
        img.style.display = 'none';
    }
    const signBtn = document.getElementById('sign-btn');
    if (signBtn) signBtn.innerText = '✏️ Tap to Sign';
};

generatePreviewHTML = function(bill) {
    let rowsHtml = '';
    let computedItemsSub = 0;
    (bill.items || []).forEach((it) => {
        const amt = parseFloat(it.amount) || ((parseFloat(it.qty) || 0) * (parseFloat(it.rate) || 0));
        computedItemsSub += amt;
        rowsHtml += `<tr style="border-bottom: 1px solid #f1f5f9;">
            <td style="padding: 8px 6px; font-size: 12.5px; color: #1a1f36; font-weight: 500; width: 44%; word-break: break-word;">${escapeHtmlAttr(it.desc)}</td>
            <td style="padding: 8px 4px; font-size: 12px; color: #8892b0; text-align: center; width: 10%;">${escapeHtmlAttr(it.code || '—')}</td>
            <td style="padding: 8px 4px; font-size: 12.5px; color: #1a1f36; text-align: right; width: 13%;">${escapeHtmlAttr(it.qty)}</td>
            <td style="padding: 8px 4px; font-size: 12.5px; color: #1a1f36; text-align: right; width: 14%;">${escapeHtmlAttr(it.rate)}</td>
            <td style="padding: 8px 6px; font-size: 12.5px; color: #000000; text-align: right; font-weight: 800; width: 19%;">${Math.round(amt).toLocaleString('en-IN')}</td>
        </tr>`;
    });

    const bizName = document.getElementById('biz-name')?.innerText || 'Rabi Kapada Pasal';
    const savedSig = v47AutoSigEnabled ? v47GetSavedSig() : '';
    const sigSrc = savedSig || EMPTY_IMG;
    const sigDisplay = savedSig ? 'block' : 'none';
    const signBtnLabel = savedSig ? '✏️ Change Sig' : '✏️ Tap to Sign';

    const htmlString = `<div style="padding: 10px; width: 100%; overflow-x: auto; background: #e2e8f0; -webkit-overflow-scrolling: touch;">
        <div id="actual-bill-to-render" style="width: 560px; min-width: 560px; min-height: 820px; display: flex; flex-direction: column; justify-content: space-between; background: #ffffff; color: #000000; font-family: 'Plus Jakarta Sans', Arial, sans-serif; padding: 35px 30px; margin: 0 auto; box-sizing: border-box; border-radius: 4px; box-shadow: 0 4px 15px rgba(0,0,0,0.08);">
            <div>
                <table style="width: 100%; border-bottom: 1px solid #f1f5f9; padding-bottom: 12px; margin-bottom: 18px;">
                    <tr>
                        <td style="vertical-align: top;">
                            <h1 style="font-size: 23px; font-weight: 800; color: #1a1f36; margin: 0; letter-spacing: -0.3px;">${escapeHtmlAttr(bizName)}</h1>
                            <p style="font-size: 12px; color: #64748b; margin: 3px 0 0 0;">Wholesale Garment Manufacturer & Distributor</p>
                        </td>
                        <td style="vertical-align: top; text-align: right;">
                            <h2 style="font-size: 19px; color: #a0aec0; margin: 0; letter-spacing: 1px; font-weight: 700;">INVOICE</h2>
                            <p style="font-size: 14px; font-weight: 800; color: #1a1f36; margin: 2px 0 0 0;">#${escapeHtmlAttr(bill.invoiceNum)}</p>
                            ${bill.vatBillNo ? `<p style="font-size: 12px; font-weight: 700; color: #7c3aed; margin: 2px 0 0 0;">VAT Bill No. ${escapeHtmlAttr(bill.vatBillNo)}</p>` : ''}
                            <p style="font-size: 12px; color: #4a5280; margin: 2px 0 0 0;">${escapeHtmlAttr(bill.date)}</p>
                            <p style="font-size: 11px; color: #64748b; margin: 1px 0 0 0;">${escapeHtmlAttr(bill.dateBS || '')}</p>
                        </td>
                    </tr>
                </table>

                <div style="background: #f7f9ff; padding: 12px 14px; border-left: 4px solid #8b5cf6; margin-bottom: 20px; border-radius: 4px; display:flex; justify-content:space-between; align-items:flex-start;">
                    <div>
                        <p style="font-size: 10px; font-weight: 700; color: #8892b0; margin: 0 0 3px 0; text-transform: uppercase;">BILL TO:</p>
                        <p style="font-size: 15px; font-weight: 800; color: #1a1f36; margin: 0;">${escapeHtmlAttr(bill.customer)}</p>
                        ${bill.address ? `<p style="font-size: 12px; color: #4a5280; margin: 2px 0 0 0;">${escapeHtmlAttr(bill.address)}</p>` : ''}
                        ${bill.phone ? `<p style="font-size: 12px; color: #4a5280; margin: 2px 0 0 0;">📞 ${escapeHtmlAttr(bill.phone)}</p>` : ''}
                    </div>
                    ${(bill.transportName || bill.biltiNo) ? `
                    <div style="text-align:right;">
                        ${bill.transportName ? `<p style="font-size: 11.5px; font-weight: 700; color: #059669; margin: 0;">🚚 ${escapeHtmlAttr(bill.transportName)}</p>` : ''}
                        ${bill.biltiNo ? `<p style="font-size: 11px; font-weight: 600; color: #4a5280; margin: 3px 0 0 0;">🎫 Bilti/LR: ${escapeHtmlAttr(bill.biltiNo)}</p>` : ''}
                    </div>` : ''}
                </div>

                <table style="width: 100%; border-collapse: collapse; margin-bottom: 20px; table-layout: fixed;">
                    <thead><tr style="background: #8b5cf6; color: #ffffff;">
                        <th style="padding: 8px 6px; font-size: 12px; font-weight: 700; text-align: left; width: 44%;">Description</th>
                        <th style="padding: 8px 4px; font-size: 12px; font-weight: 700; text-align: center; width: 10%;">Code</th>
                        <th style="padding: 8px 4px; font-size: 12px; font-weight: 700; text-align: right; width: 13%;">Qty</th>
                        <th style="padding: 8px 4px; font-size: 12px; font-weight: 700; text-align: right; width: 14%;">Rate</th>
                        <th style="padding: 8px 6px; font-size: 12px; font-weight: 700; text-align: right; width: 19%;">Total (NRS)</th>
                    </tr></thead>
                    <tbody>${rowsHtml}</tbody>
                </table>

                <table style="width: 100%; border-collapse: collapse; margin-top: 6px;">
                    <tr>
                        <td style="width: 44%; vertical-align: top; padding-right: 14px;">
                            ${(bill.billNotes && bill.billNotes.length > 0) ? `
                            <div style="padding: 10px 12px; background: #f8fafc; border-left: 3px solid #8b5cf6; border-radius: 4px;">
                                <p style="margin: 0 0 4px 0; font-size: 10px; font-weight: 700; color: #8892b0; text-transform: uppercase;">REMARKS / NOTES:</p>
                                ${bill.billNotes.map(n => `<p style="margin: 2px 0; font-size: 11.5px; color: #4a5280; font-family: monospace;">${escapeHtmlAttr(n.date ? n.date + ' ' : '')}${escapeHtmlAttr(n.text)}</p>`).join('')}
                            </div>` : ''}
                        </td>
                        <td style="width: 56%; vertical-align: top;">
                            <table style="width: 100%; border-collapse: collapse; font-size: 12.5px;">
                                <tr>
                                    <td style="padding: 4px 0; color: #4a5280;">Items Subtotal:</td>
                                    <td style="padding: 4px 0; text-align: right; font-weight: 700; color: #1a1f36;">NRS ${Math.round(computedItemsSub).toLocaleString('en-IN')}</td>
                                </tr>
                                ${parseFloat(bill.transport) > 0 ? `
                                <tr>
                                    <td style="padding: 4px 0; color: #4a5280;">Transport (+):</td>
                                    <td style="padding: 4px 0; text-align: right; color: #1a1f36;">NRS ${parseInt(bill.transport || 0, 10).toLocaleString('en-IN')}</td>
                                </tr>` : ''}
                                ${parseFloat(bill.discount) > 0 ? `
                                <tr>
                                    <td style="padding: 4px 0; color: #dc2626;">Discount (-):</td>
                                    <td style="padding: 4px 0; text-align: right; color: #dc2626;">NRS ${parseInt(bill.discount || 0, 10).toLocaleString('en-IN')}</td>
                                </tr>` : ''}
                                <tr style="background: #f8fafc; font-weight: 700;">
                                    <td style="padding: 6px 4px; color: #1a1f36;">Today's Bill:</td>
                                    <td style="padding: 6px 4px; text-align: right; color: #1a1f36;">NRS ${parseInt(bill.billAmount || 0, 10).toLocaleString('en-IN')}</td>
                                </tr>
                                <tr>
                                    <td style="padding: 4px 0; color: #4a5280;">Purano Baki (+):</td>
                                    <td style="padding: 4px 0; text-align: right; color: #4a5280;">NRS ${parseInt(bill.prevBalance || 0, 10).toLocaleString('en-IN')}</td>
                                </tr>
                                ${parseFloat(bill.totalPoka) > 0 ? `
                                <tr>
                                    <td style="padding: 4px 0; font-weight: 700; color: #4a5280;">📦 Total Poka:</td>
                                    <td style="padding: 4px 0; text-align: right; font-weight: 800; color: #dc2626;">${escapeHtmlAttr(bill.totalPoka)}</td>
                                </tr>` : ''}
                                <tr style="background: #f5f3ff; color: #8b5cf6; font-weight: 700;">
                                    <td style="padding: 6px 4px;">Jamma Total:</td>
                                    <td style="padding: 6px 4px; text-align: right;">NRS ${parseInt(bill.grandTotal || 0, 10).toLocaleString('en-IN')}</td>
                                </tr>
                                <tr style="color: #059669;">
                                    <td style="padding: 4px 0; font-weight: 600;">Nagad Paid (-):</td>
                                    <td style="padding: 4px 0; text-align: right; font-weight: 700;">NRS ${parseInt(bill.paid || 0, 10).toLocaleString('en-IN')}</td>
                                </tr>
                                <tr style="background: #fee2e2; color: #dc2626; font-size: 14px; font-weight: 800;">
                                    <td style="padding: 7px 4px;">Remaining Baki:</td>
                                    <td style="padding: 7px 4px; text-align: right;">NRS ${parseInt(bill.remaining || 0, 10).toLocaleString('en-IN')}</td>
                                </tr>
                            </table>
                        </td>
                    </tr>
                </table>
            </div>
            <table style="width: 100%; margin-top: 35px; border-collapse: collapse;">
                <tr>
                    <td style="width: 50%; vertical-align: bottom;">
                        <div style="width: 170px; text-align: left;">
                            <div style="border-top: 1px dashed #cbd5e1; padding-top: 6px; font-size: 10.5px; color: #94a3b8; text-transform: uppercase;">Customer Signature</div>
                        </div>
                    </td>
                    <td style="width: 50%; vertical-align: bottom; text-align: right;">
                        <div style="width: 210px; margin-left: auto; text-align: center;">
                            <img id="bill-sig-img" src="${sigSrc}" style="width: 190px; height: 60px; object-fit: contain; display: ${sigDisplay}; margin-bottom: 2px;" />
                            <button id="sign-btn" onclick="openSignaturePad()" style="width: 100%; padding: 8px 0; border: 1.5px dashed #cbd5e1; background: #f8fafc; border-radius: 6px; cursor: pointer; margin-bottom: 4px; color: #64748b; font-weight: 700; font-size: 11px; font-family: inherit;">${signBtnLabel}</button>
                            <div style="border-top: 1px solid #cbd5e1; padding-top: 4px; font-size: 10.5px; color: #64748b; text-transform: uppercase;">Authorized Signature & Stamp</div>
                        </div>
                    </td>
                </tr>
            </table>
        </div>
    </div>`;
    document.getElementById('preview-body').innerHTML = htmlString;
    document.getElementById('preview-modal').classList.add('open');
};

function v47SetPreviewFooterMode(readOnly) {
    const footer = document.querySelector('#preview-modal .modal-footer');
    if (!footer) return;
    const autoSigLabel = v47AutoSigEnabled ? '✍️ Auto-Sign: ON' : '✍️ Auto-Sign: OFF';

    if (readOnly) {
        footer.innerHTML = `
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
                <button class="btn btn-ghost btn-sm" id="v47-autosig-btn" onclick="v47ToggleAutoSig()">${autoSigLabel}</button>
                <button class="btn btn-ghost btn-sm" onclick="clearSignature()">🧹 Hide Sig</button>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
                <button class="btn btn-ghost" onclick="closeModal('preview-modal')">Close</button>
                <button class="btn btn-green" onclick="v47ExportReadOnlyBill('share')">📤 Share WA</button>
                <button class="btn btn-ghost" onclick="v47ExportReadOnlyBill('pdf')">📄 PDF</button>
                <button class="btn btn-primary" onclick="v47ExportReadOnlyBill('png')">🖼️ Save PNG</button>
            </div>
        `;
    } else {
        footer.innerHTML = `
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
                <button class="btn btn-ghost btn-sm" id="v47-autosig-btn" onclick="v47ToggleAutoSig()">${autoSigLabel}</button>
                <button class="btn btn-ghost btn-sm" onclick="clearSignature()">🧹 Hide Sig</button>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
                <button class="btn btn-ghost" onclick="closeModal('preview-modal')">Cancel</button>
                <button class="btn btn-green" onclick="confirmAndShareNative()" id="share-btn-text">📤 Save & Share WA</button>
                <button class="btn btn-ghost" onclick="confirmAndDownloadPDF()" id="pdf-dl-btn-text">📄 Save & PDF</button>
                <button class="btn btn-primary" onclick="confirmAndDownload()" id="confirm-btn-text">💾 Confirm & PNG</button>
            </div>
        `;
    }
}

const _v46PreviewBill = previewBill;
previewBill = function() {
    v47PreviewReadOnlyBill = null;
    v47SetPreviewFooterMode(false);
    _v46PreviewBill();
};

function v47PreviewExistingBill(key) {
    const bill = allBills.find(b => b.key === key);
    if (!bill) return;
    v47PreviewReadOnlyBill = bill;
    closeModal('bill-modal');
    v47SetPreviewFooterMode(true);
    generatePreviewHTML(bill);
}

function v47ExportReadOnlyBill(mode) {
    if (!v47PreviewReadOnlyBill || isExporting) return;
    isExporting = true;
    const b = v47PreviewReadOnlyBill;
    const targetElement = document.getElementById('actual-bill-to-render');
    const signBtnNode = targetElement ? targetElement.querySelector('#sign-btn') : null;
    const prevDisplay = signBtnNode ? signBtnNode.style.display : '';
    if (signBtnNode) signBtnNode.style.display = 'none';

    const safeCust = (b.customer || 'Invoice').replace(/[^a-zA-Z0-9]/g, '_');
    const done = () => {
        if (signBtnNode) signBtnNode.style.display = prevDisplay;
        isExporting = false;
    };

    if (mode === 'png') {
        downloadElementAsImage(targetElement, `Invoice-${b.invoiceNum}-${safeCust}.png`, done);
    } else if (mode === 'pdf') {
        downloadElementAsPDF(targetElement, `Invoice-${b.invoiceNum}-${safeCust}.pdf`, done);
    } else if (mode === 'share') {
        const caption = `🏪 Rabi Kapada Pasal\n📄 Invoice #${b.invoiceNum}\n👤 ${b.customer}\n🧾 Bill: NRS ${parseInt(b.billAmount || 0, 10).toLocaleString('en-IN')}\n🔴 Baki: NRS ${parseInt(b.remaining || 0, 10).toLocaleString('en-IN')}`;
        shareElementAsImageNative(targetElement, `Invoice-${b.invoiceNum}-${safeCust}.png`, caption, done);
    }
}

const _v46CommitBill = commitPendingBillToDatabase;
commitPendingBillToDatabase = function() {
    if (!pendingBill) return;
    if (!editBillKey) {
        const safeInv = v47GetSafeNextInvoiceNumber();
        pendingBill.invoiceNum = safeInv;
        cloudNextInvoice = safeInv;
    }
    _v46CommitBill();
    if (!editBillKey && fbReady && db) {
        const nextVal = cloudNextInvoice;
        try {
            db.ref('nwh/nextInvoiceNumber').transaction(cur => {
                const curNum = parseInt(cur, 10) || 1001;
                return Math.max(curNum, nextVal);
            });
        } catch (e) {}
    }
    v47ScheduleSnapshotSave();
};

// ============================================================
// 7. FAST PAGINATION (HISTORY) + DUE-ONLY / SORT (LEDGER)
// ============================================================
filterHistory = function() {
    v47HistoryLimit = 50;
    renderHistory();
};

renderHistory = function() {
    const c = document.getElementById('history-container');
    if (!c) return;
    if (!allBills || !allBills.length) { c.innerHTML = `<div class="empty-state">No bills yet</div>`; return; }

    const q = (document.getElementById('history-search')?.value || '').trim().toLowerCase();
    const reversed = allBills.slice().reverse();
    const filtered = q
        ? reversed.filter(b =>
            String(b.invoiceNum || '').toLowerCase().includes(q) ||
            String(b.customer || '').toLowerCase().includes(q) ||
            String(b.transportName || '').toLowerCase().includes(q) ||
            String(b.vatBillNo || '').toLowerCase().includes(q) ||
            String(b.date || '').toLowerCase().includes(q)
        )
        : reversed;

    if (!filtered.length) {
        c.innerHTML = `<div class="empty-state">No matching bills</div>`;
        return;
    }

    const slice = filtered.slice(0, v47HistoryLimit);
    const frag = document.createDocumentFragment();
    const table = document.createElement('table');
    table.className = 'h-table';
    table.innerHTML = `<thead><tr><th>#</th><th>Customer</th><th>Bill</th><th>Paid</th><th>Baki</th></tr></thead>`;
    const tbody = document.createElement('tbody');

    slice.forEach(b => {
        const baki = parseInt(b.remaining, 10) || 0;
        const tr = document.createElement('tr');
        tr.onclick = () => showBillDetail(b.key);
        tr.innerHTML = `
            <td><span style="font-weight:700;color:var(--accent)">#${escapeHtmlAttr(b.invoiceNum)}</span><br><span style="font-size:10px">${escapeHtmlAttr(b.date)}</span></td>
            <td><strong>${escapeHtmlAttr(b.customer)}</strong>${b.transportName ? `<br><span style="font-size:10px;color:var(--text3);">🚚 ${escapeHtmlAttr(b.transportName)}</span>` : ''}</td>
            <td>NRS ${parseInt(b.billAmount || 0, 10).toLocaleString('en-IN')}</td>
            <td style="color:var(--green)">${parseInt(b.paid || 0, 10).toLocaleString('en-IN')}</td>
            <td><span class="badge ${baki > 0 ? 'b-red' : 'b-green'}">${baki.toLocaleString('en-IN')}</span></td>
        `;
        tbody.appendChild(tr);
    });

    table.appendChild(tbody);
    frag.appendChild(table);

    if (filtered.length > v47HistoryLimit) {
        const moreWrap = document.createElement('div');
        moreWrap.style.cssText = 'padding:12px;text-align:center;';
        const btn = document.createElement('button');
        btn.className = 'btn btn-ghost btn-sm';
        btn.innerText = `⬇️ Load More (${filtered.length - v47HistoryLimit} remaining)`;
        btn.onclick = () => { v47HistoryLimit += 50; renderHistory(); };
        moreWrap.appendChild(btn);
        frag.appendChild(moreWrap);
    }

    c.innerHTML = '';
    c.appendChild(frag);
};

filterLedger = function() {
    v47LedgerLimit = 50;
    renderLedger();
};

function v47SetLedgerDueFilter(dueOnly) {
    v47LedgerDueOnly = dueOnly;
    v47LedgerLimit = 50;
    v47UpdateLedgerControlsUI();
    renderLedger();
}

function v47ToggleLedgerSort() {
    v47LedgerSort = v47LedgerSort === 'baki' ? 'name' : 'baki';
    v47LedgerLimit = 50;
    v47UpdateLedgerControlsUI();
    renderLedger();
}

function v47UpdateLedgerControlsUI() {
    const dueBtn = document.getElementById('v47-led-due');
    const allBtn = document.getElementById('v47-led-all');
    const sortBtn = document.getElementById('v47-led-sort');
    if (dueBtn && allBtn) {
        dueBtn.className = v47LedgerDueOnly ? 'btn btn-primary btn-sm' : 'btn btn-ghost btn-sm';
        allBtn.className = !v47LedgerDueOnly ? 'btn btn-primary btn-sm' : 'btn btn-ghost btn-sm';
    }
    if (sortBtn) {
        sortBtn.innerText = v47LedgerSort === 'baki' ? '↕️ Highest Baki' : '↕️ A–Z';
    }
}

renderLedger = function(resetLimit = false) {
    if (resetLimit) v47LedgerLimit = 50;
    const c = document.getElementById('ledger-container');
    if (!c) return;

    const allCustNames = new Set(Object.keys(cloudCustomers || {}));
    if (Array.isArray(allBills)) {
        allBills.forEach(b => { if (b && b.customer) allCustNames.add(b.customer); });
    }
    if (!allCustNames.size) { c.innerHTML = `<div class="empty-state">No customers yet</div>`; return; }

    let totalMarketBaki = 0;
    const records = [];
    allCustNames.forEach(name => {
        const cu = cloudCustomers[name] || {};
        const baki = getCustomerTrueBalance(name);
        if (baki > 0) totalMarketBaki += baki;
        records.push({ name, phone: cu.phone || '', baki });
    });

    const totalBadge = document.getElementById('ledger-total-badge');
    if (totalBadge) {
        totalBadge.innerText = `Total Due: NRS ${Math.round(totalMarketBaki).toLocaleString('en-IN')}`;
    }

    const q = (document.getElementById('ledger-search')?.value || '').trim().toLowerCase();
    let visible = records;
    if (q) {
        visible = records.filter(r => r.name.toLowerCase().includes(q) || r.phone.toLowerCase().includes(q));
    } else if (v47LedgerDueOnly) {
        visible = records.filter(r => r.baki > 0);
    }

    if (v47LedgerSort === 'baki') {
        visible.sort((a, b) => (b.baki - a.baki) || a.name.localeCompare(b.name));
    } else {
        visible.sort((a, b) => a.name.localeCompare(b.name));
    }

    if (!visible.length) {
        c.innerHTML = `<div class="empty-state">${v47LedgerDueOnly && !q ? '🎉 No pending dues! Tap "All" to view cleared customers.' : 'No matching customers'}</div>`;
        return;
    }

    const slice = visible.slice(0, v47LedgerLimit);
    const frag = document.createDocumentFragment();

    slice.forEach(r => {
        const div = document.createElement('div');
        div.className = 'ledger-card';
        div.onclick = () => showCustDetail(r.name);
        div.innerHTML = `<div style="flex:1; pointer-events:none;"><div class="lc-name">${escapeHtmlAttr(r.name)}</div><div class="lc-phone" style="margin-top:2px;">${escapeHtmlAttr(r.phone || '—')}</div></div><div style="text-align:right; pointer-events:none;"><div class="lc-baki ${r.baki > 0 ? 'due' : 'ok'}">NRS ${Math.round(r.baki).toLocaleString('en-IN')}</div><span class="badge ${r.baki > 0 ? 'b-red' : 'b-green'}">${r.baki > 0 ? 'Due' : 'Cleared'}</span></div>`;
        frag.appendChild(div);
    });

    if (visible.length > v47LedgerLimit) {
        const moreWrap = document.createElement('div');
        moreWrap.style.cssText = 'padding:10px;text-align:center;';
        const btn = document.createElement('button');
        btn.className = 'btn btn-ghost btn-sm';
        btn.innerText = `⬇️ Load More (${visible.length - v47LedgerLimit} remaining)`;
        btn.onclick = () => { v47LedgerLimit += 50; renderLedger(); };
        moreWrap.appendChild(btn);
        frag.appendChild(moreWrap);
    }

    c.innerHTML = '';
    c.appendChild(frag);
};

// ============================================================
// 8. ENHANCED BILL DETAIL & CUSTOMER DETAIL (NEW BILL / EDIT / MERGE)
// ============================================================
const _v46ShowBillDetail = showBillDetail;
showBillDetail = function(key) {
    _v46ShowBillDetail(key);
    const body = document.getElementById('modal-body');
    if (!body || document.getElementById('v47-view-png-btn')) return;
    const btn = document.createElement('button');
    btn.id = 'v47-view-png-btn';
    btn.className = 'btn btn-primary';
    btn.style.cssText = 'width:100%;justify-content:center;margin-top:10px;';
    btn.innerText = '🖼️ View / PNG / PDF / Share Bill';
    btn.onclick = () => v47PreviewExistingBill(key);
    body.appendChild(btn);
};

const _v46ShowCustDetail = showCustDetail;
showCustDetail = function(name) {
    _v46ShowCustDetail(name);
    const body = document.getElementById('modal-body');
    if (!body || document.getElementById('v47-cust-actions')) return;

    const bar = document.createElement('div');
    bar.id = 'v47-cust-actions';
    bar.style.cssText = 'display:flex;gap:6px;margin-top:10px;flex-wrap:wrap;';
    bar.innerHTML = `
        <button class="btn btn-primary btn-sm" style="flex:1.2;" onclick="v47StartNewBillForCustomer('${escapeJsStr(name)}')">🧾 New Bill</button>
        <button class="btn btn-ghost btn-sm" style="flex:1;" onclick="v47OpenEditCustomer('${escapeJsStr(name)}')">✏️ Edit Info</button>
        <button class="btn btn-ghost btn-sm" style="flex:1;" onclick="v47OpenMergeCustomer('${escapeJsStr(name)}')">🔗 Merge</button>
    `;
    const firstBtn = body.querySelector('button');
    if (firstBtn) body.insertBefore(bar, firstBtn);
    else body.appendChild(bar);
};

function v47StartNewBillForCustomer(name) {
    if (hasRealFormContent() && !confirm(`Start a fresh invoice for "${name}"? Any unsaved entries on the form will be cleared.`)) {
        return;
    }
    resetFormInputsSilently();
    document.getElementById('customer-name').value = name;
    triggerCustomerAutoFill();
    closeModal('bill-modal');
    switchTab('invoice');
    setTimeout(() => {
        const firstDesc = document.querySelector('#invoice-items .item-desc');
        if (firstDesc) firstDesc.focus();
    }, 150);
}

function v47OpenEditCustomer(oldName) {
    const cu = cloudCustomers[oldName] || {};
    document.getElementById('v47-ec-old').value = oldName;
    document.getElementById('v47-ec-name').value = oldName;
    document.getElementById('v47-ec-phone').value = cu.phone || '';
    document.getElementById('v47-ec-addr').value = cu.address || '';
    closeModal('bill-modal');
    document.getElementById('v47-edit-cust-modal').classList.add('open');
}

function v47SaveEditedCustomer() {
    const oldName = document.getElementById('v47-ec-old').value;
    const newName = sanitizeCustomerKey(document.getElementById('v47-ec-name').value);
    const phone = document.getElementById('v47-ec-phone').value.trim();
    const address = document.getElementById('v47-ec-addr').value.trim();

    if (!newName) { alert('Customer name cannot be empty.'); return; }

    if (newName !== oldName) {
        const existingMatch = findMatchedCustomerKey(newName);
        if (existingMatch && existingMatch !== oldName) {
            alert(`"${existingMatch}" already exists! Use "🔗 Merge" instead to combine two duplicate accounts.`);
            return;
        }
        cloudCustomers[newName] = { ...(cloudCustomers[oldName] || { balance: '0', openingBalance: '0' }), phone, address };
        delete cloudCustomers[oldName];

        allBills.forEach(b => {
            if (b && b.customer === oldName) {
                b.customer = newName;
                if (phone) b.phone = phone;
                if (address) b.address = address;
                allBillsMap.set(b.key, b);
                queueDatabaseWrite('nwh/bills/' + b.key + '/customer', 'set', newName);
            }
        });
        allPokas.forEach(p => {
            if (p && p.customer === oldName) {
                p.customer = newName;
                allPokasMap.set(p.key, p);
                queueDatabaseWrite('nwh/pokas/' + p.key + '/customer', 'set', newName);
            }
        });

        queueDatabaseWrite('nwh/customers/' + newName, 'set', cloudCustomers[newName]);
        queueDatabaseWrite('nwh/customers/' + oldName, 'remove', null);
        recalculateCustomerLedger(newName);
    } else {
        if (!cloudCustomers[oldName]) cloudCustomers[oldName] = { balance: '0', openingBalance: '0' };
        cloudCustomers[oldName].phone = phone;
        cloudCustomers[oldName].address = address;
        queueDatabaseWrite('nwh/customers/' + oldName, 'set', cloudCustomers[oldName]);
    }

    closeModal('v47-edit-cust-modal');
    scheduleRender();
    schedulePokaRender();
    alert(`✅ Updated ${newName}`);
}

function v47OpenMergeCustomer(sourceName) {
    const srcBills = getCustomerBillsChronological(sourceName);
    document.getElementById('v47-merge-source').value = sourceName;
    document.getElementById('v47-merge-info').innerHTML = `Moving <strong>${srcBills.length} bill(s)</strong> from <strong>${escapeHtmlAttr(sourceName)}</strong> into:`;

    const sel = document.getElementById('v47-merge-target');
    const names = Array.from(new Set([
        ...Object.keys(cloudCustomers || {}),
        ...allBills.map(b => b && b.customer).filter(Boolean)
    ])).filter(n => n !== sourceName).sort();

    sel.innerHTML = '<option value="">-- Select Target Customer --</option>' +
        names.map(n => `<option value="${escapeHtmlAttr(n)}">${escapeHtmlAttr(n)}</option>`).join('');

    closeModal('bill-modal');
    document.getElementById('v47-merge-modal').classList.add('open');
}

function v47ConfirmMergeCustomer() {
    const sourceName = document.getElementById('v47-merge-source').value;
    const targetName = document.getElementById('v47-merge-target').value;
    if (!sourceName || !targetName || sourceName === targetName) {
        alert('Select a target customer to merge into.');
        return;
    }

    const srcBills = getCustomerBillsChronological(sourceName);
    const tgtBills = getCustomerBillsChronological(targetName);
    if (!confirm(`Merge "${sourceName}" (${srcBills.length} bills) into "${targetName}"?\n\n"${sourceName}" will be deleted and all bills + balances will combine under "${targetName}".`)) {
        return;
    }

    const srcCu = cloudCustomers[sourceName] || {};
    const tgtCu = cloudCustomers[targetName] || { balance: '0', openingBalance: '0' };

    const combinedOpen = getCustomerOpeningBalance(targetName, tgtBills) + getCustomerOpeningBalance(sourceName, srcBills);
    tgtCu.openingBalance = String(Math.round(combinedOpen));
    if (!tgtCu.phone && srcCu.phone) tgtCu.phone = srcCu.phone;
    if (!tgtCu.address && srcCu.address) tgtCu.address = srcCu.address;
    if (srcCu.customRates) {
        tgtCu.customRates = { ...srcCu.customRates, ...(tgtCu.customRates || {}) };
    }
    cloudCustomers[targetName] = tgtCu;
    delete cloudCustomers[sourceName];

    srcBills.forEach(b => {
        b.customer = targetName;
        allBillsMap.set(b.key, b);
        queueDatabaseWrite('nwh/bills/' + b.key + '/customer', 'set', targetName);
    });
    allPokas.forEach(p => {
        if (p && p.customer === sourceName) {
            p.customer = targetName;
            allPokasMap.set(p.key, p);
            queueDatabaseWrite('nwh/pokas/' + p.key + '/customer', 'set', targetName);
        }
    });

    queueDatabaseWrite('nwh/customers/' + targetName, 'set', tgtCu);
    queueDatabaseWrite('nwh/customers/' + sourceName, 'remove', null);

    forceRenderAll();
    const finalBal = recalculateCustomerLedger(targetName);
    scheduleRender();
    schedulePokaRender();

    closeModal('v47-merge-modal');
    alert(`✅ Merged into ${targetName}!\nCombined Baki: NRS ${finalBal.toLocaleString('en-IN')}`);
}

// ============================================================
// 9. KEYBOARD ENTER / NEXT FLOW IN INVOICE ITEMS TABLE
// ============================================================
function v47InitKeyboardFlow() {
    const tbody = document.getElementById('invoice-items');
    if (!tbody || tbody.dataset.v47KeyBound === '1') return;
    tbody.dataset.v47KeyBound = '1';

    tbody.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return;
        const el = e.target;
        const row = el.closest('tr');
        if (!row) return;

        if (el.classList.contains('item-desc')) {
            e.preventDefault();
            row.querySelector('.qty')?.focus();
        } else if (el.classList.contains('qty')) {
            e.preventDefault();
            row.querySelector('.rate')?.focus();
        } else if (el.classList.contains('rate')) {
            e.preventDefault();
            let nextRow = row.nextElementSibling;
            if (!nextRow) {
                addRow();
                nextRow = tbody.lastElementChild;
            }
            nextRow?.querySelector('.item-desc')?.focus();
        }
    });
}

const _v46AddRow = addRow;
addRow = function(desc = '', qty = '', rate = '', code = '') {
    _v46AddRow(desc, qty, rate, code);
    const lastRow = document.getElementById('invoice-items')?.lastElementChild;
    if (lastRow) {
        lastRow.querySelectorAll('.item-desc, .qty, .rate').forEach(inp => inp.setAttribute('enterkeyhint', 'next'));
        if (desc && !rate) v47UpdateRowRateHint(lastRow);
    }
};

// ============================================================
// 10. FULL JSON BACKUP / RESTORE + CSV EXPORTS
// ============================================================
function v47OpenBackupModal() {
    const statsEl = document.getElementById('v47-backup-stats');
    if (statsEl) {
        statsEl.innerText = `${allBills.length} Bills • ${Object.keys(cloudCustomers || {}).length} Customers • ${getNormalizedCatalog().length} Catalog Items • ${allPokas.length} Pokas`;
    }
    document.getElementById('v47-backup-modal').classList.add('open');
}

function v47ExportJSONBackup() {
    const data = {
        app: 'Rabi Kapada Pasal Cloud Billing',
        version: '47.3',
        exportedAt: new Date().toISOString(),
        nextInvoiceNumber: cloudNextInvoice,
        customers: cloudCustomers || {},
        bills: Object.fromEntries(Array.from(allBillsMap.entries()).map(([k, v]) => {
            const copy = { ...v };
            delete copy.key;
            return [k, copy];
        })),
        pokas: Object.fromEntries(Array.from(allPokasMap.entries()).map(([k, v]) => {
            const copy = { ...v };
            delete copy.key;
            return [k, copy];
        })),
        inventory: getNormalizedCatalog()
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    triggerBlobDownload(blob, `RabiKapada_Backup_${todayStr}.json`);
}

function v47HandleJSONRestore(event) {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (e) => {
        event.target.value = '';
        try {
            const data = JSON.parse(e.target.result);
            if (!data || (typeof data.bills !== 'object' && typeof data.customers !== 'object')) {
                alert('⚠️ Invalid backup file.');
                return;
            }
            const billCount = data.bills ? Object.keys(data.bills).length : 0;
            const custCount = data.customers ? Object.keys(data.customers).length : 0;
            const invArr = Array.isArray(data.inventory)
                ? data.inventory
                : (data.inventory && typeof data.inventory === 'object' ? Object.values(data.inventory) : []);

            if (!confirm(`Restore backup from "${file.name}"?\n\n• Bills: ${billCount}\n• Customers: ${custCount}\n• Catalog Items: ${invArr.length}\n\nThis will overwrite current cloud records with this backup.`)) {
                return;
            }

            if (data.customers) {
                cloudCustomers = data.customers;
                queueDatabaseWrite('nwh/customers', 'set', cloudCustomers);
            }
            if (data.bills) {
                allBillsMap.clear();
                Object.entries(data.bills).forEach(([k, b]) => allBillsMap.set(k, { key: k, ...b }));
                queueDatabaseWrite('nwh/bills', 'set', data.bills);
            }
            if (data.pokas) {
                allPokasMap.clear();
                Object.entries(data.pokas).forEach(([k, p]) => allPokasMap.set(k, { key: k, ...p }));
                queueDatabaseWrite('nwh/pokas', 'set', data.pokas);
            }
            if (invArr.length > 0) {
                inventoryList = invArr;
                inventoryLoadedFromCloud = true;
                const keyedInv = {};
                getNormalizedCatalog().forEach(it => { keyedInv[v47MakeCatalogKey(it.name)] = it; });
                safeSetLocal('nwh_inventory', JSON.stringify(inventoryList));
                renderInventory();
                renderInventoryCatalog();
                buildCategoryFilters();
                queueDatabaseWrite('nwh/inventory', 'set', keyedInv);
            }
            if (data.nextInvoiceNumber) {
                cloudNextInvoice = parseInt(data.nextInvoiceNumber, 10) || 1001;
                safeSetLocal('nwh_next_inv', String(cloudNextInvoice));
                queueDatabaseWrite('nwh/nextInvoiceNumber', 'set', cloudNextInvoice);
            }

            forceRenderAll();
            forceRenderPokas();
            closeModal('v47-backup-modal');
            alert('✅ Backup restored and queued for cloud sync!');
        } catch (err) {
            alert('⚠️ Could not parse backup file: ' + err.message);
        }
    };
    reader.readAsText(file);
}

function v47CsvCell(val) {
    const s = String(val === undefined || val === null ? '' : val);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function v47ExportBillsCSV() {
    const header = ['Invoice #', 'Date (AD)', 'Date (BS)', 'VAT Bill #', 'Customer', 'Phone', 'Transport', 'Bilti #', 'Total Poka', 'Items', 'Bill Amount', 'Purano Baki', 'Grand Total', 'Paid', 'Remaining Baki'];
    const rows = [header.map(v47CsvCell).join(',')];

    allBills.forEach(b => {
        const itemsTxt = (b.items || []).map(it => `${it.desc} (${it.qty}x${it.rate})`).join(' | ');
        rows.push([
            b.invoiceNum, b.date, b.dateBS || '', b.vatBillNo || '', b.customer,
            b.phone || '', b.transportName || '', b.biltiNo || '', b.totalPoka || 0,
            itemsTxt, b.billAmount || 0, b.prevBalance || 0, b.grandTotal || 0,
            b.paid || 0, b.remaining || 0
        ].map(v47CsvCell).join(','));
    });

    const blob = new Blob(['\uFEFF' + rows.join('\n')], { type: 'text/csv;charset=utf-8;' });
    triggerBlobDownload(blob, `RabiKapada_Bills_${todayStr}.csv`);
}

function v47ExportLedgerCSV() {
    const header = ['Customer', 'Phone', 'Address', 'Opening Baki', 'Total Billed', 'Total Paid', 'Closing Baki', 'Status'];
    const rows = [header.map(v47CsvCell).join(',')];

    const names = Array.from(new Set([
        ...Object.keys(cloudCustomers || {}),
        ...allBills.map(b => b && b.customer).filter(Boolean)
    ])).sort();

    names.forEach(name => {
        const cu = cloudCustomers[name] || {};
        const custBills = getCustomerBillsChronological(name);
        const openBal = getCustomerOpeningBalance(name, custBills);
        const billed = custBills.reduce((s, b) => s + (parseFloat(b.billAmount) || 0), 0);
        const paid = custBills.reduce((s, b) => s + (parseFloat(b.paid) || 0), 0);
        const closing = getCustomerTrueBalance(name);
        rows.push([
            name, cu.phone || '', cu.address || '', Math.round(openBal),
            Math.round(billed), Math.round(paid), Math.round(closing),
            closing > 0 ? 'Due' : 'Cleared'
        ].map(v47CsvCell).join(','));
    });

    const blob = new Blob(['\uFEFF' + rows.join('\n')], { type: 'text/csv;charset=utf-8;' });
    triggerBlobDownload(blob, `RabiKapada_Ledger_${todayStr}.csv`);
}

// ============================================================
// 11. UNIFIED UI, STYLES & MODALS INJECTION + STARTUP HOOKS
// ============================================================
function v47InjectUI() {
    const navSub = document.getElementById('nav-sub');
    if (navSub) navSub.innerText = 'Cloud Billing v47.3';

    const invCardTitle = document.querySelector('#panel-inventory .card-title');
    if (invCardTitle) invCardTitle.innerText = '🏷️ Product Catalog';

    if (!document.getElementById('v47-all-styles')) {
        const style = document.createElement('style');
        style.id = 'v47-all-styles';
        style.textContent = `
            .top-nav {
                height: auto !important;
                min-height: 56px !important;
                padding: 8px 10px !important;
                gap: 6px !important;
            }
            .nav-brand {
                gap: 8px !important;
                min-width: 0 !important;
                flex: 1 1 auto !important;
            }
            .nav-logo {
                width: 32px !important;
                height: 32px !important;
                font-size: 16px !important;
                flex-shrink: 0 !important;
            }
            .nav-title {
                font-size: 0.88rem !important;
                line-height: 1.15 !important;
                white-space: nowrap !important;
                overflow: hidden !important;
                text-overflow: ellipsis !important;
            }
            .nav-sub {
                font-size: 0.64rem !important;
                line-height: 1.15 !important;
                white-space: nowrap !important;
            }
            .nav-actions {
                gap: 5px !important;
                flex-shrink: 0 !important;
            }
            .nav-actions .btn-icon {
                width: 30px !important;
                height: 30px !important;
                font-size: 13px !important;
            }
            .nav-actions .lang-btn {
                padding: 4px 7px !important;
                font-size: 0.68rem !important;
            }
            .nav-actions .sync-badge {
                padding: 3px 7px !important;
                font-size: 0.66rem !important;
                white-space: nowrap !important;
            }
            .suggestion-bar {
                flex-wrap: nowrap !important;
                overflow-x: auto !important;
                overflow-y: hidden !important;
                align-items: center !important;
                padding: 8px 10px !important;
                gap: 7px !important;
                max-height: 54px !important;
                -webkit-overflow-scrolling: touch;
                box-shadow: 0 -4px 16px rgba(0, 0, 0, 0.25);
            }
            .suggestion-bar .s-btn {
                flex: 0 0 auto !important;
                padding: 7px 12px !important;
                font-size: 0.8rem !important;
                line-height: 1.2 !important;
            }
            .suggestion-bar .cat-filters {
                display: inline-flex !important;
                align-items: center !important;
                width: auto !important;
                margin-bottom: 0 !important;
                padding-right: 8px !important;
                border-right: 1px solid rgba(255, 255, 255, 0.2);
                flex: 0 0 auto !important;
                overflow: visible !important;
            }
            #new-item-rate-input {
                display: none !important;
            }
            .rate.v47-has-rate-hint::placeholder {
                color: var(--green) !important;
                opacity: 0.85 !important;
                font-size: 0.72rem !important;
                font-weight: 700 !important;
            }
        `;
        document.head.appendChild(style);
    }

    if (window.visualViewport && !window._v47VVBound) {
        window._v47VVBound = true;
        window.visualViewport.addEventListener('resize', v47PositionSuggestionBarAboveKeyboard);
        window.visualViewport.addEventListener('scroll', v47PositionSuggestionBarAboveKeyboard);
    }

    const navActions = document.querySelector('.nav-actions');
    if (navActions && !document.getElementById('v47-backup-btn')) {
        const bBtn = document.createElement('button');
        bBtn.id = 'v47-backup-btn';
        bBtn.className = 'btn-icon';
        bBtn.title = 'Backup & CSV Export';
        bBtn.innerText = '💾';
        bBtn.onclick = v47OpenBackupModal;
        navActions.insertBefore(bBtn, document.getElementById('dark-btn') || null);
    }

    const ledgerBody = document.querySelector('#panel-ledger .card-body');
    if (ledgerBody && !document.getElementById('v47-ledger-controls')) {
        const ctrl = document.createElement('div');
        ctrl.id = 'v47-ledger-controls';
        ctrl.className = 'no-print';
        ctrl.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:10px;flex-wrap:wrap;';
        ctrl.innerHTML = `
            <div style="display:flex;gap:6px;">
                <button id="v47-led-due" class="btn btn-primary btn-sm" onclick="v47SetLedgerDueFilter(true)">🔴 Due Only</button>
                <button id="v47-led-all" class="btn btn-ghost btn-sm" onclick="v47SetLedgerDueFilter(false)">👥 All</button>
            </div>
            <button id="v47-led-sort" class="btn btn-ghost btn-sm" onclick="v47ToggleLedgerSort()">↕️ Highest Baki</button>
        `;
        ledgerBody.prepend(ctrl);
        v47UpdateLedgerControlsUI();
    }

    if (!document.getElementById('v47-backup-modal')) {
        const modalsHtml = `
        <div class="modal-overlay" id="v47-backup-modal" style="z-index:450;">
          <div class="modal" style="max-width:420px;">
            <div class="modal-header">
              <div class="modal-title">💾 Backup, Restore & CSV Export</div>
              <button class="close-btn" onclick="closeModal('v47-backup-modal')">✕</button>
            </div>
            <div class="modal-body">
              <div id="v47-backup-stats" style="font-size:0.78rem;color:var(--text2);background:var(--surface2);padding:10px;border-radius:8px;margin-bottom:14px;text-align:center;"></div>
              <div class="sec-div">Full Cloud Backup (JSON)</div>
              <button class="btn btn-primary" style="width:100%;margin-bottom:8px;" onclick="v47ExportJSONBackup()">⬇️ Download Full Backup (.json)</button>
              <input type="file" id="v47-restore-inp" accept=".json,application/json" style="display:none;" onchange="v47HandleJSONRestore(event)">
              <button class="btn btn-ghost" style="width:100%;margin-bottom:14px;" onclick="document.getElementById('v47-restore-inp').click()">⬆️ Restore from Backup (.json)</button>
              <div class="sec-div">Spreadsheet Exports (Excel / Sheets)</div>
              <div style="display:flex;gap:8px;">
                <button class="btn btn-green" style="flex:1;" onclick="v47ExportBillsCSV()">📊 Bills CSV</button>
                <button class="btn btn-green" style="flex:1;" onclick="v47ExportLedgerCSV()">👥 Ledger CSV</button>
              </div>
            </div>
          </div>
        </div>

        <div class="modal-overlay" id="v47-failed-modal" style="z-index:460;">
          <div class="modal" style="max-width:440px;">
            <div class="modal-header">
              <div class="modal-title">⚠️ Failed Cloud Syncs</div>
              <button class="close-btn" onclick="closeModal('v47-failed-modal')">✕</button>
            </div>
            <div class="modal-body" id="v47-failed-body"></div>
            <div class="modal-footer" style="display:flex;gap:8px;justify-content:flex-end;">
              <button class="btn btn-red btn-sm" onclick="v47ClearFailedWrites()">🗑️ Clear Log</button>
              <button class="btn btn-primary btn-sm" onclick="v47RetryFailedWrites()">🔄 Retry All</button>
            </div>
          </div>
        </div>

        <div class="modal-overlay" id="v47-edit-cust-modal" style="z-index:460;">
          <div class="modal" style="max-width:400px;">
            <div class="modal-header">
              <div class="modal-title">✏️ Edit Customer Info</div>
              <button class="close-btn" onclick="closeModal('v47-edit-cust-modal')">✕</button>
            </div>
            <div class="modal-body">
              <input type="hidden" id="v47-ec-old">
              <div class="sec-div">Customer Name</div>
              <input type="text" class="inp" id="v47-ec-name" style="margin-bottom:10px;">
              <div class="sec-div">Phone Number</div>
              <input type="text" class="inp" id="v47-ec-phone" style="margin-bottom:10px;">
              <div class="sec-div">Address</div>
              <input type="text" class="inp" id="v47-ec-addr" style="margin-bottom:14px;">
              <button class="btn btn-primary" style="width:100%;" onclick="v47SaveEditedCustomer()">💾 Save Changes</button>
            </div>
          </div>
        </div>

        <div class="modal-overlay" id="v47-merge-modal" style="z-index:460;">
          <div class="modal" style="max-width:420px;">
            <div class="modal-header">
              <div class="modal-title">🔗 Merge Duplicate Customer</div>
              <button class="close-btn" onclick="closeModal('v47-merge-modal')">✕</button>
            </div>
            <div class="modal-body">
              <input type="hidden" id="v47-merge-source">
              <p id="v47-merge-info" style="font-size:0.84rem;color:var(--text2);margin-bottom:12px;"></p>
              <select class="inp" id="v47-merge-target" style="margin-bottom:14px;"></select>
              <button class="btn btn-red" style="width:100%;" onclick="v47ConfirmMergeCustomer()">🔗 Merge & Combine Baki</button>
            </div>
          </div>
        </div>`;
        document.body.insertAdjacentHTML('beforeend', modalsHtml);
    }

    v47InitKeyboardFlow();
    document.querySelectorAll('#invoice-items .item-desc, #invoice-items .qty, #invoice-items .rate')
        .forEach(inp => inp.setAttribute('enterkeyhint', 'next'));

    renderInventoryCatalog();
    buildCategoryFilters();
    updateSyncBadge();
}

const _v46Unlock = unlockAppSession;
unlockAppSession = function() {
    v47LoadSnapshotCache();
    _v46Unlock();
    setTimeout(updateSyncBadge, 200);
};

const _v46Onload = window.onload;
window.onload = async function() {
    if (typeof _v46Onload === 'function') await _v46Onload();
    v47InjectUI();
};

// ============================================================
// v47.4: PAYMENT SLIP DISCOUNT / CHHUT BOX
// ============================================================
let v47PayModalCurrentBaki = 0;
let v47LastReceiptDiscount = 0;
let v47LastReceiptSettled = 0;

function v47UpdatePayModalPreview() {
    const prev = document.getElementById('v47-pay-live-preview');
    if (!prev) return;
    const amt = Math.max(0, parseFloat(document.getElementById('pay-amount-inp')?.value) || 0);
    const disc = Math.max(0, parseFloat(document.getElementById('pay-discount-inp')?.value) || 0);
    const settled = amt + disc;
    if (settled <= 0) {
        prev.innerHTML = '';
        return;
    }
    const newBaki = Math.round(v47PayModalCurrentBaki - settled);
    const color = newBaki <= 0 ? 'var(--green)' : 'var(--red)';
    prev.innerHTML = `Total Settled: <strong>NRS ${Math.round(settled).toLocaleString('en-IN')}</strong> → New Baki: <strong style="color:${color};">NRS ${newBaki.toLocaleString('en-IN')}</strong>`;
}

function v47AllocateFifoAmount(custBills, specificKey, totalAmt, payDate, payMode, note) {
    if (!totalAmt || totalAmt <= 0 || !custBills || custBills.length === 0) return;

    if (specificKey) {
        const specificBill = allBills.find(b => b.key === specificKey);
        if (specificBill) {
            const billOwnUnpaid = Math.max(0, (parseFloat(specificBill.billAmount) || 0) - (parseFloat(specificBill.paid) || 0));
            const directAlloc = custBills.length > 1 && billOwnUnpaid > 0 ? Math.min(totalAmt, billOwnUnpaid) : totalAmt;
            applyPaymentToSingleBill(specificBill, directAlloc, payDate, payMode, note);

            let leftover = totalAmt - directAlloc;
            if (leftover > 0 && custBills.length > 1) {
                for (const b of custBills) {
                    if (b.key === specificBill.key || leftover <= 0) continue;
                    const bUnpaid = Math.max(0, (parseFloat(b.billAmount) || 0) - (parseFloat(b.paid) || 0));
                    if (bUnpaid > 0) {
                        const spill = Math.min(leftover, bUnpaid);
                        applyPaymentToSingleBill(b, spill, payDate, payMode, note);
                        leftover -= spill;
                    }
                }
                if (leftover > 0) {
                    const latest = custBills[custBills.length - 1];
                    applyPaymentToSingleBill(latest, leftover, payDate, payMode, note);
                }
            }
            return;
        }
    }

    let remainingToAllocate = totalAmt;
    for (const b of custBills) {
        if (remainingToAllocate <= 0) break;
        const bOwnUnpaid = Math.max(0, (parseFloat(b.billAmount) || 0) - (parseFloat(b.paid) || 0));
        if (bOwnUnpaid > 0) {
            const alloc = Math.min(remainingToAllocate, bOwnUnpaid);
            applyPaymentToSingleBill(b, alloc, payDate, payMode, note);
            remainingToAllocate -= alloc;
        }
    }
    if (remainingToAllocate > 0) {
        const latestBill = custBills[custBills.length - 1];
        applyPaymentToSingleBill(latestBill, remainingToAllocate, payDate, payMode, note);
    }
}

const _v473PayFromLedger = payFromLedger;
payFromLedger = function(name, baki) {
    v47PayModalCurrentBaki = parseFloat(baki) || 0;
    const discInp = document.getElementById('pay-discount-inp');
    if (discInp) discInp.value = '';
    _v473PayFromLedger(name, baki);
    v47UpdatePayModalPreview();
};

const _v473OpenPayModal = openPayModal;
openPayModal = function(key, cust, baki) {
    v47PayModalCurrentBaki = parseFloat(baki) || 0;
    const discInp = document.getElementById('pay-discount-inp');
    if (discInp) discInp.value = '';
    _v473OpenPayModal(key, cust, baki);
    v47UpdatePayModalPreview();
};

confirmPayment = function() {
    const amount = parseFloat(document.getElementById('pay-amount-inp')?.value) || 0;
    const discount = parseFloat(document.getElementById('pay-discount-inp')?.value) || 0;
    const note = (document.getElementById('pay-note-inp')?.value || '').trim();
    const payDate = document.getElementById('pay-date-inp')?.value || todayStr;
    const payMode = document.getElementById('pay-mode-inp') ? document.getElementById('pay-mode-inp').value : 'Cash';

    if (amount < 0 || discount < 0 || (amount <= 0 && discount <= 0)) {
        alert('Enter a valid payment amount or discount.');
        return;
    }

    const totalSettled = Math.round(amount + discount);
    const custBills = _payCust ? getCustomerBillsChronological(_payCust) : [];

    if (custBills.length > 0) {
        if (amount > 0) {
            v47AllocateFifoAmount(custBills, _payKey, amount, payDate, payMode, note);
        }
        if (discount > 0) {
            const discNote = note ? `Chhut (${note})` : 'Change / Settlement Discount';
            v47AllocateFifoAmount(custBills, _payKey, discount, payDate, 'Discount', discNote);
        }
    }

    let finalBal = 0;
    if (_payCust) {
        if (custBills.length > 0) {
            finalBal = recalculateCustomerLedger(_payCust);
        } else {
            const currentCustBal = getCustomerTrueBalance(_payCust);
            finalBal = Math.max(0, Math.round(currentCustBal - totalSettled));
            if (!cloudCustomers[_payCust]) cloudCustomers[_payCust] = {};
            cloudCustomers[_payCust].balance = finalBal.toString();
            cloudCustomers[_payCust].openingBalance = finalBal.toString();
            queueDatabaseWrite('nwh/customers/' + _payCust, 'set', cloudCustomers[_payCust]);
        }

        v47LastReceiptDiscount = Math.round(discount);
        v47LastReceiptSettled = totalSettled;

        document.getElementById('rec-date').innerText = payDate;
        document.getElementById('rec-cust').innerText = _payCust;
        if (document.getElementById('rec-mode')) {
            document.getElementById('rec-mode').innerText = amount > 0 ? payMode : 'Discount';
        }
        document.getElementById('rec-amt').innerText = Math.round(amount).toLocaleString('en-IN');
        document.getElementById('rec-baki').innerText = Math.round(finalBal).toLocaleString('en-IN');
        document.getElementById('rec-note').innerText = note || '—';

        const discWrap = document.getElementById('rec-disc-wrap');
        if (discWrap) {
            if (discount > 0) {
                document.getElementById('rec-disc').innerText = Math.round(discount).toLocaleString('en-IN');
                document.getElementById('rec-settled').innerText = totalSettled.toLocaleString('en-IN');
                discWrap.style.display = 'block';
            } else {
                discWrap.style.display = 'none';
            }
        }
    }

    closeModal('pay-modal');
    document.getElementById('receipt-modal').classList.add('open');
    v47ScheduleSnapshotSave();
    scheduleRender();
};

shareReceiptWA = function() {
    const amt = document.getElementById('rec-amt').innerText;
    const baki = document.getElementById('rec-baki').innerText;
    const mode = document.getElementById('rec-mode') ? document.getElementById('rec-mode').innerText : 'Cash';
    const note = document.getElementById('rec-note').innerText;
    let msg = `🏪 *Rabi Kapada Pasal*\n✅ Payment Received: *NRS ${amt}* (${mode})`;
    if (v47LastReceiptDiscount > 0) {
        msg += `\n🏷️ Discount (Chhut): *NRS ${v47LastReceiptDiscount.toLocaleString('en-IN')}*`;
        msg += `\n🧾 Total Settled: *NRS ${v47LastReceiptSettled.toLocaleString('en-IN')}*`;
    }
    msg += `\n🔴 Remaining Baki: *NRS ${baki}*`;
    if (note !== '—') msg += `\n📝 Note: ${note}`;

    const phone = cloudCustomers[_payCust]?.phone || '';
    window.open('https://wa.me/' + phone.replace(/\D/g, '') + '?text=' + encodeURIComponent(msg), '_blank');
};

shareReceiptImageNative = function() {
    const targetElement = document.getElementById('thermal-receipt');
    const safeCustName = (_payCust || 'Customer').replace(/[^a-zA-Z0-9]/g, '_');
    const amt = document.getElementById('rec-amt').innerText;
    const discTxt = v47LastReceiptDiscount > 0 ? ` + NRS ${v47LastReceiptDiscount.toLocaleString('en-IN')} Discount` : '';
    shareElementAsImageNative(targetElement, `Receipt-${safeCustName}.png`, `✅ Payment Receipt: NRS ${amt}${discTxt} - ${_payCust}`);
};

// Label Discount rows cleanly on the Statement of Account
const _v473ShowLedgerStatement = showLedgerStatement;
showLedgerStatement = function(custName) {
    _v473ShowLedgerStatement(custName);
    const list = document.getElementById('ledger-statement-list');
    if (list) {
        list.innerHTML = list.innerHTML.replace(
            /Payment Received <span style="color:#059669;font-weight:600;">\(Discount\)<\/span>/g,
            'Discount Allowed <span style="color:#7c3aed;font-weight:600;">(Chhut)</span>'
        );
    }
};

// Inject Discount input in Pay Modal & Discount row in Thermal Receipt
const _v473InjectUI = v47InjectUI;
v47InjectUI = function() {
    _v473InjectUI();
    const navSub = document.getElementById('nav-sub');
    if (navSub) navSub.innerText = 'Cloud Billing v47.4';

    const payAmtInp = document.getElementById('pay-amount-inp');
    if (payAmtInp && !document.getElementById('pay-discount-inp')) {
        const discWrap = document.createElement('div');
        discWrap.id = 'v47-pay-disc-wrap';
        discWrap.style.marginBottom = '10px';
        discWrap.innerHTML = `
            <input type="number" class="inp" id="pay-discount-inp" placeholder="🏷️ Discount / Chhut (optional)" min="0" style="font-size:0.95rem;font-weight:600;text-align:center;color:var(--red);">
            <div id="v47-pay-live-preview" style="font-size:0.75rem;text-align:center;margin-top:6px;color:var(--text2);font-weight:600;min-height:16px;"></div>
        `;
        payAmtInp.insertAdjacentElement('afterend', discWrap);
        payAmtInp.addEventListener('input', v47UpdatePayModalPreview);
        document.getElementById('pay-discount-inp').addEventListener('input', v47UpdatePayModalPreview);
    }

    const recAmt = document.getElementById('rec-amt');
    const recBox = recAmt ? recAmt.closest('div') : null;
    if (recBox && !document.getElementById('rec-disc-wrap')) {
        const discRow = document.createElement('div');
        discRow.id = 'rec-disc-wrap';
        discRow.style.cssText = 'display:none;text-align:center;margin-top:8px;padding-top:6px;border-top:1px dashed #cbd5e1;font-size:12.5px;color:#7c3aed;font-weight:700;';
        discRow.innerHTML = `
            Discount (Chhut): NRS <span id="rec-disc">0</span>
            <div style="font-size:11.5px;color:#1a1f36;margin-top:3px;">Total Settled: NRS <span id="rec-settled">0</span></div>
        `;
        recBox.appendChild(discRow);
    }
};

// ============================================================
// v47.5: PREVENT SILENT LEDGER JUMPS + LEGACY AUDIT + CUST BAR FIX
// ============================================================

function v47ComputeChainedBalance(custName, excludeBillKey = null) {
    const bills = getCustomerBillsChronological(custName).filter(b => b && b.key !== excludeBillKey);
    if (bills.length === 0) {
        const cu = cloudCustomers[custName] || {};
        return Math.round(parseFloat(cu.openingBalance !== undefined ? cu.openingBalance : cu.balance) || 0);
    }
    let running = getCustomerOpeningBalance(custName, bills);
    bills.forEach(b => {
        running = running + (parseFloat(b.billAmount) || 0) - (parseFloat(b.paid) || 0);
    });
    return Math.round(running);
}

// Warn right inside Preview if old bill chain disagrees with Purano Baki on this invoice
const _v474PreviewBill = previewBill;
previewBill = function() {
    _v474PreviewBill();
    if (editBillKey || !pendingBill || !pendingBill.customer || pendingBill.customer === 'Walk-in Customer') return;

    const custBills = getCustomerBillsChronological(pendingBill.customer);
    if (custBills.length === 0) return;

    const chainedBefore = v47ComputeChainedBalance(pendingBill.customer);
    const printedPrev = Math.round(parseFloat(pendingBill.prevBalance) || 0);
    const diff = chainedBefore - printedPrev;

    if (Math.abs(diff) > 0) {
        const previewBody = document.getElementById('preview-body');
        if (previewBody) {
            const warn = document.createElement('div');
            warn.style.cssText = 'background:#fef3c7;border:1.5px solid #f59e0b;color:#92400e;padding:10px 12px;margin:8px 10px 0 10px;border-radius:8px;font-size:0.78rem;line-height:1.45;';
            warn.innerHTML = `<strong>⚠️ Legacy Balance Gap Detected (NRS ${Math.abs(diff).toLocaleString('en-IN')})</strong><br>
                Old bills chain to <strong>NRS ${chainedBefore.toLocaleString('en-IN')}</strong>, but this invoice uses Purano Baki <strong>NRS ${printedPrev.toLocaleString('en-IN')}</strong>.<br>
                Saving will automatically lock the ledger to match this invoice (<strong>NRS ${parseInt(pendingBill.remaining || 0, 10).toLocaleString('en-IN')}</strong>). Cancel if you want to check their Statement first.`;
            previewBody.prepend(warn);
        }
    }
};

// Reconcile any legacy gap BEFORE saving so Ledger always equals the printed PNG
const _v474CommitBill = commitPendingBillToDatabase;
commitPendingBillToDatabase = function() {
    if (pendingBill && !editBillKey && pendingBill.customer && pendingBill.customer !== 'Walk-in Customer') {
        const custName = pendingBill.customer;
        const custBills = getCustomerBillsChronological(custName);
        const latestDate = custBills.length > 0 ? (custBills[custBills.length - 1].date || '') : '';
        const isLatestBill = !latestDate || String(pendingBill.date || '') >= String(latestDate);

        if (custBills.length > 0 && isLatestBill) {
            const chainedBefore = v47ComputeChainedBalance(custName);
            const confirmedPrev = Math.round(parseFloat(pendingBill.prevBalance) || 0);
            const diff = chainedBefore - confirmedPrev;

            if (diff > 0) {
                const oldestBill = custBills[0];
                applyPaymentToSingleBill(
                    oldestBill,
                    diff,
                    oldestBill.date || todayStr,
                    'Adjustment',
                    `Auto-reconciled legacy gap before #${pendingBill.invoiceNum}`
                );
            } else if (diff < 0) {
                if (!cloudCustomers[custName]) cloudCustomers[custName] = {};
                const curOpen = getCustomerOpeningBalance(custName, custBills);
                const newOpen = Math.round(curOpen - diff);
                cloudCustomers[custName].openingBalance = String(newOpen);
                queueDatabaseWrite('nwh/customers/' + custName + '/openingBalance', 'set', String(newOpen));
            }
        }
    }
    _v474CommitBill();
};

// Scan all customers for hidden legacy discrepancies between last bill and chained math
function v47RunLegacyBalanceAudit() {
    const names = Array.from(new Set([
        ...Object.keys(cloudCustomers || {}),
        ...allBills.map(b => b && b.customer).filter(Boolean)
    ])).sort();

    const mismatches = [];
    names.forEach(name => {
        const bills = getCustomerBillsChronological(name);
        if (bills.length === 0) return;
        const stored = getCustomerTrueBalance(name);
        const chained = v47ComputeChainedBalance(name);
        if (Math.abs(stored - chained) > 0) {
            mismatches.push({ name, stored, chained, diff: chained - stored });
        }
    });

    closeModal('v47-backup-modal');
    document.getElementById('modal-title').innerText = `🔍 Legacy Audit (${mismatches.length} Found)`;
    const body = document.getElementById('modal-body');

    if (mismatches.length === 0) {
        body.innerHTML = `<div class="empty-state">✅ All ${names.length} customers match cleanly with zero legacy gaps!</div>`;
    } else {
        body.innerHTML = `<p style="font-size:0.78rem;color:var(--text2);margin-bottom:10px;">These customers have older bill math that differs from their last bill's Remaining Baki. Tap any customer to inspect their Statement or click Fix.</p>` +
            mismatches.map(m => `
                <div class="d-row" style="flex-direction:column;gap:4px;padding:10px 0;">
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                        <strong style="font-size:0.84rem;">${escapeHtmlAttr(m.name)}</strong>
                        <button class="btn btn-ghost btn-sm" onclick="showCustDetail('${escapeJsStr(m.name)}')">Inspect →</button>
                    </div>
                    <div style="font-size:0.74rem;color:var(--text2);">
                        Last Bill Baki: <strong>NRS ${m.stored.toLocaleString('en-IN')}</strong> • Chained Math: <strong style="color:var(--red);">NRS ${m.chained.toLocaleString('en-IN')}</strong> (Diff: ${m.diff > 0 ? '+' : ''}${m.diff.toLocaleString('en-IN')})
                    </div>
                </div>
            `).join('');
    }
    document.getElementById('bill-modal').classList.add('open');
}

// Fix New Bill / Edit / Merge bar disappearing on customers who have payment history
showCustDetail = function(name) {
    _v46ShowCustDetail(name);
    const body = document.getElementById('modal-body');
    if (!body || document.getElementById('v47-cust-actions')) return;

    const bar = document.createElement('div');
    bar.id = 'v47-cust-actions';
    bar.style.cssText = 'display:flex;gap:6px;margin-top:10px;flex-wrap:wrap;';
    bar.innerHTML = `
        <button class="btn btn-primary btn-sm" style="flex:1.2;" onclick="v47StartNewBillForCustomer('${escapeJsStr(name)}')">🧾 New Bill</button>
        <button class="btn btn-ghost btn-sm" style="flex:1;" onclick="v47OpenEditCustomer('${escapeJsStr(name)}')">✏️ Edit Info</button>
        <button class="btn btn-ghost btn-sm" style="flex:1;" onclick="v47OpenMergeCustomer('${escapeJsStr(name)}')">🔗 Merge</button>
    `;
    const firstDirectBtn = Array.from(body.children).find(el => el.tagName === 'BUTTON');
    if (firstDirectBtn) body.insertBefore(bar, firstDirectBtn);
    else body.appendChild(bar);
};

// Inject Audit button into Backup modal & update version label
const _v474InjectUI = v47InjectUI;
v47InjectUI = function() {
    _v474InjectUI();
    const navSub = document.getElementById('nav-sub');
    if (navSub) navSub.innerText = 'Cloud Billing v47.5';

    const backupBody = document.querySelector('#v47-backup-modal .modal-body');
    if (backupBody && !document.getElementById('v47-audit-btn')) {
        backupBody.insertAdjacentHTML('beforeend', `
            <div class="sec-div" style="margin-top:14px;">Ledger Health Check</div>
            <button id="v47-audit-btn" class="btn btn-ghost" style="width:100%;" onclick="v47RunLegacyBalanceAudit()">🔍 Check All Customers for Legacy Gaps</button>
        `);
    }
};
// ============================================================
// v47.6: PARK / HOLD MULTIPLE BILLS + ESTIMATE (KACHHA BILL) MODE
// (Phone-only localStorage — never synced to Firebase)
// ============================================================
const V476_DRAFTS_KEY = 'rkp_parked_drafts_v476';
const V476_DRAFT_SEQ_KEY = 'rkp_draft_seq_v476';
const V476_EST_SEQ_KEY = 'rkp_est_seq_v476';

let v476ActiveDraftId = null;
let v476PreviewMode = 'final'; // 'final' | 'estimate'
let v476EstShowBaki = false;
let v476CurrentEstRef = '';
let v476ToastTimer = null;

function v476GetTodayStr() {
    const d = new Date();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${d.getFullYear()}-${mm}-${dd}`;
}

function v476TimeAgo(ts) {
    const diffSec = Math.max(0, Math.floor((Date.now() - (ts || Date.now())) / 1000));
    if (diffSec < 60) return 'Just now';
    const m = Math.floor(diffSec / 60);
    if (m < 60) return `${m}m ago`;
    const h = Math.floor(m / 60);
    if (h < 24) return `${h}h ago`;
    const d = Math.floor(h / 24);
    if (d < 7) return `${d}d ago`;
    const dt = new Date(ts);
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return `${dt.getDate()} ${months[dt.getMonth()] || ''}`.trim();
}

function v476ShowToast(msg, type = 'info', duration = 3200) {
    let el = document.getElementById('v476-toast');
    if (!el) {
        el = document.createElement('div');
        el.id = 'v476-toast';
        el.style.cssText = 'position:fixed;left:50%;bottom:74px;transform:translateX(-50%);z-index:10050;max-width:90vw;padding:10px 14px;border-radius:10px;color:#fff;font-size:0.8rem;font-weight:700;text-align:center;box-shadow:0 8px 24px rgba(0,0,0,0.3);pointer-events:none;transition:opacity 0.2s ease;';
        document.body.appendChild(el);
    }
    const bg = type === 'success' ? '#065f46' : (type === 'warn' ? '#92400e' : '#1e293b');
    el.style.background = bg;
    el.innerText = msg;
    el.style.display = 'block';
    el.style.opacity = '1';
    if (v476ToastTimer) clearTimeout(v476ToastTimer);
    v476ToastTimer = setTimeout(() => {
        el.style.opacity = '0';
        setTimeout(() => { el.style.display = 'none'; }, 220);
    }, duration);
}

function v476GetDrafts() {
    try {
        const parsed = JSON.parse(safeGetLocal(V476_DRAFTS_KEY) || '[]');
        return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
        return [];
    }
}

function v476SaveDrafts(drafts) {
    try {
        localStorage.setItem(V476_DRAFTS_KEY, JSON.stringify(drafts || []));
        return true;
    } catch (e) {
        alert('⚠️ Phone storage is full. Please delete a few old parked drafts and try again.');
        return false;
    }
}

function v476NextDraftLabel() {
    const next = (parseInt(safeGetLocal(V476_DRAFT_SEQ_KEY) || '0', 10) || 0) + 1;
    safeSetLocal(V476_DRAFT_SEQ_KEY, String(next));
    return `Draft #${next}`;
}

function v476PeekNextEstRef() {
    const next = (parseInt(safeGetLocal(V476_EST_SEQ_KEY) || '0', 10) || 0) + 1;
    return `EST-${String(next).padStart(2, '0')}`;
}

function v476CommitEstRefSeq(ref) {
    const m = /^EST-(\d+)$/.exec(String(ref || ''));
    if (!m) return;
    const num = parseInt(m[1], 10);
    const cur = parseInt(safeGetLocal(V476_EST_SEQ_KEY) || '0', 10) || 0;
    if (num > cur) safeSetLocal(V476_EST_SEQ_KEY, String(num));
}

// ============================================================
// PARK / RESUME / DELETE DRAFTS
// ============================================================
function v476ParkCurrentForm({ silent = false, isEstimate = false, estRef = '', clearAfter = true } = {}) {
    if (editBillKey) {
        if (!silent) v476ShowToast('Finish or clear the edited bill before parking.', 'warn');
        return null;
    }
    if (!hasRealFormContent()) {
        if (!silent) v476ShowToast('Form is empty — nothing to park.', 'warn');
        return null;
    }

    const data = extractPendingBillData();
    data.customer = (document.getElementById('customer-name')?.value || '').trim();

    const itemCount = (data.items || []).filter(it => {
        const d = (it.desc || '').trim();
        return (d && d.toLowerCase() !== 'item') || (parseFloat(it.qty) || 0) > 0;
    }).length;
    const totalAmount = parseInt(String(data.billAmount || '0').replace(/,/g, ''), 10) || 0;

    const drafts = v476GetDrafts();
    const existingIdx = v476ActiveDraftId ? drafts.findIndex(d => d && d.id === v476ActiveDraftId) : -1;
    const now = Date.now();
    let saved;

    if (existingIdx >= 0) {
        const prev = drafts[existingIdx];
        const fallbackLabel = (prev.label && /^Draft #\d+$/.test(prev.label)) ? prev.label : v476NextDraftLabel();
        saved = {
            ...prev,
            label: data.customer || fallbackLabel,
            updatedAt: now,
            isEstimate: Boolean(prev.isEstimate || isEstimate),
            estRef: estRef || prev.estRef || '',
            itemCount,
            totalAmount,
            data
        };
        drafts.splice(existingIdx, 1);
        drafts.unshift(saved);
    } else {
        saved = {
            id: 'dr_' + now + '_' + Math.random().toString(36).slice(2, 6),
            label: data.customer || v476NextDraftLabel(),
            createdAt: now,
            updatedAt: now,
            isEstimate: Boolean(isEstimate),
            estRef: estRef || '',
            itemCount,
            totalAmount,
            data
        };
        drafts.unshift(saved);
    }

    if (!v476SaveDrafts(drafts)) return null;
    if (isEstimate && estRef) v476CommitEstRefSeq(estRef);

    if (clearAfter) {
        v476ActiveDraftId = null;
        resetFormInputsSilently();
        clearAutoSave();
    } else {
        v476ActiveDraftId = saved.id;
    }

    v476RenderParkedPill();
    if (!silent) v476ShowToast(`⏸ Parked: ${saved.label}`, 'success');
    return saved;
}

function v476ResumeDraft(id) {
    if (v476ActiveDraftId === id) {
        closeModal('v476-drafts-modal');
        switchTab('invoice');
        return;
    }

    const drafts = v476GetDrafts();
    const draft = drafts.find(d => d && d.id === id);
    if (!draft || !draft.data) {
        v476ShowToast('Draft not found.', 'warn');
        v476RenderDraftsModal();
        return;
    }

    let swappedLabel = '';
    if (editBillKey) {
        if (!confirm('You are currently editing a saved invoice. Discard those edits and open this parked draft?')) {
            return;
        }
    } else if (hasRealFormContent()) {
        const parked = v476ParkCurrentForm({ silent: true, clearAfter: false });
        if (!parked) return;
        swappedLabel = parked.label;
    }

    resetFormInputsSilently();
    isRestoringDraft = true;

    const d = draft.data;
    const custVal = (d.customer || '').trim();
    const liveToday = v476GetTodayStr();

    const setVal = (elId, val) => {
        const el = document.getElementById(elId);
        if (el) el.value = val;
    };

    setVal('customer-name', custVal);
    setVal('customer-phone', d.phone || '');
    setVal('customer-address', d.address || '');
    setVal('vat-bill-no', d.vatBillNo || '');
    setVal('transport-name', d.transportName || '');
    setVal('bilti-no', d.biltiNo || '');
    setVal('current-date-ad', liveToday);
    updateBSDate();
    setVal('cash-paid-date', liveToday);
    setVal('transport-expense', parseFloat(d.transport) > 0 ? d.transport : '');
    setVal('discount-amount', parseFloat(d.discount) > 0 ? d.discount : '');
    setVal('cash-paid', parseFloat(d.paid) > 0 ? d.paid : '');

    const itemsTbody = document.getElementById('invoice-items');
    if (itemsTbody) {
        itemsTbody.innerHTML = '';
        if (Array.isArray(d.items) && d.items.length > 0) {
            d.items.forEach(it => {
                const desc = (it.desc || '').trim();
                addRow(
                    desc === 'Item' ? '' : desc,
                    parseFloat(it.qty) > 0 ? it.qty : '',
                    parseFloat(it.rate) > 0 ? it.rate : '',
                    it.code || ''
                );
            });
        } else {
            addRow();
        }
    }

    const notesContainer = document.getElementById('notes-container');
    if (notesContainer) {
        notesContainer.innerHTML = '';
        if (Array.isArray(d.billNotes) && d.billNotes.length > 0) {
            d.billNotes.forEach(n => addNoteRow(n.date || '', n.text || ''));
        } else {
            addNoteRow();
        }
    }

    const pokaContainer = document.getElementById('poka-groups-container');
    if (pokaContainer) {
        pokaContainer.innerHTML = '';
        if (Array.isArray(d.pokaDetails) && d.pokaDetails.length > 0) {
            d.pokaDetails.forEach(g => addPokaGroup(g.items, g.vat || '', true));
        } else {
            addPokaGroup(null, '', true);
            if (parseFloat(d.totalPoka) > 0) setVal('total-poka', d.totalPoka);
        }
    }

    // Refresh live Purano Baki for existing customers
    let bakiNotice = '';
    const savedPrev = Math.round(parseFloat(d.prevBalance) || 0);
    if (custVal && custVal.toLowerCase() !== 'walk-in customer') {
        const matched = findMatchedCustomerKey(custVal);
        if (matched) {
            const cu = cloudCustomers[matched] || {};
            if (!d.phone && cu.phone) setVal('customer-phone', cu.phone);
            if (!d.address && cu.address) setVal('customer-address', cu.address);
            const liveBaki = getCustomerTrueBalance(matched);
            setVal('prev-balance', liveBaki);
            if (liveBaki !== savedPrev) {
                bakiNotice = `Purano Baki updated: NRS ${savedPrev.toLocaleString('en-IN')} → NRS ${liveBaki.toLocaleString('en-IN')}`;
            }
        } else {
            setVal('prev-balance', savedPrev > 0 ? savedPrev : '');
        }
    } else {
        setVal('prev-balance', savedPrev > 0 ? savedPrev : '');
    }

    if (typeof v47RefreshAllRateHints === 'function') v47RefreshAllRateHints();
    calc();
    isRestoringDraft = false;

    v476ActiveDraftId = draft.id;
    v476RenderParkedPill();
    closeModal('v476-drafts-modal');
    switchTab('invoice');

    if (bakiNotice && swappedLabel) {
        v476ShowToast(`Parked "${swappedLabel}". ${bakiNotice}`, 'warn', 5000);
    } else if (bakiNotice) {
        v476ShowToast(`ℹ️ ${bakiNotice}`, 'warn', 4500);
    } else if (swappedLabel) {
        v476ShowToast(`Resumed ${draft.label} (parked ${swappedLabel})`, 'success', 3500);
    } else {
        v476ShowToast(`Resumed: ${draft.label}`, 'success', 2500);
    }
}

function v476DeleteDraft(id) {
    const drafts = v476GetDrafts();
    const target = drafts.find(d => d && d.id === id);
    if (!target) return;
    if (!confirm(`Delete parked draft "${target.label}"?`)) return;

    const updated = drafts.filter(d => d && d.id !== id);
    v476SaveDrafts(updated);
    if (v476ActiveDraftId === id) v476ActiveDraftId = null;
    v476RenderParkedPill();
    v476RenderDraftsModal();
    if (updated.length === 0) closeModal('v476-drafts-modal');
}

function v476RenderParkedPill() {
    const bar = document.getElementById('v476-parked-bar');
    if (!bar) return;
    const drafts = v476GetDrafts();
    if (drafts.length === 0) {
        bar.style.display = 'none';
        return;
    }
    const pill = document.getElementById('v476-parked-pill');
    if (pill) pill.innerText = `⏸ Parked (${drafts.length})`;

    const activeTag = document.getElementById('v476-active-draft-tag');
    if (activeTag) {
        const active = v476ActiveDraftId ? drafts.find(d => d && d.id === v476ActiveDraftId) : null;
        if (active) {
            activeTag.innerText = active.isEstimate
                ? `● Draft: ${active.estRef || 'Estimate'}`
                : '● Draft open';
            activeTag.style.display = 'inline-block';
        } else {
            activeTag.style.display = 'none';
        }
    }
    bar.style.display = 'flex';
}

function v476OpenDraftsModal() {
    v476RenderDraftsModal();
    document.getElementById('v476-drafts-modal').classList.add('open');
}

function v476RenderDraftsModal() {
    const body = document.getElementById('v476-drafts-body');
    if (!body) return;
    const drafts = v476GetDrafts();
    if (drafts.length === 0) {
        body.innerHTML = '<div class="empty-state">No parked bills yet.</div>';
        return;
    }

    body.innerHTML = drafts.map(d => {
        const isActive = d.id === v476ActiveDraftId;
        const count = d.itemCount || 0;
        const amt = (parseInt(d.totalAmount, 10) || 0).toLocaleString('en-IN');
        const ago = v476TimeAgo(d.updatedAt || d.createdAt);
        const estBadge = d.isEstimate
            ? `<span style="background:#fef3c7;color:#92400e;border:1px solid #fcd34d;font-size:0.65rem;font-weight:700;padding:1px 6px;border-radius:999px;margin-left:5px;">Estimate Sent${d.estRef ? ' • ' + escapeHtmlAttr(d.estRef) : ''}</span>`
            : '';
        const actBadge = isActive
            ? `<span style="background:#dcfce7;color:#166534;font-size:0.65rem;font-weight:700;padding:1px 6px;border-radius:999px;margin-left:5px;">Active</span>`
            : '';
        return `
            <div class="d-row" style="align-items:center;gap:8px;padding:10px 0;">
                <div style="flex:1;min-width:0;">
                    <div style="font-size:0.86rem;font-weight:700;display:flex;align-items:center;flex-wrap:wrap;gap:2px;">
                        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtmlAttr(d.label || 'Draft')}</span>
                        ${estBadge}${actBadge}
                    </div>
                    <div style="font-size:0.74rem;color:var(--text3);margin-top:2px;">
                        ${count} item${count === 1 ? '' : 's'} • NRS ${amt} • ${escapeHtmlAttr(ago)}
                    </div>
                </div>
                <div style="display:flex;gap:6px;flex-shrink:0;">
                    <button class="btn ${isActive ? 'btn-ghost' : 'btn-primary'} btn-sm" onclick="v476ResumeDraft('${escapeJsStr(d.id)}')">${isActive ? 'Open' : 'Resume'}</button>
                    <button class="btn btn-red btn-sm" onclick="v476DeleteDraft('${escapeJsStr(d.id)}')" title="Delete Draft">🗑️</button>
                </div>
            </div>
        `;
    }).join('');
}

// ============================================================
// ESTIMATE (KACHHA BILL) PREVIEW & EXPORT
// ============================================================
function v476RenderEstimateHTML(bill, estRef, showBaki) {
    let rowsHtml = '';
    let computedItemsSub = 0;
    (bill.items || []).forEach((it) => {
        const amt = parseFloat(it.amount) || ((parseFloat(it.qty) || 0) * (parseFloat(it.rate) || 0));
        computedItemsSub += amt;
        rowsHtml += `<tr style="border-bottom: 1px solid #f1f5f9;">
            <td style="padding: 8px 6px; font-size: 12.5px; color: #1e293b; font-weight: 500; width: 44%; word-break: break-word;">${escapeHtmlAttr(it.desc)}</td>
            <td style="padding: 8px 4px; font-size: 12px; color: #64748b; text-align: center; width: 10%;">${escapeHtmlAttr(it.code || '—')}</td>
            <td style="padding: 8px 4px; font-size: 12.5px; color: #1e293b; text-align: right; width: 13%;">${escapeHtmlAttr(it.qty)}</td>
            <td style="padding: 8px 4px; font-size: 12.5px; color: #1e293b; text-align: right; width: 14%;">${escapeHtmlAttr(it.rate)}</td>
            <td style="padding: 8px 6px; font-size: 12.5px; color: #0f172a; text-align: right; font-weight: 800; width: 19%;">${Math.round(amt).toLocaleString('en-IN')}</td>
        </tr>`;
    });

    const bizName = document.getElementById('biz-name')?.innerText || 'Rabi Kapada Pasal';
    const estTotal = parseInt(bill.billAmount || Math.round(computedItemsSub), 10);
    const hasBakiRows = Boolean(showBaki);

    const htmlString = `<div style="padding: 10px; width: 100%; overflow-x: auto; background: #e2e8f0; -webkit-overflow-scrolling: touch;">
        <div id="actual-bill-to-render" style="width: 560px; min-width: 560px; min-height: 760px; display: flex; flex-direction: column; justify-content: space-between; background: #ffffff; color: #0f172a; font-family: 'Plus Jakarta Sans', Arial, sans-serif; padding: 32px 30px; margin: 0 auto; box-sizing: border-box; border-radius: 4px; border-top: 6px solid #d97706; box-shadow: 0 4px 15px rgba(0,0,0,0.08);">
            <div>
                <table style="width: 100%; border-bottom: 1.5px solid #fde68a; padding-bottom: 12px; margin-bottom: 18px;">
                    <tr>
                        <td style="vertical-align: top;">
                            <h1 style="font-size: 22px; font-weight: 800; color: #0f172a; margin: 0; letter-spacing: -0.3px;">${escapeHtmlAttr(bizName)}</h1>
                            <p style="font-size: 12px; color: #64748b; margin: 3px 0 0 0;">Wholesale Garment Manufacturer & Distributor</p>
                        </td>
                        <td style="vertical-align: top; text-align: right;">
                            <span style="display:inline-block; background:#fef3c7; color:#92400e; border:1px solid #f59e0b; padding:3px 9px; border-radius:4px; font-size:11px; font-weight:800; letter-spacing:0.6px;">ESTIMATE / KACHHA BILL</span>
                            <p style="font-size: 14px; font-weight: 800; color: #b45309; margin: 5px 0 0 0;">${escapeHtmlAttr(estRef || 'EST')}</p>
                            <p style="font-size: 12px; color: #475569; margin: 2px 0 0 0;">${escapeHtmlAttr(bill.date)}</p>
                            <p style="font-size: 11px; color: #64748b; margin: 1px 0 0 0;">${escapeHtmlAttr(bill.dateBS || '')}</p>
                        </td>
                    </tr>
                </table>

                <div style="background: #fffbeb; padding: 12px 14px; border-left: 4px solid #d97706; margin-bottom: 20px; border-radius: 4px; display:flex; justify-content:space-between; align-items:flex-start;">
                    <div>
                        <p style="font-size: 10px; font-weight: 700; color: #92400e; margin: 0 0 3px 0; text-transform: uppercase;">PREPARED FOR:</p>
                        <p style="font-size: 15px; font-weight: 800; color: #0f172a; margin: 0;">${escapeHtmlAttr(bill.customer || 'Walk-in Customer')}</p>
                        ${bill.address ? `<p style="font-size: 12px; color: #475569; margin: 2px 0 0 0;">${escapeHtmlAttr(bill.address)}</p>` : ''}
                        ${bill.phone ? `<p style="font-size: 12px; color: #475569; margin: 2px 0 0 0;">📞 ${escapeHtmlAttr(bill.phone)}</p>` : ''}
                    </div>
                    ${bill.transportName ? `<div style="text-align:right;"><p style="font-size: 11.5px; font-weight: 700; color: #334155; margin: 0;">🚚 ${escapeHtmlAttr(bill.transportName)}</p></div>` : ''}
                </div>

                <table style="width: 100%; border-collapse: collapse; margin-bottom: 20px; table-layout: fixed;">
                    <thead><tr style="background: #334155; color: #ffffff;">
                        <th style="padding: 8px 6px; font-size: 12px; font-weight: 700; text-align: left; width: 44%;">Description</th>
                        <th style="padding: 8px 4px; font-size: 12px; font-weight: 700; text-align: center; width: 10%;">Code</th>
                        <th style="padding: 8px 4px; font-size: 12px; font-weight: 700; text-align: right; width: 13%;">Qty</th>
                        <th style="padding: 8px 4px; font-size: 12px; font-weight: 700; text-align: right; width: 14%;">Rate</th>
                        <th style="padding: 8px 6px; font-size: 12px; font-weight: 700; text-align: right; width: 19%;">Total (NRS)</th>
                    </tr></thead>
                    <tbody>${rowsHtml}</tbody>
                </table>

                <table style="width: 100%; border-collapse: collapse; margin-top: 6px;">
                    <tr>
                        <td style="width: 44%; vertical-align: top; padding-right: 14px;">
                            ${(bill.billNotes && bill.billNotes.length > 0) ? `
                            <div style="padding: 10px 12px; background: #f8fafc; border-left: 3px solid #64748b; border-radius: 4px;">
                                <p style="margin: 0 0 4px 0; font-size: 10px; font-weight: 700; color: #64748b; text-transform: uppercase;">NOTES:</p>
                                ${bill.billNotes.map(n => `<p style="margin: 2px 0; font-size: 11.5px; color: #334155; font-family: monospace;">${escapeHtmlAttr(n.date ? n.date + ' ' : '')}${escapeHtmlAttr(n.text)}</p>`).join('')}
                            </div>` : ''}
                        </td>
                        <td style="width: 56%; vertical-align: top;">
                            <table style="width: 100%; border-collapse: collapse; font-size: 12.5px;">
                                <tr>
                                    <td style="padding: 4px 0; color: #475569;">Items Subtotal:</td>
                                    <td style="padding: 4px 0; text-align: right; font-weight: 700; color: #0f172a;">NRS ${Math.round(computedItemsSub).toLocaleString('en-IN')}</td>
                                </tr>
                                ${parseFloat(bill.transport) > 0 ? `
                                <tr>
                                    <td style="padding: 4px 0; color: #475569;">Transport (+):</td>
                                    <td style="padding: 4px 0; text-align: right; color: #0f172a;">NRS ${parseInt(bill.transport || 0, 10).toLocaleString('en-IN')}</td>
                                </tr>` : ''}
                                ${parseFloat(bill.discount) > 0 ? `
                                <tr>
                                    <td style="padding: 4px 0; color: #dc2626;">Discount (-):</td>
                                    <td style="padding: 4px 0; text-align: right; color: #dc2626;">NRS ${parseInt(bill.discount || 0, 10).toLocaleString('en-IN')}</td>
                                </tr>` : ''}
                                ${parseFloat(bill.totalPoka) > 0 ? `
                                <tr>
                                    <td style="padding: 4px 0; font-weight: 700; color: #475569;">📦 Total Poka:</td>
                                    <td style="padding: 4px 0; text-align: right; font-weight: 800; color: #334155;">${escapeHtmlAttr(bill.totalPoka)}</td>
                                </tr>` : ''}
                                <tr style="background: ${hasBakiRows ? '#f8fafc' : '#fef3c7'}; color: ${hasBakiRows ? '#0f172a' : '#92400e'}; font-size: ${hasBakiRows ? '12.5px' : '14px'}; font-weight: 800;">
                                    <td style="padding: 7px 6px;">Estimated Order Total:</td>
                                    <td style="padding: 7px 6px; text-align: right;">NRS ${estTotal.toLocaleString('en-IN')}</td>
                                </tr>
                                ${hasBakiRows ? `
                                <tr>
                                    <td style="padding: 5px 0 3px 0; color: #475569;">Purano Baki (+):</td>
                                    <td style="padding: 5px 0 3px 0; text-align: right; color: #475569;">NRS ${parseInt(bill.prevBalance || 0, 10).toLocaleString('en-IN')}</td>
                                </tr>
                                <tr style="background: #f1f5f9; color: #1e293b; font-weight: 700;">
                                    <td style="padding: 6px 6px;">Approx. Grand Total:</td>
                                    <td style="padding: 6px 6px; text-align: right;">NRS ${parseInt(bill.grandTotal || 0, 10).toLocaleString('en-IN')}</td>
                                </tr>
                                ${parseFloat(bill.paid) > 0 ? `
                                <tr style="color: #059669;">
                                    <td style="padding: 4px 0; font-weight: 600;">Advance / Paid (-):</td>
                                    <td style="padding: 4px 0; text-align: right; font-weight: 700;">NRS ${parseInt(bill.paid || 0, 10).toLocaleString('en-IN')}</td>
                                </tr>` : ''}
                                <tr style="background: #fef3c7; color: #92400e; font-size: 14px; font-weight: 800;">
                                    <td style="padding: 7px 6px;">Approx. Balance:</td>
                                    <td style="padding: 7px 6px; text-align: right;">NRS ${parseInt(bill.remaining || 0, 10).toLocaleString('en-IN')}</td>
                                </tr>` : ''}
                            </table>
                        </td>
                    </tr>
                </table>
            </div>

            <div style="margin-top: 30px; padding: 10px 12px; background: #fffbeb; border: 1px dashed #f59e0b; border-radius: 6px; text-align: center; font-size: 11px; color: #92400e; line-height: 1.45;">
                <strong>ESTIMATE / KACHHA BILL ONLY</strong> — This is not a final sales invoice or demand for payment.<br>
                Quantities, rates, and totals are subject to confirmation before final billing.
            </div>
        </div>
    </div>`;

    const body = document.getElementById('preview-body');
    if (body) body.innerHTML = htmlString;
}

function v476SyncPreviewModeBar() {
    const bar = document.getElementById('v476-preview-mode-bar');
    if (!bar) return;
    if (v47PreviewReadOnlyBill || editBillKey || !pendingBill) {
        bar.style.display = 'none';
        return;
    }
    bar.style.display = 'flex';

    const finalBtn = document.getElementById('v476-mode-final');
    const estBtn = document.getElementById('v476-mode-est');
    const bakiWrap = document.getElementById('v476-est-baki-wrap');
    const bakiChk = document.getElementById('v476-est-baki-chk');

    if (finalBtn && estBtn) {
        if (v476PreviewMode === 'estimate') {
            finalBtn.className = 'btn btn-ghost btn-sm';
            finalBtn.style.cssText = 'flex:1;';
            estBtn.className = 'btn btn-primary btn-sm';
            estBtn.style.cssText = 'flex:1;background:#d97706;border-color:#d97706;color:#fff;';
        } else {
            finalBtn.className = 'btn btn-primary btn-sm';
            finalBtn.style.cssText = 'flex:1;';
            estBtn.className = 'btn btn-ghost btn-sm';
            estBtn.style.cssText = 'flex:1;';
        }
    }
    if (bakiWrap) bakiWrap.style.display = v476PreviewMode === 'estimate' ? 'flex' : 'none';
    if (bakiChk) bakiChk.checked = v476EstShowBaki;
}

function v476SetPreviewMode(mode) {
    if (!pendingBill || v47PreviewReadOnlyBill || editBillKey) return;
    v476PreviewMode = mode === 'estimate' ? 'estimate' : 'final';

    if (v476PreviewMode === 'estimate') {
        if (!v476CurrentEstRef) {
            const active = v476ActiveDraftId ? v476GetDrafts().find(d => d && d.id === v476ActiveDraftId) : null;
            v476CurrentEstRef = (active && active.estRef) ? active.estRef : v476PeekNextEstRef();
        }
        v476RenderEstimateHTML(pendingBill, v476CurrentEstRef, v476EstShowBaki);
        v47SetPreviewFooterMode('estimate');
    } else {
        generatePreviewHTML(pendingBill);
        // Re-show v47.5 legacy balance gap warning in Final mode if applicable
        if (typeof v47ComputeChainedBalance === 'function' && pendingBill.customer && pendingBill.customer !== 'Walk-in Customer') {
            const custBills = getCustomerBillsChronological(pendingBill.customer);
            if (custBills.length > 0) {
                const chainedBefore = v47ComputeChainedBalance(pendingBill.customer);
                const printedPrev = Math.round(parseFloat(pendingBill.prevBalance) || 0);
                const diff = chainedBefore - printedPrev;
                if (Math.abs(diff) > 0) {
                    const previewBody = document.getElementById('preview-body');
                    if (previewBody) {
                        const warn = document.createElement('div');
                        warn.style.cssText = 'background:#fef3c7;border:1.5px solid #f59e0b;color:#92400e;padding:10px 12px;margin:8px 10px 0 10px;border-radius:8px;font-size:0.78rem;line-height:1.45;';
                        warn.innerHTML = `<strong>⚠️ Legacy Balance Gap Detected (NRS ${Math.abs(diff).toLocaleString('en-IN')})</strong><br>
                            Old bills chain to <strong>NRS ${chainedBefore.toLocaleString('en-IN')}</strong>, but this invoice uses Purano Baki <strong>NRS ${printedPrev.toLocaleString('en-IN')}</strong>.<br>
                            Saving will automatically lock the ledger to match this invoice (<strong>NRS ${parseInt(pendingBill.remaining || 0, 10).toLocaleString('en-IN')}</strong>). Cancel if you want to check their Statement first.`;
                        previewBody.prepend(warn);
                    }
                }
            }
        }
        v47SetPreviewFooterMode(false);
    }
    v476SyncPreviewModeBar();
}

function v476ToggleEstBaki(checked) {
    v476EstShowBaki = Boolean(checked);
    if (v476PreviewMode === 'estimate' && pendingBill) {
        v476RenderEstimateHTML(pendingBill, v476CurrentEstRef, v476EstShowBaki);
    }
}

function v476ExportEstimate(mode) {
    if (!pendingBill || isExporting) return;
    isExporting = true;

    const ref = v476CurrentEstRef || v476PeekNextEstRef();
    v476CurrentEstRef = ref;
    const saved = v476ParkCurrentForm({ silent: true, isEstimate: true, estRef: ref, clearAfter: false });

    const targetElement = document.getElementById('actual-bill-to-render');
    const custLabel = pendingBill.customer || 'Customer';
    const safeCust = custLabel.replace(/[^a-zA-Z0-9]/g, '_');

    const done = () => {
        isExporting = false;
        if (saved) v476ShowToast(`✅ Estimate ${ref} saved to Parked Drafts`, 'success', 3500);
    };

    if (mode === 'png') {
        downloadElementAsImage(targetElement, `Estimate-${ref}-${safeCust}.png`, done);
    } else if (mode === 'pdf') {
        downloadElementAsPDF(targetElement, `Estimate-${ref}-${safeCust}.pdf`, done);
    } else if (mode === 'share') {
        const estTotal = parseInt(pendingBill.billAmount || 0, 10).toLocaleString('en-IN');
        let caption = `🏪 Rabi Kapada Pasal\n📝 Estimate / Kachha Bill (${ref})\n👤 ${custLabel}\n💵 Estimated Total: NRS ${estTotal}`;
        if (v476EstShowBaki) {
            caption += `\n🔴 Approx. Balance w/ Baki: NRS ${parseInt(pendingBill.remaining || 0, 10).toLocaleString('en-IN')}`;
        }
        caption += `\n(Estimate only — not a final invoice)`;
        shareElementAsImageNative(targetElement, `Estimate-${ref}-${safeCust}.png`, caption, done);
    } else {
        isExporting = false;
    }
}

// ============================================================
// HOOK EXISTING LIFECYCLE FUNCTIONS
// ============================================================
const _v475SetPreviewFooterMode = v47SetPreviewFooterMode;
v47SetPreviewFooterMode = function(mode) {
    if (mode === 'estimate') {
        const footer = document.querySelector('#preview-modal .modal-footer');
        if (!footer) return;
        footer.innerHTML = `
            <div style="font-size:0.74rem;color:#b45309;font-weight:700;">
                📝 Won't touch Baki or invoice # • Auto-parks draft
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
                <button class="btn btn-ghost" onclick="closeModal('preview-modal')">Close</button>
                <button class="btn btn-green" onclick="v476ExportEstimate('share')">📤 Share WA</button>
                <button class="btn btn-ghost" onclick="v476ExportEstimate('pdf')">📄 PDF</button>
                <button class="btn btn-primary" style="background:#d97706;border-color:#d97706;color:#fff;" onclick="v476ExportEstimate('png')">🖼️ Save PNG</button>
            </div>
        `;
        return;
    }
    _v475SetPreviewFooterMode(mode);
};

const _v475PreviewBill = previewBill;
previewBill = function() {
    v476PreviewMode = 'final';
    v476EstShowBaki = false;
    v476CurrentEstRef = '';
    _v475PreviewBill();
    v476SyncPreviewModeBar();
};

const _v475PreviewExistingBill = v47PreviewExistingBill;
v47PreviewExistingBill = function(key) {
    _v475PreviewExistingBill(key);
    const bar = document.getElementById('v476-preview-mode-bar');
    if (bar) bar.style.display = 'none';
};

const _v475ResetForm = resetFormInputsSilently;
resetFormInputsSilently = function() {
    v476ActiveDraftId = null;
    _v475ResetForm();
    v476RenderParkedPill();
};

const _v475LoadBillForEdit = loadBillForEdit;
loadBillForEdit = function(key) {
    v476ActiveDraftId = null;
    _v475LoadBillForEdit(key);
    v476RenderParkedPill();
};

const _v475CommitBill = commitPendingBillToDatabase;
commitPendingBillToDatabase = function() {
    if (!pendingBill) return;
    const convertingDraftId = (!editBillKey && v476ActiveDraftId) ? v476ActiveDraftId : null;
    _v475CommitBill();
    if (convertingDraftId) {
        const remaining = v476GetDrafts().filter(d => d && d.id !== convertingDraftId);
        v476SaveDrafts(remaining);
        v476ActiveDraftId = null;
        v476RenderParkedPill();
    }
};

// ============================================================
// INJECT V47.6 UI & MODALS
// ============================================================
const _v475InjectUI = v47InjectUI;
v47InjectUI = function() {
    _v475InjectUI();
    const navSub = document.getElementById('nav-sub');
    if (navSub) navSub.innerText = 'Cloud Billing v47.6';

    // 1. Parked (N) pill bar at top of New Invoice tab
    const invoicePanel = document.getElementById('panel-invoice');
    if (invoicePanel && !document.getElementById('v476-parked-bar')) {
        const bar = document.createElement('div');
        bar.id = 'v476-parked-bar';
        bar.className = 'no-print';
        bar.style.cssText = 'display:none;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;flex-wrap:wrap;';
        bar.innerHTML = `
            <button id="v476-parked-pill" class="btn btn-sm" onclick="v476OpenDraftsModal()" style="background:#fef3c7;color:#92400e;border:1.5px solid #f59e0b;font-weight:800;border-radius:999px;padding:6px 14px;">⏸ Parked (0)</button>
            <span id="v476-active-draft-tag" style="display:none;font-size:0.74rem;font-weight:700;color:#059669;background:#dcfce7;padding:4px 10px;border-radius:999px;">● Draft open</span>
        `;
        invoicePanel.prepend(bar);
    }

    // 2. Park button next to Clear / Preview
    if (invoicePanel && !document.getElementById('v476-park-btn')) {
        const previewBtn = invoicePanel.querySelector('button[onclick*="previewBill"]');
        const clearBtn = invoicePanel.querySelector('button[onclick*="clearForm"]');
        const anchor = previewBtn || clearBtn;
        if (anchor) {
            const parkBtn = document.createElement('button');
            parkBtn.id = 'v476-park-btn';
            parkBtn.type = 'button';
            parkBtn.className = 'btn btn-ghost';
            parkBtn.style.cssText = 'border-color:#f59e0b;color:#b45309;font-weight:700;';
            parkBtn.innerText = '⏸ Park';
            parkBtn.onclick = () => v476ParkCurrentForm();
            if (previewBtn) previewBtn.insertAdjacentElement('beforebegin', parkBtn);
            else clearBtn.insertAdjacentElement('afterend', parkBtn);
        }
    }

    // 3. Final vs Estimate toggle bar inside Preview modal
    const previewHeader = document.querySelector('#preview-modal .modal-header');
    if (previewHeader && !document.getElementById('v476-preview-mode-bar')) {
        const modeBar = document.createElement('div');
        modeBar.id = 'v476-preview-mode-bar';
        modeBar.className = 'no-print';
        modeBar.style.cssText = 'display:none;flex-direction:column;gap:8px;padding:8px 14px;background:var(--surface2);border-bottom:1px solid var(--border);';
        modeBar.innerHTML = `
            <div style="display:flex;gap:6px;">
                <button id="v476-mode-final" type="button" class="btn btn-primary btn-sm" style="flex:1;" onclick="v476SetPreviewMode('final')">📄 Final Invoice</button>
                <button id="v476-mode-est" type="button" class="btn btn-ghost btn-sm" style="flex:1;" onclick="v476SetPreviewMode('estimate')">📝 Kachha / Estimate</button>
            </div>
            <label id="v476-est-baki-wrap" style="display:none;align-items:center;gap:6px;font-size:0.78rem;font-weight:600;color:var(--text2);cursor:pointer;">
                <input type="checkbox" id="v476-est-baki-chk" onchange="v476ToggleEstBaki(this.checked)">
                Show Purano Baki on estimate
            </label>
        `;
        previewHeader.insertAdjacentElement('afterend', modeBar);
    }

    // 4. Parked Drafts modal
    if (!document.getElementById('v476-drafts-modal')) {
        document.body.insertAdjacentHTML('beforeend', `
            <div class="modal-overlay" id="v476-drafts-modal" style="z-index:455;">
              <div class="modal" style="max-width:440px;">
                <div class="modal-header">
                  <div class="modal-title">⏸ Parked Bills & Estimates</div>
                  <button class="close-btn" onclick="closeModal('v476-drafts-modal')">✕</button>
                </div>
                <div class="modal-body" id="v476-drafts-body" style="max-height:60vh;overflow-y:auto;"></div>
                <div class="modal-footer" style="justify-content:center;font-size:0.72rem;color:var(--text3);">
                  Stored on this phone only. Clearing browser data removes drafts.
                </div>
              </div>
            </div>
        `);
    }

    v476RenderParkedPill();
};

