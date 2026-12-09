/* ============================================================
   SERAH TERIMA ONLINE (KEMO) — SISI FARMASI
   Dimuat SETELAH js/app.js. Memakai helper global dari app.js:
   CACHE, CURRENT_ROUTE, PAGES, escapeHtml, fmtDate, fmtDateTime,
   localDateKey, addDaysKey, navigate.
   Fitur cetak (print/serah-terima.html) TIDAK diubah.
   ============================================================ */

const ST_BERLAKU_JAM = 48; // masa berlaku link (default): 48 jam sejak dibuat

/* ---------------- util ---------------- */
function stLink(token) {
  return new URL('serah-terima.html', location.href).href.split('?')[0].split('#')[0] + '?t=' + encodeURIComponent(token);
}
function stObatDosis(r) {
  let t = String(r.obat_dosis || '').replace(/\bInjeksi\b\s*/gi, '').replace(/\s{2,}/g, ' ').trim();
  if (!t) t = [r.nama_obat, (r.dosis_mg != null && r.dosis_mg !== '') ? r.dosis_mg + ' mg' : ''].filter(Boolean).join(' ');
  return t;
}
function stBud(r) {
  if (r.tanggal_bud) return fmtDateTime(r.tanggal_bud);
  if (r.tanggal_dibuat && r.bud_durasi_jam) {
    return fmtDateTime(new Date(new Date(r.tanggal_dibuat).getTime() + parseFloat(r.bud_durasi_jam) * 3600000).toISOString());
  }
  return '';
}
function stFmtTglPanjang(key) {
  if (!key) return '';
  const [y, m, d] = String(key).split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}
function stSalin(teks, tombol) {
  const ok = () => { if (tombol) { const t = tombol.textContent; tombol.textContent = '✓ Tersalin'; setTimeout(() => tombol.textContent = t, 1500); } };
  if (navigator.clipboard && window.isSecureContext) { navigator.clipboard.writeText(teks).then(ok, () => stSalinLama(teks, ok)); }
  else stSalinLama(teks, ok);
}
function stSalinLama(teks, ok) {
  const ta = document.createElement('textarea'); ta.value = teks; ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); ok(); } catch (_) { prompt('Salin link ini:', teks); }
  ta.remove();
}
function stWaUrl(token, tanggal) {
  const teks = 'Serah terima sediaan kemoterapi' + (tanggal ? ' (' + stFmtTglPanjang(tanggal) + ')' : '') +
    '.\nBuka link ini, isi nama Anda, lalu centang "Diterima" saat menerima sediaan:\n' + stLink(token);
  return 'https://wa.me/?text=' + encodeURIComponent(teks);
}
function stPesanSkema(err) {
  const m = String((err && err.message) || err || '');
  return /does not exist|schema cache|not find|PGRST20|42P01|42883/i.test(m)
    ? 'Tabel/fungsi serah terima online belum ada. Jalankan <b>supabase/schema_serah_terima.sql</b> di Supabase &gt; SQL Editor, lalu muat ulang halaman.'
    : 'Gagal: ' + escapeHtml(m);
}

/* ============================================================
   1) DAFTARKAN: pratinjau -> periksa -> "Fix & Buat Link"
   ============================================================ */
let ST_DRAFT = null; // { tanggal, items:[snapshot...] }

