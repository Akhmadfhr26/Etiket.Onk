/* ============================================================
   RIWAYAT SERAH TERIMA (per pasien)
   Menampilkan, per pasien per tanggal: waktu di-ORDER perawat, waktu MULAI dispensing,
   waktu DISERAHKAN Farmasi, dan waktu DITERIMA perawat (+ durasi tiap tahap),
   dengan rincian per sediaan. Bisa dicetak / disimpan PDF.
   Sumber data: order_dispensing, serah_terima_dokumen/_item/_log (hanya dibaca).
   Memakai fungsi bantu dari serah-terima-farmasi.js (stJam, stPesanSkema, stFmtTglPanjang).
   ============================================================ */
let RW_DARI = null, RW_SAMPAI = null, RW_CARI = '';
let RW_VIEW = null; // { hari: [{tanggal, pasien:[...]}], jumlahPasien }

function renderRiwayatSerahTerima(content) {
  if (!RW_SAMPAI) { RW_SAMPAI = localDateKey(new Date()); RW_DARI = addDaysKey(RW_SAMPAI, -6); }
  content.innerHTML = '<div id="rwBody"><p class="muted">Memuat...</p></div>';
  return rwMuat();
}
PAGES.riwayat_serah_terima = { title: 'Riwayat Serah Terima', sub: 'Waktu order, mulai dispensing, dan serah terima per pasien', render: renderRiwayatSerahTerima };

function rwRentang(hari) { RW_SAMPAI = localDateKey(new Date()); RW_DARI = addDaysKey(RW_SAMPAI, -(hari - 1)); rwMuat(); }
function rwGanti(dari, sampai) { if (dari) RW_DARI = dari; if (sampai) RW_SAMPAI = sampai; if (RW_DARI > RW_SAMPAI) RW_SAMPAI = RW_DARI; rwMuat(); }
function rwCari(v) { RW_CARI = v || ''; rwGambar(document.getElementById('rwBody')); const i = document.getElementById('rwCari'); if (i) { i.focus(); i.setSelectionRange(i.value.length, i.value.length); } }

const rwMs = v => { const t = v ? new Date(v).getTime() : NaN; return isNaN(t) ? null : t; };
function rwMin(a) { const x = a.map(rwMs).filter(v => v != null); return x.length ? Math.min.apply(null, x) : null; }
function rwMax(a) { const x = a.map(rwMs).filter(v => v != null); return x.length ? Math.max.apply(null, x) : null; }
// jam (HH.MM); bila beda hari dari tanggal dokumen ditambah (dd/mm)
function rwJam(ms, tgl) {
  if (ms == null) return '—';
  const d = new Date(ms), j = stJam(d);
  const k = localDateKey(d);
  return k === tgl ? j : j + ' (' + k.slice(8, 10) + '/' + k.slice(5, 7) + ')';
}
function rwDur(a, b) {
  if (a == null || b == null || b < a) return '';
  const m = Math.round((b - a) / 60000);
  return m < 60 ? m + ' mnt' : Math.floor(m / 60) + ' j ' + (m % 60) + ' mnt';
}

