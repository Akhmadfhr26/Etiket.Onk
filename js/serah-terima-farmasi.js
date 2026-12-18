/* ============================================================
   SERAH TERIMA ONLINE (KEMO) — SISI FARMASI
   Cara kerja (sama seperti Bukti Serah Terima cetak: per TANGGAL):
     1. Menu "Serah Terima Online" otomatis berisi semua etiket kemo pada tanggal
        yang dipilih, dikelompokkan per pasien.
     2. Link untuk perawat = 1 dokumen per tanggal (tetap, bisa dibagikan lebih awal).
     3. Perawat BARU melihat sediaan setelah petugas Farmasi klik "Serahkan"
        (per sediaan, per pasien, atau semua). Lalu perawat mencentang Diterima.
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
   1) MENU "SERAH TERIMA ONLINE": per tanggal, otomatis terisi dari etiket kemo
   ============================================================ */
let ST_TGL = null;     // tanggal yang sedang dibuka (yyyy-mm-dd)
let ST_SIBUK = false;  // mencegah klik ganda
let ST_VIEW = null;    // { dok, entries } hasil muat terakhir

function stSnapshot(r) {
  return {
    etiket_id: String(r.id), pasien: r.nama_pasien || '', no_rm: r.no_rm || '', ruang: r.lokasi || '',
    obat: stObatDosis(r), hari_ke: r.hari_ke ? String(r.hari_ke) : '', pelarut: r.pelarut || '', bud: stBud(r)
  };
}
function stTanggalDefault() {
  const d = window._dash || {};
  const today = localDateKey(new Date());
  return d.range === 'tomorrow' ? addDaysKey(today, 1) : (d.range === 'date' && d.date ? d.date : today);
}

/* Pintasan dari Daftar Etiket: buka menu Serah Terima Online pada tanggal etiket yang dicentang
   (atau tanggal yang sedang dipilih di Daftar Etiket). Tidak ada lagi "pilih etiket dulu". */
function daftarkanSerahTerimaOnline(ids) {
  let key = null;
  if (Array.isArray(ids) && ids.length) {
    const set = new Set(ids.map(String)), hit = {};
    CACHE.etiket.filter(r => set.has(String(r.id))).forEach(r => { const k = localDateKey(r.tanggal_dibuat); hit[k] = (hit[k] || 0) + 1; });
    key = Object.keys(hit).sort((a, b) => hit[b] - hit[a])[0] || null;
  }
  ST_TGL = key || stTanggalDefault();
  navigate('serah_terima');
}

function renderSerahTerima(content) {
  if (!ST_TGL) ST_TGL = stTanggalDefault();
  content.innerHTML = '<div id="stBody"><p class="muted">Memuat...</p></div>';
  return stMuat();
}
PAGES.serah_terima = { title: 'Serah Terima Online', sub: 'Serahkan sediaan kemo ke perawat lewat link (tanpa login)', render: renderSerahTerima };

function stGantiTgl(v) { if (!v) return; ST_TGL = v; stMuat(); }
function stTglHariIni(n) { ST_TGL = addDaysKey(localDateKey(new Date()), n); stMuat(); }

function stPill(d) {
  const lewat = d.status === 'aktif' && d.kedaluwarsa_at && new Date(d.kedaluwarsa_at) < new Date();
  if (lewat) return '<span class="pill off">Link kedaluwarsa</span>';
  return { aktif: '<span class="pill warn">Aktif</span>', selesai: '<span class="pill ok">Ditutup</span>', dibatalkan: '<span class="pill off">Dibatalkan</span>' }[d.status] || '';
}
function stJam(d) { const x = new Date(d); return isNaN(x) ? '' : x.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }); }