function daftarkanSerahTerimaOnline(idsLangsung) {
  // idsLangsung: dipakai tampilan "Daftar Etiket per pasien" (js/daftar-pasien.js);
  // bila kosong, pakai centang tampilan lama (window._sel.kemo).
  const terpilih = Array.isArray(idsLangsung) && idsLangsung.length ? idsLangsung : Array.from(window._sel.kemo);
  let rows, sumber;
  if (terpilih.length) {
    const set = new Set(terpilih.map(String));
    rows = CACHE.etiket.filter(r => set.has(String(r.id)));
    sumber = rows.length + ' etiket yang dicentang';
  } else {
    const d = window._dash || {};
    const today = localDateKey(new Date());
    const key = d.range === 'tomorrow' ? addDaysKey(today, 1) : (d.range === 'date' && d.date ? d.date : today);
    rows = CACHE.etiket.filter(r => localDateKey(r.tanggal_dibuat) === key);
    sumber = 'semua etiket tanggal ' + stFmtTglPanjang(key);
  }
  if (!rows.length) { alert('Tidak ada etiket kemo untuk didaftarkan. Centang etiket dulu atau pilih tanggal yang ada etiketnya.'); return; }

  rows = rows.slice().sort((a, b) =>
    String(a.lokasi || '').localeCompare(String(b.lokasi || ''), 'id') ||
    String(a.nama_pasien || '').localeCompare(String(b.nama_pasien || ''), 'id') ||
    (new Date(a.tanggal_dibuat) - new Date(b.tanggal_dibuat)) || ((a.hari_ke || 0) - (b.hari_ke || 0)));

  // tanggal dokumen = tanggal etiket yang paling banyak
  const hit = {}; rows.forEach(r => { const k = localDateKey(r.tanggal_dibuat); hit[k] = (hit[k] || 0) + 1; });
  const tanggal = Object.keys(hit).sort((a, b) => hit[b] - hit[a])[0] || localDateKey(new Date());

  ST_DRAFT = {
    tanggal, sumber,
    items: rows.map(r => ({
      etiket_id: String(r.id), pasien: r.nama_pasien || '', no_rm: r.no_rm || '', ruang: r.lokasi || '',
      obat: stObatDosis(r), hari_ke: r.hari_ke ? String(r.hari_ke) : '', pelarut: r.pelarut || '', bud: stBud(r)
    }))
  };
  stGambarModal();
}

function stModalEl() {
  let el = document.getElementById('stModal');
  if (!el) { el = document.createElement('div'); el.id = 'stModal'; el.className = 'st-overlay'; document.body.appendChild(el); }
  return el;
}
function stTutupModal() { const el = document.getElementById('stModal'); if (el) el.remove(); ST_DRAFT = null; }

function stKelompokDraft() {
  const map = new Map();
  ST_DRAFT.items.forEach(it => {
    const k = it.no_rm || it.pasien || '-';
    if (!map.has(k)) map.set(k, { pasien: it.pasien, no_rm: it.no_rm, ruang: it.ruang, items: [] });
    map.get(k).items.push(it);
  });
  return Array.from(map.values());
}

function stGambarModal(pesan) {
  const el = stModalEl();
  const grup = stKelompokDraft();
  const n = ST_DRAFT.items.length;
  el.innerHTML = `
    <div class="st-modal">
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px;">
        <h2 style="margin:0;flex:1;font-size:16px;">Periksa sebelum didaftarkan ke Serah Terima Online</h2>
        <button class="btn ghost small" onclick="stTutupModal()">✕ Tutup</button>
      </div>
      <div class="muted" style="margin-bottom:10px;">Sumber: ${escapeHtml(ST_DRAFT.sumber)} · Tanggal dokumen: <b>${escapeHtml(stFmtTglPanjang(ST_DRAFT.tanggal))}</b></div>
      ${pesan ? `<div class="msg err">${pesan}</div>` : ''}
      <div class="st-scroll">
        ${n ? grup.map((g, gi) => `
          <div class="st-pasien">
            <div class="st-ph"><b>${gi + 1}. ${escapeHtml(g.pasien)}</b>
              <span class="muted"> · RM ${escapeHtml(g.no_rm || '-')}${g.ruang ? ' · ' + escapeHtml(g.ruang) : ''}</span>
              <span class="spacer"></span>
              <button class="btn danger small" onclick="stHapusPasien(${gi})" title="Keluarkan pasien ini (mis. batal kemo)">✕ Keluarkan pasien</button></div>
            ${g.items.map(it => `<div class="st-item">
              <span>${it.hari_ke ? `<span class="badge">H-${escapeHtml(it.hari_ke)}</span> ` : ''}<b>${escapeHtml(it.obat)}</b>
                <span class="muted">${it.pelarut ? ' · ' + escapeHtml(it.pelarut) : ''}${it.bud ? ' · BUD ' + escapeHtml(it.bud) : ''}</span></span>
              <button class="st-x" onclick="stHapusItem('${escapeHtml(it.etiket_id)}')" title="Keluarkan item ini">✕</button></div>`).join('')}
          </div>`).join('') : '<div class="muted" style="padding:20px;text-align:center;">Semua item dikeluarkan. Tutup jendela ini untuk membatalkan.</div>'}
      </div>
      <div class="st-foot">
        <span class="muted">${grup.length} pasien · ${n} item. Data ini menjadi <b>snapshot</b>; perubahan etiket setelahnya tidak ikut berubah.</span>
        <span class="spacer"></span>
        <button class="btn ghost" onclick="stTutupModal()">Batal</button>
        <button class="btn" id="stBtnFix" onclick="stFixBuat()" ${n ? '' : 'disabled'}>✅ Fix &amp; Buat Link</button>
      </div>
    </div>`;
}