async function rwMuat() {
  const body = document.getElementById('rwBody'); if (!body) return;
  const a = RW_DARI, b = RW_SAMPAI;
  const [od, dr] = await Promise.all([
    supabase.from('order_dispensing').select('*').gte('tanggal', a).lte('tanggal', b).eq('status', 'diorder').limit(3000),
    supabase.from('serah_terima_dokumen').select('*, serah_terima_item(*)').gte('tanggal', a).lte('tanggal', b).neq('status', 'dibatalkan').order('tanggal', { ascending: false }).limit(500)
  ]);
  if (!document.getElementById('rwBody') || a !== RW_DARI || b !== RW_SAMPAI) return;
  if (dr.error) { body.innerHTML = `<div class="msg warn">${stPesanSkema(dr.error)}</div>`; return; }
  const dok = dr.data || [];
  const orders = od.error ? [] : (od.data || []);

  // waktu MULAI dispensing paling awal dari log (tetap ada walau sediaan dikembalikan lalu di-dispensing ulang)
  const mulaiLog = new Map();
  const dids = dok.map(d => d.id);
  for (let i = 0; i < dids.length; i += 40) {
    const lg = await supabase.from('serah_terima_log').select('etiket_id,aksi,waktu').in('dokumen_id', dids.slice(i, i + 40)).eq('aksi', 'dispensing').limit(5000);
    (lg.data || []).forEach(r => { const k = String(r.etiket_id), t = rwMs(r.waktu); if (t != null && (!mulaiLog.has(k) || t < mulaiLog.get(k))) mulaiLog.set(k, t); });
  }

  // satu baris per sediaan (etiket)
  const per = new Map();
  orders.forEach(o => { per.set(String(o.etiket_id), { id: String(o.etiket_id), tgl: o.tanggal, s: o.snapshot || {}, order: o, item: null }); });
  dok.forEach(d => (d.serah_terima_item || []).forEach(i => {
    const k = String(i.etiket_id || i.id), e = per.get(k) || { id: k, order: null };
    e.item = i; e.tgl = d.tanggal; e.s = Object.assign({}, e.s || {}, i.snapshot || {});
    per.set(k, e);
  }));
  per.forEach(e => {
    const it = e.item;
    e.tOrder = e.order ? rwMs(e.order.diorder_at) : null;
    e.tMulai = mulaiLog.has(e.id) ? mulaiLog.get(e.id) : (it ? rwMs(it.dispensing_at) : null);
    e.tSerah = it ? rwMs(it.diserahkan_at) : null;
    e.tTerima = it ? rwMs(it.diterima_at) : null;
    e.tKembali = it ? rwMs(it.dikembalikan_at) : null;
    e.status = e.tTerima ? 'terima' : e.tKembali ? 'kembali' : e.tSerah ? 'diserahkan' : e.tMulai ? 'dispensing' : 'diorder';
  });

  // kelompokkan: tanggal -> pasien
  const hariMap = new Map();
  per.forEach(e => {
    const s = e.s || {}, kp = String(s.no_rm || s.pasien || '-');
    if (!hariMap.has(e.tgl)) hariMap.set(e.tgl, new Map());
    const pm = hariMap.get(e.tgl);
    if (!pm.has(kp)) pm.set(kp, { tgl: e.tgl, pasien: s.pasien || '-', no_rm: s.no_rm || '', ruang: s.ruang || '', list: [] });
    pm.get(kp).list.push(e);
  });
  const hari = Array.from(hariMap.keys()).sort().reverse().map(t => ({
    tanggal: t,
    pasien: Array.from(hariMap.get(t).values()).map(p => {
      const L = p.list;
      p.list.sort((x, y) => (x.tOrder || x.tMulai || 0) - (y.tOrder || y.tMulai || 0));
      p.tOrder = rwMin(L.map(e => e.order && e.order.diorder_at));
      p.tMulai = rwMin(L.map(e => e.tMulai && new Date(e.tMulai)));
      p.tSerah = rwMax(L.map(e => e.tSerah && new Date(e.tSerah)));
      p.tTerima = rwMax(L.map(e => e.tTerima && new Date(e.tTerima)));
      p.nSerah = L.filter(e => e.tSerah).length;
      p.status = L.some(e => e.status === 'kembali') ? 'kembali' : L.every(e => e.status === 'terima') ? 'terima'
        : L.every(e => e.tSerah) ? 'diserahkan' : L.some(e => e.tMulai) ? 'dispensing' : 'diorder';
      return p;
    }).sort((x, y) => String(x.ruang).localeCompare(String(y.ruang), 'id') || String(x.pasien).localeCompare(String(y.pasien), 'id'))
  }));
  RW_VIEW = { hari, ordersGagal: !!od.error };
  rwGambar(body);
}

const RW_LABEL = { diorder: '📨 Diorder', dispensing: '🧪 Didispensing', diserahkan: '📤 Diserahkan', terima: '✓ Diterima', kembali: '↩ Dikembalikan' };
const RW_PILL = { diorder: 'info', dispensing: 'info', diserahkan: 'warn', terima: 'ok', kembali: 'bad' };

function rwHariTersaring() {
  const q = RW_CARI.trim().toLowerCase();
  if (!RW_VIEW) return [];
  return RW_VIEW.hari.map(h => ({
    tanggal: h.tanggal,
    pasien: h.pasien.filter(p => !q || [p.pasien, p.no_rm, p.ruang].concat(p.list.map(e => (e.s || {}).obat)).join(' ').toLowerCase().indexOf(q) >= 0)
  })).filter(h => h.pasien.length);
}