async function stMuat() {
  const body = document.getElementById('stBody'); if (!body) return;
  const tgl = ST_TGL;

  // etiket terbaru (agar pasien yang baru diinput langsung muncul)
  try {
    const er = await supabase.from('etiket').select('*').order('created_at', { ascending: false });
    if (!er.error && er.data) CACHE.etiket = er.data;
  } catch (_) { /* pakai cache */ }

  const dr = await supabase.from('serah_terima_dokumen').select('*, serah_terima_item(*)')
    .eq('tanggal', tgl).neq('status', 'dibatalkan').order('dibuat_at', { ascending: false }).limit(1);
  if (!document.getElementById('stBody') || tgl !== ST_TGL) return; // pindah halaman/tanggal saat menunggu
  if (dr.error) { body.innerHTML = `<div class="msg warn">${stPesanSkema(dr.error)}</div>`; return; }
  const dok = (dr.data && dr.data[0]) || null;
  const items = dok ? (dok.serah_terima_item || []).slice().sort((a, b) => (a.urutan || 0) - (b.urutan || 0)) : [];
  const byEtiket = new Map(items.map(i => [String(i.etiket_id), i]));

  // ORDER DISPENSING dari perawat: hanya sediaan yang sudah diorder yang boleh di-dispensing
  const od = await supabase.from('order_dispensing').select('*').eq('tanggal', tgl).eq('status', 'diorder');
  if (!document.getElementById('stBody') || tgl !== ST_TGL) return;
  if (od.error) { body.innerHTML = `<div class="msg warn">${stPesanSkema(od.error)} (Order Dispensing: jalankan <b>schema_order_dispensing.sql</b> di Supabase.)</div>`; return; }
  const ordMap = new Map((od.data || []).map(o => [String(o.etiket_id), o]));

  const rows = CACHE.etiket.filter(r => localDateKey(r.tanggal_dibuat) === tgl).sort((a, b) =>
    String(a.lokasi || '').localeCompare(String(b.lokasi || ''), 'id') ||
    String(a.nama_pasien || '').localeCompare(String(b.nama_pasien || ''), 'id') ||
    (new Date(a.tanggal_dibuat) - new Date(b.tanggal_dibuat)) || ((a.hari_ke || 0) - (b.hari_ke || 0)));
  const entries = rows.map(r => ({ id: String(r.id), s: stSnapshot(r), item: byEtiket.get(String(r.id)) || null, order: ordMap.get(String(r.id)) || null }));
  // item yang sudah diserahkan tetapi etiketnya sudah dihapus/diubah tanggalnya: tetap tampil
  const dikenal = new Set(entries.map(e => e.id));
  items.forEach(i => { if (!dikenal.has(String(i.etiket_id))) entries.push({ id: String(i.etiket_id), s: Object.assign({ etiket_id: i.etiket_id }, i.snapshot || {}), item: i, order: null }); });
  ST_VIEW = { dok, entries };
  stGambar(body);
}

let ST_FILTER = 'semua';          // semua | belum | dispensing | tunggu | terima | kembali
let ST_FOKUS = null;              // kunci pasien yang baru di-dispensing (digulir & disorot)
const ST_BUKA = new Set();        // kunci pasien selesai yang dibuka manual
const ST_ALASAN = { salah_pasien: 'Salah pasien', salah_obat: 'Salah obat', salah_dosis: 'Salah dosis',
                    kemasan_rusak: 'Kemasan rusak / bocor', label_tidak_sesuai: 'Label tidak sesuai', lainnya: 'Lainnya' };
function stGeserTgl(n) { ST_TGL = addDaysKey(ST_TGL, n); stMuat(); }
// klik kartu pasien pada papan: buka filter "semua" lalu gulir ke kartu rincian pasien itu
function stFokusPasien(key) {
  ST_FILTER = 'semua'; ST_BUKA.add(key); ST_FOKUS = key;
  stGambar(document.getElementById('stBody'));
}
function stSetFilter(f) { ST_FILTER = f; stGambar(document.getElementById('stBody')); }
function stToggleBuka(k) { if (ST_BUKA.has(k)) ST_BUKA.delete(k); else ST_BUKA.add(k); stGambar(document.getElementById('stBody')); }