function stHapusPasien(gi) {
  const g = stKelompokDraft()[gi]; if (!g) return;
  if (!confirm('Keluarkan ' + g.pasien + ' dari daftar serah terima online?\n(Hanya dari dokumen ini; data etiket tidak dihapus.)')) return;
  const ids = new Set(g.items.map(i => i.etiket_id));
  ST_DRAFT.items = ST_DRAFT.items.filter(i => !ids.has(i.etiket_id));
  stGambarModal();
}
function stHapusItem(id) {
  ST_DRAFT.items = ST_DRAFT.items.filter(i => i.etiket_id !== id);
  stGambarModal();
}

async function stFixBuat() {
  if (!ST_DRAFT || !ST_DRAFT.items.length) return;
  const btn = document.getElementById('stBtnFix'); if (btn) { btn.disabled = true; btn.textContent = 'Membuat…'; }
  const kedaluwarsa = new Date(Date.now() + ST_BERLAKU_JAM * 3600000).toISOString();
  const { data, error } = await supabase.rpc('buat_serah_terima', {
    p_tanggal: ST_DRAFT.tanggal, p_items: ST_DRAFT.items, p_kedaluwarsa: kedaluwarsa, p_catatan: null
  });
  if (error || !data || !data.token) { stGambarModal(stPesanSkema(error || 'Tidak ada respons')); return; }
  stTampilHasil(data.token, data.jumlah, ST_DRAFT.tanggal, kedaluwarsa);
}

function stTampilHasil(token, jumlah, tanggal, kedaluwarsa) {
  const link = stLink(token);
  stModalEl().innerHTML = `
    <div class="st-modal">
      <h2 style="margin:0 0 6px;font-size:16px;">✅ Dokumen serah terima online dibuat</h2>
      <div class="muted" style="margin-bottom:10px;">${jumlah} item · ${escapeHtml(stFmtTglPanjang(tanggal))}. Kirim link ini ke perawat. Perawat <b>tidak perlu login</b>; cukup mengisi nama lalu mencentang Diterima.</div>
      <input class="st-linkbox" id="stLinkBox" type="text" readonly value="${escapeHtml(link)}" onfocus="this.select()">
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;">
        <button class="btn" onclick="stSalin(document.getElementById('stLinkBox').value, this)">📋 Salin Link</button>
        <a class="btn" style="text-decoration:none;" target="_blank" rel="noopener" href="${escapeHtml(stWaUrl(token, tanggal))}">💬 Kirim lewat WhatsApp</a>
        <span class="spacer"></span>
        <button class="btn ghost" onclick="stTutupModal(); navigate('serah_terima')">Buka menu Serah Terima</button>
      </div>
      <div class="muted" style="margin-top:12px;">Link berlaku sampai ${escapeHtml(fmtDateTime(kedaluwarsa))}. Siapa pun yang memegang link dapat melihat daftar ini, jadi kirim hanya ke perawat yang bertugas.</div>
    </div>`;
  ST_DRAFT = null;
}

/* ============================================================
   2) MENU "SERAH TERIMA": daftar dokumen + detail
   ============================================================ */
window._stDetail = window._stDetail || null; // id dokumen yang sedang dibuka

function renderSerahTerima(content) {
  window._stDetail = null; // membuka menu selalu mulai dari daftar
  content.innerHTML = '<div id="stBody"><p class="muted">Memuat...</p></div>';
  return stMuat();
}
PAGES.serah_terima = { title: 'Serah Terima Online', sub: 'Dokumen serah terima kemo ke perawat (link tanpa login)', render: renderSerahTerima };