function rwGambar(body) {
  if (!body || !RW_VIEW) return;
  const hari = rwHariTersaring(), E = escapeHtml;
  const nPasien = hari.reduce((n, h) => n + h.pasien.length, 0);
  const nSed = hari.reduce((n, h) => n + h.pasien.reduce((m, p) => m + p.list.length, 0), 0);
  const sel = (dur) => dur ? `<div class="muted" style="font-size:11px;">${E(dur)}</div>` : '';
  const kartuHari = hari.map(h => `
    <div class="card rw-hari">
      <div class="filter-line"><h3 style="margin:0;">${E(stFmtTglPanjang(h.tanggal))}</h3><span class="muted">${h.pasien.length} pasien</span></div>
      <div class="pk-scroll"><table class="data-grid rw-tabel"><thead><tr>
        <th>Pasien</th><th>Sediaan</th><th>Waktu order</th><th>Mulai dispensing</th><th>Serah terima</th><th>Diterima perawat</th><th>Status</th></tr></thead><tbody>
      ${h.pasien.map(p => `
        <tr class="rw-baris" onclick="this.nextElementSibling.classList.toggle('open')" title="Klik untuk rincian per sediaan">
          <td><b>${E(p.pasien)}</b><div class="muted" style="font-size:11px;">RM ${E(p.no_rm || '-')}${p.ruang ? ' · ' + E(p.ruang) : ''}</div></td>
          <td>${p.list.length}</td>
          <td><b>${E(rwJam(p.tOrder, h.tanggal))}</b></td>
          <td><b>${E(rwJam(p.tMulai, h.tanggal))}</b>${sel(rwDur(p.tOrder, p.tMulai) ? 'tunggu ' + rwDur(p.tOrder, p.tMulai) : '')}</td>
          <td><b>${E(rwJam(p.tSerah, h.tanggal))}</b>${p.tSerah && p.nSerah < p.list.length ? `<div class="muted" style="font-size:11px;">${p.nSerah}/${p.list.length} sediaan</div>` : sel(rwDur(p.tMulai, p.tSerah) ? 'proses ' + rwDur(p.tMulai, p.tSerah) : '')}</td>
          <td>${E(rwJam(p.tTerima, h.tanggal))}</td>
          <td><span class="pill ${RW_PILL[p.status]}">${RW_LABEL[p.status]}</span>${p.tOrder && p.tSerah ? `<div class="muted" style="font-size:11px;">total ${E(rwDur(p.tOrder, p.tSerah))}</div>` : ''}</td>
        </tr>
        <tr class="rw-detail"><td colspan="7"><table class="data-grid"><thead><tr><th>Sediaan</th><th>Diorder</th><th>Mulai dispensing</th><th>Diserahkan</th><th>Diterima</th><th>Status</th></tr></thead><tbody>
          ${p.list.map(e => {
            const it = e.item || {};
            const oleh = (v) => v ? `<div class="muted" style="font-size:11px;">${E(v)}</div>` : '';
            return `<tr><td>${(e.s || {}).hari_ke ? `<span class="badge">H-${E(e.s.hari_ke)}</span> ` : ''}<b>${E((e.s || {}).obat || '-')}</b></td>
              <td>${E(rwJam(e.tOrder, h.tanggal))}${oleh(e.order && e.order.diorder_oleh)}</td>
              <td>${E(rwJam(e.tMulai, h.tanggal))}${oleh(it.dispensing_oleh)}</td>
              <td>${E(rwJam(e.tSerah, h.tanggal))}${oleh(it.diserahkan_oleh)}</td>
              <td>${E(rwJam(e.tTerima, h.tanggal))}${oleh(it.diterima_oleh)}${e.tKembali ? `<div class="muted" style="font-size:11px;">kembali ${E(rwJam(e.tKembali, h.tanggal))}${it.alasan_kembali ? ' · ' + E(it.alasan_kembali) : ''}</div>` : ''}</td>
              <td><span class="pill ${RW_PILL[e.status]}">${RW_LABEL[e.status]}</span></td></tr>`;
          }).join('')}
        </tbody></table></td></tr>`).join('')}
      </tbody></table></div>
    </div>`).join('');

  body.innerHTML = `
    <div class="card">
      <div class="filter-line">
        <h2 style="margin:0;">Riwayat serah terima</h2>
        <label class="muted">Dari</label><input type="date" class="st-date" value="${E(RW_DARI)}" onchange="rwGanti(this.value, null)">
        <label class="muted">Sampai</label><input type="date" class="st-date" value="${E(RW_SAMPAI)}" onchange="rwGanti(null, this.value)">
        <button class="btn ghost small" onclick="rwRentang(1)">Hari ini</button>
        <button class="btn ghost small" onclick="rwRentang(7)">7 hari</button>
        <button class="btn ghost small" onclick="rwRentang(30)">30 hari</button>
        <span class="spacer"></span>
        <button class="btn ghost small" onclick="rwMuat()">↻ Muat ulang</button>
        <button class="btn small" onclick="rwCetak()" ${nPasien ? '' : 'disabled'}>🖨️ Cetak / PDF</button>
      </div>
      <div class="filter-line" style="margin-top:10px;">
        <input type="text" id="rwCari" placeholder="Cari nama pasien / No RM / ruang / obat" value="${E(RW_CARI)}" oninput="rwCari(this.value)" style="max-width:360px;">
        <span class="muted">${nPasien} pasien · ${nSed} sediaan</span>
      </div>
      ${RW_VIEW.ordersGagal ? '<div class="msg warn" style="margin-top:10px;">Data order dispensing belum tersedia (jalankan <b>schema_order_dispensing.sql</b>); kolom "Waktu order" kosong.</div>' : ''}
      <p class="hint" style="margin:8px 0 0;">Klik baris pasien untuk melihat waktu dan petugas per sediaan.</p>
    </div>
    ${kartuHari || '<div class="card"><div class="muted" style="padding:14px 4px;">Tidak ada data pada rentang tanggal ini.</div></div>'}`;
}

