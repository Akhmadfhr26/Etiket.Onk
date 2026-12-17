/* ============================================================
   ORDER DISPENSING (perawat -> Farmasi)
   Perawat mengklik "Order Dispensing" per sediaan (atau per pasien). Hanya sediaan yang sudah diorder
   yang muncul sebagai "siap dispensing" di menu Serah Terima Online milik Farmasi
   (dicek juga di database: fungsi dispensing_serah_terima).
   Tabel & fungsi: supabase/schema_order_dispensing.sql
   Memakai fungsi bantu dari serah-terima-farmasi.js (stSnapshot, stJam, stPesanSkema, ...).
   ============================================================ */
let OD_TGL = null;       // tanggal yang dibuka (yyyy-mm-dd)
let OD_FILTER = 'semua'; // semua | belum_order | diorder | diproses | terima | kembali
let OD_SIBUK = false;
let OD_VIEW = null;      // { entries }

const OD_LABEL = {
  belum_order: '○ Belum diorder', diorder: '📨 Sudah diorder · menunggu Farmasi', diproses: '🧪 Diproses Farmasi',
  diserahkan: '📤 Sudah diserahkan · cek link serah terima', terima: '✓ Selesai diterima', kembali: '↩ Dikembalikan'
};
const OD_WARNA = { belum_order: '#6b7a72', diorder: '#1d6fb8', diproses: '#1d6fb8', diserahkan: '#9a5b00', terima: '#0f7a57', kembali: '#b42318' };

// hanya perawat & admin yang boleh mengorder; peran lain hanya melihat
function odBoleh() { return !!(window.PK && typeof PK.peran === 'function' && ['perawat', 'admin'].indexOf(PK.peran()) >= 0); }

function renderOrderDispensing(content) {
  if (!OD_TGL) OD_TGL = stTanggalDefault();
  content.innerHTML = '<div id="odBody"><p class="muted">Memuat...</p></div>';
  return odMuat();
}
PAGES.od_order = { title: 'Order Dispensing', sub: 'Pesan sediaan steril ke Farmasi — hanya yang sudah diorder yang diproses Farmasi', render: renderOrderDispensing };

function odGantiTgl(v) { if (!v) return; OD_TGL = v; odMuat(); }
function odTglHariIni(n) { OD_TGL = addDaysKey(localDateKey(new Date()), n); odMuat(); }
function odSetFilter(f) { OD_FILTER = f; odGambar(document.getElementById('odBody')); }

// status satu sediaan dari sudut pandang perawat
function odStatus(e) {
  const it = e.item;
  if (it) {
    if (it.diterima_at) return 'terima';
    if (it.dikembalikan_at) return 'kembali';
    if (it.diserahkan_at) return 'diserahkan';
    return 'diproses';
  }
  return e.order ? 'diorder' : 'belum_order';
}

async function odMuat() {
  const body = document.getElementById('odBody'); if (!body) return;
  const tgl = OD_TGL;
  try {
    const er = await supabase.from('etiket').select('*').order('created_at', { ascending: false });
    if (!er.error && er.data) CACHE.etiket = er.data;
  } catch (_) { /* pakai cache */ }

  const od = await supabase.from('order_dispensing').select('*').eq('tanggal', tgl).eq('status', 'diorder');
  if (!document.getElementById('odBody') || tgl !== OD_TGL) return;
  if (od.error) { body.innerHTML = `<div class="msg warn">${stPesanSkema(od.error)} (Order Dispensing: jalankan <b>schema_order_dispensing.sql</b> di Supabase.)</div>`; return; }
  const ordMap = new Map((od.data || []).map(o => [String(o.etiket_id), o]));

  // status proses Farmasi (dispensing / diserahkan / diterima) bila tabel serah terima tersedia
  const dr = await supabase.from('serah_terima_dokumen').select('*, serah_terima_item(*)')
    .eq('tanggal', tgl).neq('status', 'dibatalkan').order('dibuat_at', { ascending: false }).limit(1);
  const dok = (!dr.error && dr.data && dr.data[0]) || null;
  const itemMap = new Map(((dok && dok.serah_terima_item) || []).map(i => [String(i.etiket_id), i]));

  const rows = CACHE.etiket.filter(r => localDateKey(r.tanggal_dibuat) === tgl).sort((a, b) =>
    String(a.lokasi || '').localeCompare(String(b.lokasi || ''), 'id') ||
    String(a.nama_pasien || '').localeCompare(String(b.nama_pasien || ''), 'id') ||
    (new Date(a.tanggal_dibuat) - new Date(b.tanggal_dibuat)) || ((a.hari_ke || 0) - (b.hari_ke || 0)));
  OD_VIEW = { entries: rows.map(r => ({ id: String(r.id), s: stSnapshot(r), order: ordMap.get(String(r.id)) || null, item: itemMap.get(String(r.id)) || null })) };
  odGambar(body);
}