function stPill(d) {
  const lewat = d.status === 'aktif' && d.kedaluwarsa_at && new Date(d.kedaluwarsa_at) < new Date();
  if (lewat) return '<span class="pill off">Kedaluwarsa</span>';
  return { aktif: '<span class="pill warn">Aktif</span>', selesai: '<span class="pill ok">Selesai</span>', dibatalkan: '<span class="pill off">Dibatalkan</span>' }[d.status] || '';
}

async function stMuat() {
  const body = document.getElementById('stBody'); if (!body) return;
  if (window._stDetail) return stMuatDetail(body);

  const { data, error } = await supabase.from('serah_terima_dokumen')
    .select('*, serah_terima_item(diterima_at)').order('dibuat_at', { ascending: false }).limit(60);
  if (error) { body.innerHTML = `<div class="msg warn">${stPesanSkema(error)}</div>`; return; }
  const list = data || [];
  body.innerHTML = `
    <div class="card">
      <div class="filter-line"><h2 style="margin:0;">Dokumen serah terima</h2><span class="spacer"></span>
        <button class="btn ghost small" onclick="stMuat()">↻ Muat ulang</button></div>
      ${list.length ? `<div style="overflow-x:auto;"><table class="data-grid">
        <thead><tr><th>Tanggal</th><th>Dibuat</th><th>Progres</th><th>Status</th><th></th></tr></thead>
        <tbody>${list.map(d => {
          const it = d.serah_terima_item || [], ok = it.filter(x => x.diterima_at).length;
          return `<tr>
            <td><b>${escapeHtml(fmtDate(d.tanggal))}</b></td>
            <td>${escapeHtml(fmtDateTime(d.dibuat_at))}<br><span class="muted">${escapeHtml(d.dibuat_oleh || '')}</span></td>
            <td>${ok} / ${it.length} diterima</td>
            <td>${stPill(d)}</td>
            <td style="text-align:right;"><button class="btn small" onclick="stBuka('${d.id}')">Detail</button></td></tr>`;
        }).join('')}</tbody></table></div>`
        : `<div style="padding:18px 4px;">
          <p style="margin:0 0 6px;"><b>Belum ada dokumen serah terima online.</b></p>
          <p class="muted" style="margin:0 0 12px;">Dokumen dibuat dari <b>Daftar Etiket</b> (tab Etiket Kemo): centang etiket yang jadi diserahkan, lalu klik <b>📲 Daftarkan ke Serah Terima Online</b>. Setelah dibuat, dokumennya muncul di halaman ini.</p>
          <button class="btn" onclick="navigate('dashboard')">Buka Daftar Etiket →</button></div>`}
    </div>`;
}

function stBuka(id) { window._stDetail = id; stMuat(); }
function stKembali() { window._stDetail = null; stMuat(); }