// Cetak / simpan PDF: jendela baru berisi tabel per tanggal beserta rincian per sediaan
function rwCetak() {
  const hari = rwHariTersaring(), E = escapeHtml;
  if (!hari.length) return;
  const isi = hari.map(h => `<h3>${E(stFmtTglPanjang(h.tanggal))}</h3>
    <table><thead><tr><th>Pasien</th><th>Sediaan</th><th>Waktu order</th><th>Mulai dispensing</th><th>Serah terima</th><th>Diterima</th><th>Status</th></tr></thead><tbody>
    ${h.pasien.map(p => `<tr class="p"><td><b>${E(p.pasien)}</b><br>RM ${E(p.no_rm || '-')}${p.ruang ? ' · ' + E(p.ruang) : ''}</td><td>${p.list.length}</td>
      <td>${E(rwJam(p.tOrder, h.tanggal))}</td><td>${E(rwJam(p.tMulai, h.tanggal))}</td><td>${E(rwJam(p.tSerah, h.tanggal))}</td><td>${E(rwJam(p.tTerima, h.tanggal))}</td><td>${E(RW_LABEL[p.status])}</td></tr>
      ${p.list.map(e => `<tr class="s"><td colspan="2">&nbsp;&nbsp;↳ ${E((e.s || {}).obat || '-')}</td><td>${E(rwJam(e.tOrder, h.tanggal))}</td><td>${E(rwJam(e.tMulai, h.tanggal))}</td><td>${E(rwJam(e.tSerah, h.tanggal))}</td><td>${E(rwJam(e.tTerima, h.tanggal))}</td><td>${E(RW_LABEL[e.status])}</td></tr>`).join('')}`).join('')}
    </tbody></table>`).join('');
  const w = window.open('', '_blank');
  if (!w) { alert('Pop-up diblokir browser. Izinkan pop-up untuk situs ini lalu coba lagi.'); return; }
  w.document.write(`<!DOCTYPE html><html lang="id"><head><meta charset="utf-8"><title>Riwayat Serah Terima ${E(RW_DARI)} s.d. ${E(RW_SAMPAI)}</title>
  <style>@page{size:A4 landscape;margin:8mm} body{font-family:Tahoma,Verdana,Arial,sans-serif;font-size:10pt;color:#000}
  h2{margin:0 0 2px;font-size:13pt} h3{margin:12px 0 4px;font-size:11pt} .sub{margin:0 0 6px;font-size:9pt}
  table{width:100%;border-collapse:collapse;margin-bottom:6px} th,td{border:1px solid #000;padding:2px 5px;font-size:9pt;vertical-align:top} th{background:#eee}
  tr.s td{font-size:8.5pt;color:#222} tr{page-break-inside:avoid} .bar{margin:6px 0} @media print{.bar{display:none}}</style></head><body>
  <div class="bar"><button onclick="window.print()">🖨️ Cetak / Simpan PDF</button></div>
  <h2>Riwayat Serah Terima Sediaan Steril</h2><p class="sub">Periode ${E(stFmtTglPanjang(RW_DARI))} s.d. ${E(stFmtTglPanjang(RW_SAMPAI))} · dicetak ${E(new Date().toLocaleString('id-ID'))}</p>${isi}</body></html>`);
  w.document.close();
}