/* Status satu sediaan: belum -> dispensing -> tunggu (diserahkan) -> terima | kembali */
function stStatusEntry(e) {
  const it = e.item;
  if (!it) return e.order ? 'belum' : 'tunggu_order'; // belum diorder perawat -> belum boleh di-dispensing
  if (it.diterima_at) return 'terima';
  if (it.dikembalikan_at) return 'kembali';
  if (it.diserahkan_at) return 'tunggu';
  return 'dispensing';
}
// Status pasien = yang paling butuh tindakan Farmasi
function stStatusPasien(g) {
  const st = g.list.map(stStatusEntry);
  for (const k of ['kembali', 'belum', 'dispensing', 'tunggu', 'tunggu_order']) if (st.includes(k)) return k;
  return 'terima';
}
const ST_LABEL = { tunggu_order: '⏸ Menunggu order perawat', belum: '📨 Sudah diorder · siap dispensing', dispensing: '🧪 Dispensing · siap dicek', tunggu: '⏳ Menunggu perawat', terima: '✓ Selesai diterima', kembali: '↩ Dikembalikan perawat' };
const ST_WARNA = { tunggu_order: '#8a6d3b', belum: '#6b7a72', dispensing: '#1d6fb8', tunggu: '#9a5b00', terima: '#0f7a57', kembali: '#b42318' };