function odGambar(body) {
  if (!body || !OD_VIEW) return;
  const entries = OD_VIEW.entries, boleh = odBoleh();
  const cnt = { belum_order: 0, diorder: 0, diproses: 0, diserahkan: 0, terima: 0, kembali: 0 };
  entries.forEach(e => cnt[odStatus(e)]++);
  const total = entries.length;
  const map = new Map();
  entries.forEach(e => {
    const k = e.s.no_rm || e.s.pasien || '-';
    if (!map.has(k)) map.set(k, { key: String(k), pasien: e.s.pasien, no_rm: e.s.no_rm, ruang: e.s.ruang, list: [] });
    map.get(k).list.push(e);
  });
  const semuaGrup = Array.from(map.values());
  const filterOk = (st) => OD_FILTER === 'semua' || st === OD_FILTER || (OD_FILTER === 'diproses' && st === 'diserahkan');
  const grup = semuaGrup.filter(g => g.list.some(e => filterOk(odStatus(e))));
  const chip = (k, label, n) => `<button class="st-chip ${OD_FILTER === k ? 'on' : ''}" onclick="odSetFilter('${k}')">${label} (${n})</button>`;
  const idsBelum = list => escapeHtml(list.filter(e => odStatus(e) === 'belum_order').map(e => e.id).join(','));
  const semuaBelum = entries.filter(e => odStatus(e) === 'belum_order');

  let ruangSebelum = null;
  const kartu = grup.map(g => {
    const nBelum = g.list.filter(e => odStatus(e) === 'belum_order').length;
    const tampil = g.list.filter(e => filterOk(odStatus(e)));
    const ruang = g.ruang || 'Tanpa ruang';
    const judulRuang = ruang !== ruangSebelum ? `<div class="st-ruang">${escapeHtml(ruang)}</div>` : '';
    ruangSebelum = ruang;
    const st = nBelum ? 'belum_order' : (g.list.every(e => odStatus(e) === 'terima') ? 'terima' : 'diorder');
    return judulRuang + `<div class="card st-card s-${st === 'belum_order' ? 'tunggu_order' : 'belum'} open">
        <div class="filter-line st-head">
          <div><b>${escapeHtml(g.pasien)}</b> <span class="muted">· RM ${escapeHtml(g.no_rm || '-')} · ${g.list.length} sediaan</span></div>
          <span class="spacer"></span>
          ${boleh && nBelum ? `<button class="btn small" data-ids="${idsBelum(g.list)}" onclick="odOrderTombol(this)">📨 Order Dispensing (${nBelum})</button>` : ''}
        </div>
        <div class="st-body">${tampil.map(e => {
          const es = odStatus(e), s = e.s, it = e.item;
          const pill = {
            belum_order: '<span class="pill off">○ Belum diorder</span>',
            diorder: `<span class="pill info">📨 Diorder ${escapeHtml(stJam(e.order && e.order.diorder_at))}${e.order && e.order.diorder_oleh ? ' · ' + escapeHtml(e.order.diorder_oleh) : ''}</span>`,
            diproses: '<span class="pill info">🧪 Diproses Farmasi</span>',
            diserahkan: `<span class="pill warn">📤 Diserahkan ${escapeHtml(stJam(it && it.diserahkan_at))}</span>`,
            terima: `<span class="pill ok">✓ Diterima ${escapeHtml((it && it.diterima_oleh) || '')}</span>`,
            kembali: '<span class="pill bad">↩ Dikembalikan</span>'
          }[es];
          const aksi = !boleh ? '' : {
            belum_order: `<button class="btn small" data-ids="${escapeHtml(e.id)}" onclick="odOrderTombol(this)">📨 Order</button>`,
            diorder: `<button class="btn ghost small" onclick="odBatal('${escapeHtml(e.id)}')" title="Batalkan order (hanya selama Farmasi belum memproses)">✕ Batalkan order</button>`
          }[es] || '';
          return `<div class="st-item st-it-${es}"><div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;align-items:center;width:100%;">
              <span>${s.hari_ke ? `<span class="badge">H-${escapeHtml(s.hari_ke)}</span> ` : ''}<b>${escapeHtml(s.obat)}</b>
                <span class="muted">${s.pelarut ? ' · ' + escapeHtml(s.pelarut) : ''}</span></span>
              <span class="od-aksi">${pill}${aksi}</span></div></div>`;
        }).join('')}</div>
      </div>`;
  }).join('');

  body.innerHTML = `
    <div class="card">
      <div class="filter-line">
        <h2 style="margin:0;">Order dispensing</h2>
        <input type="date" class="st-date" value="${escapeHtml(OD_TGL)}" onchange="odGantiTgl(this.value)">
        <button class="btn ghost small" onclick="odTglHariIni(0)">Hari ini</button>
        <button class="btn ghost small" onclick="odTglHariIni(1)">Besok</button>
        <span class="spacer"></span>
        <button class="btn ghost small" onclick="odMuat()">↻ Muat ulang</button>
      </div>
      <div class="muted" style="margin-top:6px;">${escapeHtml(stFmtTglPanjang(OD_TGL))} · ${semuaGrup.length} pasien · ${total} sediaan</div>
      ${boleh ? '' : '<div class="msg warn" style="margin:10px 0 0;">Anda hanya dapat melihat. Order dispensing hanya dapat dibuat oleh perawat.</div>'}
      ${cnt.kembali ? `<div class="msg bad" style="margin:10px 0 0;">↩ ${cnt.kembali} sediaan dikembalikan ke Farmasi.</div>` : ''}
      <div class="st-stats">
        <div class="st-stat belum"><b>${cnt.belum_order}</b><span>○ Belum diorder</span></div>
        <div class="st-stat disp"><b>${cnt.diorder}</b><span>📨 Menunggu Farmasi</span></div>
        <div class="st-stat tunggu"><b>${cnt.diproses + cnt.diserahkan}</b><span>🧪 Diproses / diserahkan</span></div>
        <div class="st-stat terima"><b>${cnt.terima}</b><span>✓ Diterima</span></div>
        <div class="st-stat kembali"><b>${cnt.kembali}</b><span>↩ Dikembalikan</span></div>
      </div>
      ${boleh && semuaBelum.length ? `<div style="margin-top:12px;"><button class="btn" data-ids="${escapeHtml(semuaBelum.map(e => e.id).join(','))}" onclick="odOrderTombol(this, true)">📨 Order semua yang belum (${semuaBelum.length})</button></div>` : ''}
      <div class="st-chips">${chip('semua', 'Semua', total)}${chip('belum_order', '○ Belum diorder', cnt.belum_order)}${chip('diorder', '📨 Menunggu Farmasi', cnt.diorder)}${chip('diproses', '🧪 Diproses', cnt.diproses + cnt.diserahkan)}${chip('terima', '✓ Diterima', cnt.terima)}${chip('kembali', '↩ Dikembalikan', cnt.kembali)}</div>
    </div>
    ${grup.length ? kartu : `<div class="card"><div class="muted" style="padding:14px 4px;">${total ? 'Tidak ada sediaan pada filter ini.' : 'Tidak ada etiket kemo pada tanggal ini. Pilih tanggal lain di atas.'}</div></div>`}`;
}