async function stMuatDetail(body) {
  const id = window._stDetail;
  const [dr, ir] = await Promise.all([
    supabase.from('serah_terima_dokumen').select('*').eq('id', id).maybeSingle(),
    supabase.from('serah_terima_item').select('*').eq('dokumen_id', id).order('urutan', { ascending: true })
  ]);
  if (dr.error || ir.error || !dr.data) {
    body.innerHTML = `<div class="msg warn">${dr.error || ir.error ? stPesanSkema(dr.error || ir.error) : 'Dokumen tidak ditemukan.'}</div><button class="btn ghost" onclick="stKembali()">← Kembali</button>`;
    return;
  }
  const d = dr.data, items = ir.data || [];
  const ok = items.filter(i => i.diterima_at).length, belum = items.length - ok;
  const aktif = d.status === 'aktif';
  body.innerHTML = `
    <div class="card">
      <div class="filter-line">
        <button class="btn ghost small" onclick="stKembali()">← Kembali</button>
        <h2 style="margin:0 0 0 6px;">${escapeHtml(stFmtTglPanjang(d.tanggal))}</h2>${stPill(d)}
        <span class="spacer"></span>
        <button class="btn ghost small" onclick="stMuat()">↻ Muat ulang</button>
      </div>
      <div class="muted">Dibuat ${escapeHtml(fmtDateTime(d.dibuat_at))} oleh ${escapeHtml(d.dibuat_oleh || '-')}
        ${d.kedaluwarsa_at ? ' · Link berlaku sampai ' + escapeHtml(fmtDateTime(d.kedaluwarsa_at)) : ''}</div>
      <p style="margin:10px 0 6px;"><b>${ok} / ${items.length}</b> item diterima${belum ? ` · <span style="color:#9a5b00;font-weight:700;">${belum} belum diterima</span>` : ''}</p>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin:10px 0 14px;">
        <button class="btn small" onclick="stSalin('${escapeHtml(stLink(d.token))}', this)">📋 Salin Link</button>
        <a class="btn small" style="text-decoration:none;" target="_blank" rel="noopener" href="${escapeHtml(stWaUrl(d.token, d.tanggal))}">💬 WhatsApp</a>
        ${aktif ? `<span class="spacer"></span>
          <button class="btn ghost small" onclick="stUbahStatus('${d.id}','selesai')">Tutup dokumen</button>
          <button class="btn danger small" onclick="stUbahStatus('${d.id}','dibatalkan')">Batalkan dokumen</button>` : ''}
      </div>
      <div style="overflow-x:auto;"><table class="data-grid">
        <thead><tr><th>Pasien</th><th>Obat &amp; dosis</th><th>Pelarut / BUD</th><th>Penerima</th></tr></thead>
        <tbody>${items.map(i => {
          const s = i.snapshot || {};
          return `<tr>
            <td><b>${escapeHtml(s.pasien || '')}</b><br><span class="muted">RM ${escapeHtml(s.no_rm || '-')}${s.ruang ? ' · ' + escapeHtml(s.ruang) : ''}</span></td>
            <td>${s.hari_ke ? `<span class="badge">H-${escapeHtml(s.hari_ke)}</span> ` : ''}${escapeHtml(s.obat || '')}</td>
            <td>${escapeHtml(s.pelarut || '')}${s.bud ? '<br><span class="muted">BUD ' + escapeHtml(s.bud) + '</span>' : ''}</td>
            <td>${i.diterima_at ? `<span class="pill ok">✓ ${escapeHtml(i.diterima_oleh || '')}</span><br><span class="muted">${escapeHtml(fmtDateTime(i.diterima_at))}</span>`
                                : '<span class="pill warn">Belum diterima</span>'}</td></tr>`;
        }).join('')}</tbody></table></div>
    </div>`;
}

async function stUbahStatus(id, status) {
  const teks = status === 'dibatalkan'
    ? 'Batalkan dokumen ini? Link perawat tidak akan bisa dibuka lagi.'
    : 'Tutup dokumen ini? Item yang belum diterima tidak bisa dicentang lagi oleh perawat.';
  if (!confirm(teks)) return;
  const upd = { status }; if (status === 'selesai') upd.ditutup_at = new Date().toISOString();
  const { error } = await supabase.from('serah_terima_dokumen').update(upd).eq('id', id).eq('status', 'aktif');
  if (error) { alert('Gagal: ' + error.message); return; }
  stMuat();
}

// Segarkan otomatis tiap 20 detik selama menu ini terbuka (dan tidak ada jendela pratinjau)
setInterval(() => {
  if (typeof CURRENT_ROUTE !== 'undefined' && CURRENT_ROUTE === 'serah_terima' && !document.hidden && !document.getElementById('stModal')) stMuat();
}, 20000);

/* ============================================================
   3) PASANG TOMBOL di Daftar Etiket (tanpa mengubah js/app.js)
   Pola sama dengan js/sitostatika.js: membungkus fungsi asli, memanggil
   yang asli dulu, lalu menambah tombol. Aman bila tombol sudah ada (tidak dobel).
   ============================================================ */