function stGambar(body) {
  if (!body) return;
  const { dok, entries } = ST_VIEW;
  const aktif = !dok || dok.status === 'aktif';
  const ditutup = dok && dok.status === 'selesai';
  const cnt = { tunggu_order: 0, belum: 0, dispensing: 0, tunggu: 0, terima: 0, kembali: 0 };
  entries.forEach(e => cnt[stStatusEntry(e)]++);
  const total = entries.length;
  const pct = n => total ? Math.round(n / total * 100) : 0;

  const map = new Map();
  entries.forEach(e => {
    const k = e.s.no_rm || e.s.pasien || '-';
    if (!map.has(k)) map.set(k, { key: String(k), pasien: e.s.pasien, no_rm: e.s.no_rm, ruang: e.s.ruang, list: [] });
    map.get(k).list.push(e);
  });
  const semuaGrup = Array.from(map.values());
  const grup = semuaGrup.filter(g => ST_FILTER === 'semua' || g.list.some(e => stStatusEntry(e) === ST_FILTER));

  const linkHtml = dok ? `
      <details class="st-linkdet" style="margin-top:12px;" ${cnt.tunggu + cnt.terima + cnt.kembali === 0 ? 'open' : ''}>
        <summary>🔗 Link perawat &amp; pengaturan dokumen</summary>
        <div class="muted" style="margin:8px 0 4px;">Satu link untuk tanggal ini. Perawat hanya melihat sediaan yang <b>sudah Anda serahkan</b> (bukan yang masih Dispensing).</div>
        <input class="st-linkbox" id="stLinkBox" type="text" readonly value="${escapeHtml(stLink(dok.token))}" onfocus="this.select()">
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px;">
          <button class="btn small" onclick="stSalin(document.getElementById('stLinkBox').value, this)">📋 Salin Link</button>
          <a class="btn small" style="text-decoration:none;" target="_blank" rel="noopener" href="${escapeHtml(stWaUrl(dok.token, dok.tanggal))}">💬 WhatsApp</a>
        </div>
        <div class="muted" style="margin-top:6px;">Berlaku sampai ${dok.kedaluwarsa_at ? escapeHtml(fmtDateTime(dok.kedaluwarsa_at)) : 'tanpa batas'} · dibuat ${escapeHtml(fmtDateTime(dok.dibuat_at))} oleh ${escapeHtml(dok.dibuat_oleh || '-')}</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px;padding-top:10px;border-top:1px dashed var(--border);">
          ${ditutup ? `<button class="btn ghost small" onclick="stUbahStatus('${dok.id}','aktif')">Buka kembali dokumen</button>`
                    : `<button class="btn ghost small" onclick="stUbahStatus('${dok.id}','selesai')">Tutup dokumen</button>`}
          <button class="btn ghost small" style="color:#b42318;border-color:#f3c4bf;" onclick="stUbahStatus('${dok.id}','batalkan_x')">Batalkan link…</button>
        </div>
      </details>`
    : `<div class="muted" style="margin-top:10px;">Belum ada link untuk tanggal ini. Link otomatis dibuat saat Dispensing pertama, atau buat sekarang agar bisa dibagikan lebih dulu (perawat melihat daftar kosong sampai ada yang diserahkan).</div>
       <div style="margin-top:8px;"><button class="btn small" onclick="stSerahkan([])">🔗 Buat link perawat</button></div>`;

  const chip = (k, label, n) => `<button class="st-chip ${ST_FILTER === k ? 'on' : ''}" onclick="stSetFilter('${k}')">${label} (${n})</button>`;
  const idsDari = (g, st) => escapeHtml(g.list.filter(e => stStatusEntry(e) === st).map(e => e.id).join(','));
  const siapSerah = entries.filter(e => stStatusEntry(e) === 'dispensing');

  let ruangSebelum = null;
  const kartu = grup.map(g => {
    const st = stStatusPasien(g);
    const nBelum = g.list.filter(e => stStatusEntry(e) === 'belum').length;
    const nDisp = g.list.filter(e => stStatusEntry(e) === 'dispensing').length;
    const tampil = g.list.filter(e => ST_FILTER === 'semua' || stStatusEntry(e) === ST_FILTER);
    const selesai = st === 'terima', terbuka = !selesai || ST_BUKA.has(g.key) || ST_FILTER === 'terima';
    const ruang = g.ruang || 'Tanpa ruang';
    const judulRuang = ruang !== ruangSebelum ? `<div class="st-ruang">${escapeHtml(ruang)}</div>` : '';
    ruangSebelum = ruang;
    const nTunggu = g.list.filter(e => stStatusEntry(e) === 'tunggu_order').length;
    // tombol per pasien: Dispensing untuk yang sudah diorder perawat, Serahkan untuk yang sudah dicek
    const aksiPasien = !aktif ? '' : `
        ${nTunggu ? `<span class="muted" style="font-size:12px;">⏸ ${nTunggu} menunggu order perawat</span>` : ''}
        ${nBelum ? `<button class="btn small ${nDisp ? 'ghost' : ''}" data-ids="${idsDari(g, 'belum')}" data-key="${escapeHtml(g.key)}" onclick="event.stopPropagation();stDispensingTombol(this)">🧪 Dispensing (${nBelum})</button>` : ''}
        ${nDisp ? `<button class="btn small" data-ids="${idsDari(g, 'dispensing')}" onclick="event.stopPropagation();stSerahkanTombol(this)">📤 Serahkan (${nDisp})</button>` : ''}`;
    return judulRuang + `<div class="card st-card s-${st} ${terbuka ? 'open' : ''}" data-key="${escapeHtml(g.key)}">
        <div class="filter-line st-head" ${selesai ? `onclick="stToggleBuka('${escapeHtml(g.key)}')"` : ''}>
          <div><b>${escapeHtml(g.pasien)}</b> <span class="muted">· RM ${escapeHtml(g.no_rm || '-')} · ${g.list.length} sediaan</span>
            <div style="margin-top:3px;font-size:12px;font-weight:800;color:${ST_WARNA[st]};">${ST_LABEL[st]}${selesai ? (terbuka ? ' ▴' : ' ▾') : ''}</div></div>
          <span class="spacer"></span>
          ${aksiPasien}
        </div>
        <div class="st-body">${tampil.map(e => {
          const it = e.item, s = e.s, es = stStatusEntry(e);
          const pill = {
            tunggu_order: '<span class="pill off">⏸ Belum diorder perawat</span>',
            belum: `<span class="pill info">📨 Diorder ${e.order ? escapeHtml(stJam(e.order.diorder_at)) : ''}${e.order && e.order.diorder_oleh ? ' · ' + escapeHtml(e.order.diorder_oleh) : ''}</span>`,
            dispensing: `<span class="pill info">🧪 Dispensing ${it ? escapeHtml(stJam(it.dispensing_at)) : ''}${it && it.dispensing_oleh ? ' · ' + escapeHtml(it.dispensing_oleh) : ''}</span>`,
            tunggu: it ? `<span class="pill warn">⏳ Diserahkan ${escapeHtml(stJam(it.diserahkan_at))}</span>` : '',
            terima: it ? `<span class="pill ok">✓ Diterima ${escapeHtml(it.diterima_oleh || '')}</span> <span class="muted">${escapeHtml(stJam(it.diterima_at))}</span>` : '',
            kembali: '<span class="pill bad">↩ Dikembalikan</span>'
          }[es];
          const aksi = !aktif ? '' : {
            belum: `<button class="btn small" data-ids="${escapeHtml(e.id)}" data-key="${escapeHtml(g.key)}" onclick="stDispensingTombol(this)">🧪 Dispensing</button>`,
            dispensing: `<button class="btn small" data-ids="${escapeHtml(e.id)}" onclick="stSerahkanTombol(this)">📤 Serahkan</button>
                         <button class="btn ghost small" onclick="stUbahItem('${escapeHtml(it && it.id)}','batal_dispensing')" title="Batalkan dispensing">✕</button>`,
            tunggu: `<button class="btn ghost small" onclick="stUbahItem('${escapeHtml(it && it.id)}','tarik')" title="Tarik kembali ke Dispensing (hanya selama belum diterima perawat)">↩ Tarik</button>`,
            tunggu_order: '',
            terima: '',
            kembali: `<button class="btn small" onclick="stUbahItem('${escapeHtml(it && it.id)}','dispensing_ulang')">🧪 Dispensing ulang</button>`
          }[es];
          const info = es === 'kembali' && it ? `<div class="st-kembali">↩ <b>${escapeHtml(ST_ALASAN[it.alasan_kembali] || it.alasan_kembali || '')}</b>${it.catatan_kembali ? ' — “' + escapeHtml(it.catatan_kembali) + '”' : ''}
              <span class="muted"> · oleh ${escapeHtml(it.dikembalikan_oleh || '-')} · ${escapeHtml(stJam(it.dikembalikan_at))}</span></div>` : '';
          return `<div class="st-item st-it-${es}"><div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;align-items:center;width:100%;">
              <span>${s.hari_ke ? `<span class="badge">H-${escapeHtml(s.hari_ke)}</span> ` : ''}<b>${escapeHtml(s.obat)}</b>
                <span class="muted">${s.pelarut ? ' · ' + escapeHtml(s.pelarut) : ''}${s.bud ? ' · BUD ' + escapeHtml(s.bud) : ''}</span></span>
              <span style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">${pill}${aksi}</span></div>${info}</div>`;
        }).join('')}</div>
      </div>`;
  }).join('');

  // papan alur: pasien tampil sebagai kartu kecil pada tahap tempat sediaannya berada; klik judul kolom = filter
  const TAHAP = [['tunggu_order', '⏸', 'Menunggu order'], ['belum', '📨', 'Siap dispensing'], ['dispensing', '🧪', 'Dispensing'], ['tunggu', '📤', 'Diserahkan'], ['terima', '✓', 'Diterima']];
  if (cnt.kembali) TAHAP.push(['kembali', '↩', 'Dikembalikan']);
  const papan = TAHAP.map(([k, ic, lb]) => {
    const peng = semuaGrup.map(g => ({ g, n: g.list.filter(e => stStatusEntry(e) === k).length })).filter(x => x.n);
    return `<div class="st-col c-${k} ${ST_FILTER === k ? 'on' : ''}">
        <button class="st-col-h" onclick="stSetFilter('${ST_FILTER === k ? 'semua' : k}')" title="${ST_FILTER === k ? 'Tampilkan semua' : 'Tampilkan hanya tahap ini'}"><span>${ic} ${lb}</span><b>${cnt[k]}</b></button>
        <div class="st-col-b">${peng.map(x => `<a class="st-pc" onclick="stFokusPasien('${escapeHtml(x.g.key)}')"><b>${escapeHtml(x.g.pasien)}</b><small>${x.n} sediaan${x.g.ruang ? ' · ' + escapeHtml(x.g.ruang) : ''}</small></a>`).join('') || '<span class="st-kosong">—</span>'}</div>
      </div>`;
  }).join('');

  body.innerHTML = `
    <div class="card st-top">
      <div class="st-top-row">
        <div class="st-top-judul">
          <h2 style="margin:0;">Serah terima kemo</h2>
          <div class="muted">${escapeHtml(stFmtTglPanjang(ST_TGL))} · ${semuaGrup.length} pasien · ${total} sediaan ${dok ? stPill(dok) : ''}</div>
        </div>
        <div class="st-datenav">
          <button class="btn ghost small" onclick="stGeserTgl(-1)" title="Hari sebelumnya">‹</button>
          <input type="date" class="st-date" value="${escapeHtml(ST_TGL)}" onchange="stGantiTgl(this.value)">
          <button class="btn ghost small" onclick="stGeserTgl(1)" title="Hari berikutnya">›</button>
          <button class="btn ghost small" onclick="stTglHariIni(0)">Hari ini</button>
        </div>
        <div class="st-top-act">
          <button class="btn ghost small" onclick="stMuat()" title="Muat ulang">↻</button>
          <button class="btn ghost small" onclick="navigate('riwayat_serah_terima')">🕘 Riwayat</button>
        </div>
      </div>
      ${cnt.kembali ? `<div class="msg bad" style="margin:12px 0 0;">↩ ${cnt.kembali} sediaan dikembalikan perawat — cek alasannya, perbaiki, lalu klik <b>Dispensing ulang</b>.
         <button class="btn small" style="margin-left:8px;" onclick="stSetFilter('kembali')">Lihat</button></div>` : ''}
      ${ditutup ? '<div class="msg warn" style="margin-top:12px;">Dokumen tanggal ini sudah ditutup. Buka kembali lewat pengaturan dokumen bila perlu menyerahkan lagi.</div>' : ''}
      <div class="st-board">${papan}</div>
      <div class="st-prog" title="${cnt.terima} diterima, ${cnt.tunggu} menunggu, ${cnt.dispensing} dispensing, ${cnt.belum} siap dispensing, ${cnt.tunggu_order} menunggu order"><i class="p-terima" style="width:${pct(cnt.terima)}%"></i><i class="p-tunggu" style="width:${pct(cnt.tunggu)}%"></i><i class="p-disp" style="width:${pct(cnt.dispensing)}%"></i></div>
      <div class="st-bar">
        ${ST_FILTER !== 'semua' ? `<button class="btn secondary small" onclick="stSetFilter('semua')">✕ Hapus filter (${escapeHtml((ST_LABEL[ST_FILTER] || ST_FILTER))})</button>` : '<span class="muted" style="font-size:12px;">Klik judul kolom untuk memfilter · klik nama pasien untuk membuka rinciannya di bawah.</span>'}
        <span class="spacer"></span>
        ${aktif && siapSerah.length ? `<button class="btn" data-ids="${escapeHtml(siapSerah.map(e => e.id).join(','))}" onclick="stSerahkanTombol(this)">📤 Serahkan semua yang sudah dispensing (${siapSerah.length})</button>` : ''}
      </div>
      ${linkHtml}
    </div>
    ${grup.length ? kartu : `<div class="card"><div class="muted" style="padding:14px 4px;">${total ? 'Tidak ada sediaan pada filter ini.' : 'Tidak ada etiket kemo pada tanggal ini. Pilih tanggal lain di atas.'}</div></div>`}`;

  // setelah Dispensing: gulir ke kartu pasien & sorot sebentar
  if (ST_FOKUS) {
    const el = Array.from(body.querySelectorAll('.st-card')).find(c => c.dataset.key === ST_FOKUS);
    ST_FOKUS = null;
    if (el) { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); el.classList.add('st-fokus'); setTimeout(() => el.classList.remove('st-fokus'), 2500); }
  }
  stBadge(cnt.kembali);
}

function stSerahkanTombol(btn) { stSerahkan((btn.dataset.ids || '').split(',').filter(Boolean)); }
function stDispensingTombol(btn) { stDispensing((btn.dataset.ids || '').split(',').filter(Boolean), btn.dataset.key || null); }

function stBukaKunci() { ST_SIBUK = true; document.querySelectorAll('#stBody button').forEach(b => b.disabled = true); }
function stKedaluwarsa() { return new Date(Date.now() + ST_BERLAKU_JAM * 3600000).toISOString(); }
function stPesanError(err) { return String(stPesanSkema(err || 'Tidak ada respons')).replace(/<[^>]+>/g, '').replace(/&gt;/g, '>'); }

// DISPENSING: tandai sediaan pasien sedang disiapkan/dicek (belum terlihat perawat)
async function stDispensing(ids, kunciPasien) {
  if (ST_SIBUK || !ST_VIEW) return;
  const set = new Set(ids.map(String));
  const dipilih = ST_VIEW.entries.filter(e => set.has(e.id) && !e.item && e.order && CACHE.etiket.some(r => String(r.id) === e.id));
  if (!dipilih.length) { alert('Sediaan belum diorder perawat. Minta perawat klik "Order Dispensing" terlebih dahulu.'); stMuat(); return; }
  stBukaKunci();
  const { data, error } = await supabase.rpc('dispensing_serah_terima', {
    p_tanggal: ST_TGL, p_items: dipilih.map(e => e.s), p_kedaluwarsa: stKedaluwarsa()
  });
  ST_SIBUK = false;
  if (error || !data) alert(stPesanError(error));
  else {
    ST_FOKUS = kunciPasien || (dipilih[0].s.no_rm || dipilih[0].s.pasien || '-');
    if (data.tanpa_order > 0) alert(data.tanpa_order + ' sediaan dilewati karena belum diorder perawat.');
  }
  await stMuat();
}

// SERAHKAN: hanya sediaan yang sudah dispensing
async function stSerahkan(ids) {
  if (ST_SIBUK || !ST_VIEW) return;
  const set = new Set(ids.map(String));
  const dipilih = ST_VIEW.entries.filter(e => set.has(e.id) && stStatusEntry(e) === 'dispensing');
  if (ids.length && !dipilih.length) { stMuat(); return; }
  if (dipilih.length) {
    const pasien = new Set(dipilih.map(e => e.s.no_rm || e.s.pasien)).size;
    if (!confirm('Serahkan ' + dipilih.length + ' sediaan (' + pasien + ' pasien) ke perawat?\nPastikan sudah dicek dan siap. Setelah diserahkan, sediaan langsung muncul di link perawat.')) return;
  }
  stBukaKunci();
  const { data, error } = await supabase.rpc('serahkan_serah_terima', {
    p_tanggal: ST_TGL, p_items: dipilih.map(e => ({ etiket_id: e.id })), p_kedaluwarsa: stKedaluwarsa()
  });
  ST_SIBUK = false;
  if (error || !data) alert(stPesanError(error));
  await stMuat();
}

// Ubah status satu sediaan: batal_dispensing | tarik | dispensing_ulang
async function stUbahItem(itemId, aksi) {
  if (ST_SIBUK) return;
  const tanya = { tarik: 'Tarik kembali sediaan ini dari link perawat ke Dispensing? (hanya bisa selama belum diterima)',
                  batal_dispensing: 'Batalkan dispensing sediaan ini?', dispensing_ulang: null }[aksi];
  if (tanya && !confirm(tanya)) return;
  stBukaKunci();
  const { data, error } = await supabase.rpc('st_ubah_item', { p_item_id: itemId, p_aksi: aksi });
  ST_SIBUK = false;
  if (error) alert('Gagal: ' + stPesanError(error));
  else if (data && data.ok === false) alert({ sudah_diterima: 'Sudah diterima perawat, tidak bisa diubah.', sudah_diserahkan: 'Sudah diserahkan; gunakan Tarik.', status_tidak_sesuai: 'Status sediaan sudah berubah. Data dimuat ulang.' }[data.error] || 'Gagal: ' + data.error);
  await stMuat();
}

// Lencana merah di menu: jumlah sediaan dikembalikan perawat yang belum ditindaklanjuti (dokumen aktif)
function stBadge(n) {
  const a = document.querySelector('.nav-item[data-route="serah_terima"]');
  if (!a) return;
  let b = a.querySelector('.st-badge');
  if (!n) { if (b) b.remove(); return; }
  if (!b) { b = document.createElement('span'); b.className = 'st-badge'; a.appendChild(b); }
  b.textContent = n; b.title = n + ' sediaan dikembalikan perawat';
}
async function stCekBadge() {
  try {
    const r = await supabase.from('serah_terima_item').select('id, serah_terima_dokumen!inner(status)')
      .eq('serah_terima_dokumen.status', 'aktif').not('dikembalikan_at', 'is', null);
    if (!r.error && r.data) stBadge(r.data.length);
  } catch (_) { /* abaikan */ }
}
setInterval(() => { if (!document.hidden && document.getElementById('appShell') && !document.getElementById('appShell').classList.contains('hidden')) stCekBadge(); }, 30000);
setTimeout(stCekBadge, 4000);

async function stUbahStatus(id, status) {
  if (status === 'batalkan_x') status = 'dibatalkan';
  const teks = { dibatalkan: 'Batalkan link ini? Link perawat tidak akan bisa dibuka lagi (serahkan ulang akan membuat link baru).',
                 selesai: 'Tutup dokumen ini? Perawat tidak bisa mencentang lagi dan Farmasi tidak bisa menyerahkan lagi sampai dibuka kembali.',
                 aktif: 'Buka kembali dokumen ini?' }[status];
  if (!confirm(teks)) return;
  const upd = { status, ditutup_at: status === 'selesai' ? new Date().toISOString() : null };
  const { error } = await supabase.from('serah_terima_dokumen').update(upd).eq('id', id);
  if (error) { alert('Gagal: ' + error.message); return; }
  stMuat();
}

// Segarkan otomatis tiap 20 detik selama menu ini terbuka (status diterima dari perawat)
setInterval(() => {
  if (typeof CURRENT_ROUTE !== 'undefined' && CURRENT_ROUTE === 'serah_terima' && !document.hidden && !ST_SIBUK) stMuat();
}, 20000);

/* ============================================================
   2) PASANG TOMBOL PINTASAN di Daftar Etiket (tampilan lama; tanpa mengubah js/app.js)
   Di tampilan per pasien, tombolnya dipasang langsung oleh js/daftar-pasien.js.
   ============================================================ */
(function () {
  function sudahAda(container) { return !!container.querySelector('[data-st-online]'); }
  function buatTombol(kelas) {
    const b = document.createElement('button');
    b.className = kelas; b.setAttribute('data-st-online', '1');
    b.textContent = '📲 Serah Terima Online';
    b.title = 'Buka Serah Terima Online untuk tanggal ini (otomatis berisi semua pasien kemo pada tanggal tersebut)';
    b.onclick = () => window.daftarkanSerahTerimaOnline(Array.from(window._sel.kemo));
    return b;
  }
  function sisipkan(container, kelas) {
    if (!container || sudahAda(container)) return;
    const ref = Array.from(container.querySelectorAll('button')).find(b => /Bukti Serah Terima/i.test(b.textContent));
    if (ref) ref.insertAdjacentElement('afterend', buatTombol(kelas)); else container.appendChild(buatTombol(kelas));
  }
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
})();