function odBukaKunci() { OD_SIBUK = true; document.querySelectorAll('#odBody button').forEach(b => b.disabled = true); }

function odOrderTombol(btn, semua) {
  const ids = (btn.dataset.ids || '').split(',').filter(Boolean);
  if (semua && !confirm('Order dispensing untuk ' + ids.length + ' sediaan yang belum diorder pada tanggal ini?')) return;
  odOrder(ids);
}

async function odOrder(ids) {
  if (OD_SIBUK || !OD_VIEW) return;
  const set = new Set(ids.map(String));
  const dipilih = OD_VIEW.entries.filter(e => set.has(e.id) && odStatus(e) === 'belum_order');
  if (!dipilih.length) { odMuat(); return; }
  odBukaKunci();
  const { data, error } = await supabase.rpc('od_buat', { p_tanggal: OD_TGL, p_items: dipilih.map(e => e.s) });
  OD_SIBUK = false;
  if (error || !data) alert(stPesanError(error));
  await odMuat();
}

async function odBatal(etiketId) {
  if (OD_SIBUK) return;
  if (!confirm('Batalkan order dispensing sediaan ini? Farmasi tidak akan bisa memprosesnya sampai diorder lagi.')) return;
  odBukaKunci();
  const { data, error } = await supabase.rpc('od_batal', { p_etiket_id: String(etiketId), p_alasan: null });
  OD_SIBUK = false;
  if (error) alert(stPesanError(error));
  else if (data && data.ok === false) alert(data.error === 'sudah_diproses' ? 'Tidak bisa dibatalkan: Farmasi sudah memproses sediaan ini.' : 'Order tidak ditemukan.');
  await odMuat();
}