(function () {
  function sudahAda(container) {
    return !!container.querySelector('[data-st-online],[onclick*="daftarkanSerahTerimaOnline"]');
  }
  function buatTombol(kelas) {
    const b = document.createElement('button');
    b.className = kelas; b.setAttribute('data-st-online', '1');
    b.textContent = '📲 Daftarkan ke Serah Terima Online';
    b.title = 'Buat dokumen serah terima online + link untuk perawat (etiket yang dicentang, atau sesuai tanggal yang dipilih)';
    b.onclick = () => window.daftarkanSerahTerimaOnline();
    return b;
  }
  function sisipkan(container, kelas) {
    if (!container || sudahAda(container)) return;
    const ref = Array.from(container.querySelectorAll('button')).find(b => /Bukti Serah Terima/i.test(b.textContent));
    if (ref) ref.insertAdjacentElement('afterend', buatTombol(kelas));
    else container.appendChild(buatTombol(kelas));
  }

  // baris filter tanggal
  const filtersAsli = window.renderDashFilters;
  if (typeof filtersAsli === 'function') {
    window.renderDashFilters = function () {
      filtersAsli.apply(this, arguments);
      try {
        const box = document.getElementById('dashFilters');
        if (!box || !window._dash || window._dash.jenis !== 'kemo') return;
        sisipkan(box, 'btn small');
      } catch (e) { console.warn('serah terima online: tombol filter', e); }
    };
  }

  // bar aksi (etiket yang dicentang)
  const selBarAsli = window.updateSelBar;
  if (typeof selBarAsli === 'function') {
    window.updateSelBar = function () {
      selBarAsli.apply(this, arguments);
      try {
        const bar = document.getElementById('selBar');
        if (!bar || bar.classList.contains('hidden')) return;
        if (window._dash && window._dash.jenis === 'obat') return;
        sisipkan(bar.querySelector('.sel-actions'), 'btn');
      } catch (e) { console.warn('serah terima online: tombol pilihan', e); }
    };
  }

  // Bila dashboard sudah sempat tergambar, gambar ulang bagian yang diberi tombol.
  try {
    if (typeof CURRENT_ROUTE !== 'undefined' && CURRENT_ROUTE === 'dashboard' && document.getElementById('dashFilters')) {
      window.renderDashFilters();
      if (typeof syncSelectionUI === 'function') syncSelectionUI();
    }
  } catch (e) { console.warn('serah terima online: gambar ulang', e); }
})();

/* ============================================================
   3) PASANG TOMBOL di Daftar Etiket (kemo) TANPA mengubah js/app.js
   Memakai pola "kait" yang sama dengan js/sitostatika.js: fungsi asli
   dipanggil dulu, baru tombol ditambahkan. Aman bila dipanggil berulang.
   ============================================================ */
(function () {
  function buatTombol(kelas) {
    const b = document.createElement('button');
    b.className = kelas;
    b.setAttribute('data-st-online', '1');
    b.textContent = '📲 Daftarkan ke Serah Terima Online';
    b.title = 'Buat dokumen serah terima online + link untuk perawat (etiket yang dicentang, atau sesuai tanggal yang dipilih)';
    b.onclick = () => daftarkanSerahTerimaOnline();
    return b;
  }
  function pasang(container, kelas) {
    if (!container || container.querySelector('[data-st-online]')) return;
    const ref = Array.from(container.querySelectorAll('button')).find(b => /Bukti Serah Terima/i.test(b.textContent));
    const tombol = buatTombol(kelas);
    if (ref) ref.insertAdjacentElement('afterend', tombol); else container.appendChild(tombol);
  }
  const kemo = () => window._dash && window._dash.jenis === 'kemo';

  // bar filter tanggal
  if (typeof window.renderDashFilters === 'function') {
    const filtersAsli = window.renderDashFilters;
    window.renderDashFilters = function () {
      filtersAsli.apply(this, arguments);
      try { if (kemo()) pasang(document.getElementById('dashFilters'), 'btn small'); }
      catch (e) { console.warn('serah terima online: tombol filter', e); }
    };
  }
  // bar aksi (etiket yang dicentang)
  if (typeof window.updateSelBar === 'function') {
    const selBarAsli = window.updateSelBar;
    window.updateSelBar = function () {
      selBarAsli.apply(this, arguments);
      try {
        const bar = document.getElementById('selBar');
        if (!bar || bar.classList.contains('hidden') || !kemo()) return;
        pasang(bar.querySelector('.sel-actions'), 'btn');
      } catch (e) { console.warn('serah terima online: tombol pilihan', e); }
    };
  }
  // bila Daftar Etiket sudah sempat tergambar sebelum file ini dimuat
  try {
    if (CURRENT_ROUTE === 'dashboard' && document.getElementById('dashFilters')) {
      window.renderDashFilters();
      if (typeof syncSelectionUI === 'function') syncSelectionUI();
    }
  } catch (e) { console.warn('serah terima online: gambar ulang', e); }
})();
