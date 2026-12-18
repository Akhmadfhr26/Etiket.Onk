/* ============================================================
   PROTOKOL KEMOTERAPI — js/protokol.js  (modul TAMBAHAN)

   Menambah 4 menu (+1 khusus admin) tanpa mengubah menu/skema/kode lama:
     Protokol Kemoterapi · Jadwal Kemoterapi · Template Regimen · Arsip Protokol · Peran Pengguna
   Peran:  dokter  -> tulis protokol & template, edit/verifikasi dosis
           perawat -> jadwalkan kemo, isi BB / TB / serum kreatinin
           farmasi -> hanya lihat, lalu "Tarik ke Entri Etiket"
           admin   -> semua + atur peran
   Dimuat SETELAH js/app.js. Memakai global dari app.js:
     CACHE, CURRENT_USER, CURRENT_ROUTE, PAGES, navigate, escapeHtml,
     localDateKey, addDaysKey, displayUsername, tambahRegimenItem, ...
   Skema: supabase/schema_protokol.sql (tabel berawalan pk_).
   Titik sentuh ke kode lama hanya 2 pembungkus (showApp & PAGES.entri.render)
   yang memanggil fungsi aslinya lebih dulu.
   ============================================================ */
(function () {
  'use strict';

  const $ = id => document.getElementById(id);
  const esc = s => escapeHtml(s);

  const JENIS = { kemo: 'Kemo', suportif: 'Suportif', premedikasi: 'Premedikasi', postmedikasi: 'Postmedikasi', hidrasi: 'Hidrasi / flush', obat_pulang: 'Obat pulang' };
  const JENIS_ETIKET = { kemo: true, suportif: true, premedikasi: false, postmedikasi: false, hidrasi: false, obat_pulang: false };
  const BASIS = { mg_m2: 'mg/m² (× BSA)', mg_kg: 'mg/kg (× BB)', mg_tetap: 'mg (tetap)', auc: 'AUC (Calvert)', persen_obat: '% dari obat lain' };
  const CARA = ['', 'Bolus', 'Drip', 'Infus'];
  // Urutan tampil & cetak: sebelum terapi -> terapi -> setelah terapi -> obat pulang
  const FASE = [
    { judul: 'Sebelum terapi', sub: 'premedikasi & hidrasi', jenis: ['premedikasi', 'hidrasi'] },
    { judul: 'Terapi', sub: 'obat kemoterapi & suportif (mis. Mesna)', jenis: ['kemo', 'suportif'] },
    { judul: 'Setelah terapi', sub: 'postmedikasi', jenis: ['postmedikasi'] },
    { judul: 'Obat pulang', sub: 'aturan pakai di rumah', jenis: ['obat_pulang'] }
  ];
  const faseIdx = j => { const i = FASE.findIndex(f => f.jenis.indexOf(j) >= 0); return i < 0 ? 1 : i; };
  // Urutan langkah ditentukan posisi baris (bebas per hari); hanya obat pulang selalu di akhir.
  function urutFase(rows) {
    const out = rows.filter(r => r.jenis !== 'obat_pulang').concat(rows.filter(r => r.jenis === 'obat_pulang'));
    selaraskanGabung(out);
    return out;
  }
  // Obat dengan huruf kantong sama (hanya tahap terapi) satu kantong: pelarut, volume, durasi & cara mengikuti obat pertama.
  // Huruf kantong yang hanya dipakai satu obat dibersihkan.
  function selaraskanGabung(rows, biarkanTunggal) {
    const g = {};
    rows.forEach(r => { if (r.gabung && faseIdx(r.jenis) === 1) (g[r.gabung] = g[r.gabung] || []).push(r); else r.gabung = ''; });
    Object.keys(g).forEach(k => {
      const m = g[k];
      if (m.length < 2) { if (!biarkanTunggal) m[0].gabung = ''; return; }
      const h = m[0];
      m.slice(1).forEach(r => { r.hari = h.hari; r.pelarut = h.pelarut; r.volume_ml = h.volume_ml; r.durasi_menit = h.durasi_menit; r.cara = h.cara; });
    });
  }
  // indeks obat pertama (kepala) dalam kantong yang sama; null bila tidak digabung
  function kepalaGabung(rows, i) {
    const r = rows[i]; if (!r || !r.gabung) return null;
    const k = rows.findIndex(x => x.gabung === r.gabung && faseIdx(x.jenis) === 1);
    return k < 0 ? null : k;
  }
  const STATUS_J = {
    terjadwal: ['Terjadwal', 'off'], menunggu_verifikasi: ['Menunggu verifikasi', 'warn'],
    terverifikasi: ['Terverifikasi', 'ok'], selesai: ['Selesai', 'info'], dibatalkan: ['Dibatalkan', 'bad']
  };
  const GFR_MAKS = 125; // batas GFR untuk rumus Calvert (mL/menit)

  const S = {
    peran: 'farmasi', nama: '', userId: null, skemaAda: true,
    ed: { tpl: { rows: [] }, proto: { rows: [] }, jd: { rows: [] } },
    f: { protoQ: '', protoStatus: 'aktif', jdDari: null, jdSampai: null, jdStatus: 'semua', jdQ: '', arDari: null, arSampai: null, arStatus: 'selesai', arQ: '' },
    arRows: [], arSel: new Set(),
    tplList: [], jd: null, pendingEtiket: null, uid: 0
  };
  const bolehDokter = () => S.peran === 'dokter' || S.peran === 'admin';
  const bolehPerawat = () => S.peran === 'perawat' || S.peran === 'dokter' || S.peran === 'admin';

  /* ---------------- tab / langkah formulir ---------------- */
  function tabsHtml(id, list) {
    return '<div class="pk-tabs" data-tabs="' + id + '">' + list.map((t, i) => '<button type="button" class="pk-tab' + (i === 0 ? ' on' : '') + '" data-tab="' + t[0] + '" onclick="PK.tabGo(\'' + id + '\',\'' + t[0] + '\')"><span class="pk-tab-no">' + (i + 1) + '</span>' + t[1] + '</button>').join('') + '</div>';
  }
  const paneAwal = (id, key, pertama) => '<div class="pk-pane' + (pertama ? ' on' : '') + '" data-grp="' + id + '" data-pane="' + key + '">';
  const lanjutHtml = (id, key, label) => '<div class="pk-next"><button type="button" class="btn secondary small" onclick="PK.tabGo(\'' + id + '\',\'' + key + '\')">Lanjut: ' + label + ' ›</button></div>';

  /* ---------------- util angka / tanggal ---------------- */
  const round2 = n => Math.round(n * 100) / 100;
  // "152,5" / "152.5" -> 152.5 ; kosong/tidak valid -> null
  function num(v) {
    if (v == null) return null;
    const s = String(v).trim().replace(/\s/g, '').replace(',', '.');
    if (s === '') return null;
    const n = parseFloat(s);
    return isNaN(n) ? null : n;
  }
  // tampil dengan koma desimal, tanpa pembulatan berarti (maks 2 desimal untuk membuang galat float)
  function fmtNum(n) {
    if (n == null || n === '' || isNaN(n)) return '';
    return Number(n).toLocaleString('id-ID', { maximumFractionDigits: 2, useGrouping: false });
  }
  function pkTgl(key) {
    const p = String(key || '').slice(0, 10).split('-');
    return p.length === 3 ? p[2] + '/' + p[1] + '/' + p[0] : '';
  }
  function fmtDurasi(m) {
    if (m == null || m === '') return '';
    m = Number(m);
    return (m >= 120 && m % 60 === 0) ? (m / 60) + ' jam' : m + ' menit';
  }
  function norm(s) { return String(s || '').toLowerCase().replace(/\s+/g, ' ').trim(); }
  function umurTahun(lahir, pada) {
    if (!lahir) return null;
    const l = new Date(String(lahir).slice(0, 10) + 'T00:00:00');
    const p = pada ? new Date(String(pada).slice(0, 10) + 'T00:00:00') : new Date();
    if (isNaN(l) || isNaN(p)) return null;
    let u = p.getFullYear() - l.getFullYear();
    const m = p.getMonth() - l.getMonth();
    if (m < 0 || (m === 0 && p.getDate() < l.getDate())) u--;
    return u;
  }

  /* ---------------- rumus klinis ---------------- */
  // BSA (m²), 2 desimal. DuBois / Mosteller (sama dengan kartu sitostatika).
  function bsaRumus(bb, tb, metode) {
    if (!(bb > 0) || !(tb > 0)) return null;
    // Default Mosteller: angka pada lembar protokol RS (mis. TB 163, BB 52 -> 1,53) cocok dengan Mosteller.
    const v = metode === 'dubois'
      ? 0.007184 * Math.pow(bb, 0.425) * Math.pow(tb, 0.725)
      : Math.sqrt(tb * bb / 3600);
    return round2(v);
  }
  // o: {bb,tb,kr,metode,lahir,jk,tgl}
  function hitungCtx(o) {
    const bb = num(o.bb), tb = num(o.tb), kr = num(o.kr);
    const metode = o.metode || 'mosteller';
    const bsa = bsaRumus(bb, tb, metode);
    const umur = umurTahun(o.lahir, o.tgl);
    let gfr = null;
    if (bb > 0 && kr > 0 && umur != null && o.jk) {
      gfr = ((140 - umur) * bb) / (72 * kr) * (o.jk === 'P' ? 0.85 : 1); // Cockcroft-Gault
      gfr = Math.max(0, Math.round(gfr * 10) / 10);
    }
    return { bb, tb, kr, bsa, umur, gfr, metode, jk: o.jk || '' };
  }
  function dosisDasar(r, ctx) {
    const n = num(r.nilai);
    if (n == null) return null;
    switch (r.basis) {
      case 'mg_tetap': return round2(n);
      case 'mg_m2': return ctx.bsa ? round2(n * ctx.bsa) : null;
      case 'mg_kg': return ctx.bb ? round2(n * ctx.bb) : null;
      case 'auc': return ctx.gfr != null ? round2(n * (Math.min(ctx.gfr, GFR_MAKS) + 25)) : null; // Calvert
      default: return null;
    }
  }
  // Mengisi dosis_hitung pada semua baris; dosis_final ikut hasil hitung KECUALI baris diedit manual.
  function hitungSemua(rows, ctx) {
    const eff = r => (r.dosis_manual && r.dosis_final != null) ? r.dosis_final : r.dosis_hitung;
    rows.forEach(r => {
      if (r.basis !== 'persen_obat') {
        r.dosis_hitung = dosisDasar(r, ctx);
        if (!r.dosis_manual) r.dosis_final = r.dosis_hitung;
      }
    });
    rows.forEach(r => {
      if (r.basis === 'persen_obat') {
        const ref = rows.find(x => x !== r && x.basis !== 'persen_obat' && norm(x.nama_obat) === norm(r.ref_obat));
        const dasar = ref ? eff(ref) : null, n = num(r.nilai);
        r.dosis_hitung = (dasar == null || n == null) ? null : round2(dasar * n / 100);
        if (!r.dosis_manual) r.dosis_final = r.dosis_hitung;
      }
    });
  }
  function peringatan(rows, ctx) {
    const w = [];
    const pakai = b => rows.some(r => r.basis === b);
    if ((pakai('mg_m2')) && !ctx.bsa) w.push('Isi <b>BB</b> dan <b>TB</b> untuk menghitung dosis per m².');
    if (pakai('mg_kg') && !ctx.bb) w.push('Isi <b>BB</b> untuk menghitung dosis per kg.');
    if (pakai('auc') && ctx.gfr == null) w.push('Dosis <b>AUC (Calvert)</b> membutuhkan serum kreatinin, BB, umur (tanggal lahir), dan jenis kelamin.');
    if (pakai('auc') && ctx.gfr != null && ctx.gfr > GFR_MAKS) w.push('GFR ' + fmtNum(ctx.gfr) + ' mL/menit &gt; ' + GFR_MAKS + ': perhitungan Calvert memakai batas ' + GFR_MAKS + '.');
    rows.forEach(r => {
      if (r.basis === 'persen_obat' && !rows.some(x => x !== r && x.basis !== 'persen_obat' && norm(x.nama_obat) === norm(r.ref_obat)))
        w.push('Baris <b>' + esc(r.nama_obat) + '</b>: obat acuan "' + esc(r.ref_obat || '') + '" tidak ditemukan di protokol ini.');
    });
    if (rows.some(r => r.dosis_manual)) w.push('Ada dosis yang <b>diedit manual</b>; tidak ikut berubah saat BB/TB/kreatinin diubah.');
    return w;
  }

  /* ---------------- tampilan teks ---------------- */
  function rumusTeks(r) {
    const n = fmtNum(num(r.nilai));
    switch (r.basis) {
      case 'mg_m2': return n + ' mg/m²';
      case 'mg_kg': return n + ' mg/kg';
      case 'mg_tetap': return n + ' mg';
      case 'auc': return 'AUC ' + n;
      case 'persen_obat': return n + '% × ' + (r.ref_obat || '?');
      default: return '';
    }
  }
  function caraTeks(r) {
    return [r.cara, fmtDurasi(r.durasi_menit)].filter(Boolean).join(' ');
  }
  function pelarutTeks(r) {
    const a = [r.pelarut, r.volume_ml != null && r.volume_ml !== '' ? fmtNum(r.volume_ml) + ' mL' : ''].filter(Boolean).join(' ');
    const c = caraTeks(r);
    return [a, c].filter(Boolean).join(' · ');
  }
  function pill(statusKey) {
    const s = STATUS_J[statusKey] || [statusKey, 'off'];
    return '<span class="pill ' + s[1] + '">' + esc(s[0]) + '</span>';
  }
  function pesanSkema(err) {
    const m = String((err && err.message) || err || '');
    if (/selesai_at|selesai_nama|arsip/i.test(m) && /does not exist|schema cache|not find|42703|PGRST/i.test(m))
      return '<div class="msg warn">Fitur arsip belum aktif. Jalankan <b>supabase/schema_protokol_arsip.sql</b> di Supabase &gt; SQL Editor, lalu muat ulang halaman.</div>';
    return /does not exist|schema cache|not find|PGRST20|42P01|42883/i.test(m)
      ? '<div class="msg warn">Tabel protokol belum ada. Jalankan <b>supabase/schema_protokol.sql</b> di Supabase &gt; SQL Editor, lalu muat ulang halaman.</div>'
      : '<div class="msg err">Gagal: ' + esc(m) + '</div>';
  }
  function toast(el, tipe, html) { if (el) el.innerHTML = '<div class="msg ' + tipe + '">' + html + '</div>'; }
  function barisDb(r, i) {
    const o = {
      urutan: i + 1, hari: (r.hari || '1').trim() || '1', jenis: r.jenis || 'kemo', nama_obat: (r.nama_obat || '').trim(),
      basis: r.basis || 'mg_m2', nilai: num(r.nilai), ref_obat: r.basis === 'persen_obat' ? ((r.ref_obat || '').trim() || null) : null,
      pelarut: (r.pelarut || '').trim() || null, volume_ml: num(r.volume_ml),
      durasi_menit: num(r.durasi_menit) != null ? Math.round(num(r.durasi_menit)) : null,
      cara: (r.cara || '').trim() || null, ke_etiket: !!r.ke_etiket, catatan: (r.catatan || '').trim() || null
    };
    if (r.gabung) o.gabung = r.gabung;
    return o;
  }
  function barisBaru(p) {
    return Object.assign({ hari: '1', jenis: 'kemo', nama_obat: '', basis: 'mg_m2', nilai: '', ref_obat: '', pelarut: '', volume_ml: '', durasi_menit: '', cara: '', ke_etiket: true, catatan: '', gabung: '', dosis_hitung: null, dosis_final: null, dosis_manual: false }, p || {});
  }
  function dariDb(r) {
    return barisBaru({
      id: r.id, hari: r.hari, jenis: r.jenis, nama_obat: r.nama_obat, basis: r.basis, nilai: r.nilai == null ? '' : String(r.nilai).replace('.', ','),
      ref_obat: r.ref_obat || '', pelarut: r.pelarut || '', volume_ml: r.volume_ml == null ? '' : String(r.volume_ml).replace('.', ','),
      durasi_menit: r.durasi_menit == null ? '' : r.durasi_menit, cara: r.cara || '', ke_etiket: r.ke_etiket, catatan: r.catatan || '', gabung: r.gabung || '',
      dosis_hitung: r.dosis_hitung == null ? null : Number(r.dosis_hitung), dosis_final: r.dosis_final == null ? null : Number(r.dosis_final),
      dosis_manual: !!r.dosis_manual
    });
  }

  /* ---------------- gaya tambahan (disuntik dari JS, style.css tidak diubah) ---------------- */
  function pasangGaya() {
    if ($('pkStyle')) return;
    const st = document.createElement('style');
    st.id = 'pkStyle';
    st.textContent = `
      .pk-scroll{overflow-x:auto;}
      table.pk-edit{border-collapse:collapse;font-size:12.5px;width:100%;}
      table.pk-edit.t-terapi{min-width:1180px;} table.pk-edit.t-simple{min-width:900px;} table.pk-edit.t-pulang{min-width:560px;}
      table.pk-edit th{font-size:11px;text-transform:uppercase;color:var(--muted);text-align:left;padding:6px 4px;background:var(--bg);}
      table.pk-edit td{padding:3px 3px;vertical-align:middle;border-bottom:1px solid var(--border);}
      table.pk-edit input[type=text], table.pk-edit select{padding:5px 6px;font-size:12.5px;width:100%;min-width:0;}
      table.pk-edit .w-s{min-width:56px;} table.pk-edit .w-m{min-width:88px;} table.pk-edit .w-l{min-width:122px;} table.pk-edit .w-xl{min-width:160px;}
      .pk-fase{border:1px solid var(--border);border-radius:14px;padding:10px 12px;margin-bottom:12px;background:#fff;}
      .pk-fase-h{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:8px;}
      .pk-fase-no{display:inline-flex;width:22px;height:22px;border-radius:50%;background:var(--accent,#10b981);color:#fff;font-size:12px;font-weight:700;align-items:center;justify-content:center;margin-right:8px;}
      tr.pk-fase-row td{background:var(--bg);font-weight:700;font-size:12px;text-transform:uppercase;padding:6px 10px;color:var(--muted);}
      tr.pk-fase-row td span{font-weight:500;text-transform:none;margin-left:8px;}
      details.pk-det > summary{cursor:pointer;font-weight:700;font-size:15px;}
      input.pk-dosis{width:120px;display:inline-block;text-align:right;font-weight:700;padding:5px 7px;}
      .pk-dosis.manual{background:#fff7e6;border-color:#f5d9a6;}
      .pk-info{display:flex;flex-wrap:wrap;gap:10px;margin:10px 0;}
      .pk-info .kv{background:var(--bg);border:1px solid var(--border);border-radius:12px;padding:8px 14px;min-width:120px;}
      .pk-info .kv small{display:block;color:var(--muted);font-size:11px;text-transform:uppercase;font-weight:700;}
      .pk-info .kv b{font-size:17px;font-family:var(--font-display);}
      .pk-warn{margin:8px 0 0;padding-left:18px;font-size:12.5px;color:#92400e;}
      .pk-notes{white-space:pre-line;font-size:12.5px;background:var(--bg);border:1px solid var(--border);border-radius:12px;padding:10px 14px;color:var(--text);}
      .pk-actions{display:flex;flex-wrap:wrap;gap:8px;align-items:center;}
      .pk-mono{font-variant-numeric:tabular-nums;}
      h3.pk-bagian{margin:18px 0 4px;font-size:15px;}
      .pk-g4{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin-bottom:10px;}
      @media (max-width:900px){.pk-g4{grid-template-columns:1fr 1fr;}}
      @media (max-width:560px){.pk-g4{grid-template-columns:1fr;}}
      input[readonly]{background:var(--bg);}
      iframe.pk-prev{width:100%;height:640px;border:1px solid var(--border);border-radius:12px;background:#f6f7f9;}
    `;
    document.head.appendChild(st);
  }

  /* ============================================================
     PERAN, MENU, BOOT
     ============================================================ */
  async function muatPeran() {
    S.peran = 'farmasi'; S.nama = ''; S.skemaAda = true;
    S.userId = (typeof CURRENT_USER !== 'undefined' && CURRENT_USER) ? CURRENT_USER.id : null;
    if (!S.userId) return;
    const { data, error } = await supabase.from('pk_profil').select('*').eq('user_id', S.userId).maybeSingle();
    if (error) { S.skemaAda = false; }
    else if (data) { S.peran = data.peran; S.nama = data.nama_tampil || ''; }
    if (!S.nama) S.nama = displayUsername(CURRENT_USER.email);
  }

  // Menu sidebar kini diatur js/navigasi.js (per peran, dikelompokkan, dengan badge).
  function pasangMenu() { /* dipindah ke navigasi.js */ }

  let sedangMulai = false;
  async function mulai() {
    if (sedangMulai) return;
    sedangMulai = true;
    try {
      pasangGaya();
      await muatPeran();
      pasangMenu();
    } finally { sedangMulai = false; }
    document.dispatchEvent(new Event('pk:siap')); // navigasi.js membangun menu & halaman awal sesuai peran
  }

  /* ============================================================
     PENYUNTING BARIS OBAT (dipakai Template & Protokol) — ns: 'tpl' | 'proto'
     ============================================================ */
  function editorHtml(ns) {
    const rows = S.ed[ns].rows;
    const rs = (i, f, tail) => "PK.rowSet('" + ns + "'," + i + ",'" + f + "'," + tail + ")";
    const cb = (fn, i, d) => "PK." + fn + "('" + ns + "'," + i + (d === undefined ? '' : ',' + d) + ")";
    const optJ = (cur, list) => list.map(k => '<option value="' + k + '"' + (k === cur ? ' selected' : '') + '>' + esc(JENIS[k]) + '</option>').join('');
    const optB = cur => Object.keys(BASIS).map(k => '<option value="' + k + '"' + (k === cur ? ' selected' : '') + '>' + esc(BASIS[k]) + '</option>').join('');
    const caraOpt = cur => (CARA.indexOf(cur || '') < 0 ? CARA.concat([cur]) : CARA).map(c => '<option value="' + esc(c) + '"' + (c === (cur || '') ? ' selected' : '') + '>' + (c || '—') + '</option>').join('');
    const inp = (i, f, v, cls, ph, list) => '<input type="text"' + (list ? ' list="' + list + '"' : '') + ' class="' + (cls || '') + '" value="' + esc(v) + '" placeholder="' + esc(ph || '') + '" oninput="' + rs(i, f, 'this.value') + '">';
    const aksi = i => '<td style="white-space:nowrap"><button type="button" class="btn ghost small" title="Naik" onclick="' + cb('rowMove', i, -1) + '">↑</button>' +
      '<button type="button" class="btn ghost small" title="Turun" onclick="' + cb('rowMove', i, 1) + '">↓</button>' +
      '<button type="button" class="btn ghost small" title="Hapus" onclick="' + cb('rowDel', i) + '">🗑</button></td>';
    const tdCara = (i, r) => '<td><select class="w-m" onchange="' + rs(i, 'cara', 'this.value') + '">' + caraOpt(r.cara) + '</select></td>';
    // dosis tetap (mg); bila baris lama memakai dasar lain, tetap tampil pilihan dasarnya
    const dosisMg = (i, r) => (!r.basis || r.basis === 'mg_tetap')
      ? inp(i, 'nilai', r.nilai, 'w-s', 'mg') + ' <span class="muted">mg</span>'
      : '<select class="w-m" onchange="' + rs(i, 'basis', 'this.value,true') + '">' + optB(r.basis) + '</select> ' + inp(i, 'nilai', r.nilai, 'w-s', '') +
        (r.basis === 'persen_obat' ? ' ' + inp(i, 'ref_obat', r.ref_obat, 'w-m', 'obat acuan', 'pkObatList') : '');
    const th = a => a.map(t => '<th>' + t + '</th>').join('');
    const idx = f => rows.map((r, i) => ({ r, i })).filter(x => f(x.r));
    const regimenRows = idx(r => faseIdx(r.jenis) === 1), langkahRows = idx(r => r.jenis !== 'obat_pulang'), pulangRows = idx(r => r.jenis === 'obat_pulang');
    const aksiA = i => '<td style="white-space:nowrap"><button type="button" class="btn ghost small" title="Naik" onclick="PK.rowMove(\'' + ns + '\',' + i + ',-1,\'terapi\')">↑</button>' +
      '<button type="button" class="btn ghost small" title="Turun" onclick="PK.rowMove(\'' + ns + '\',' + i + ',1,\'terapi\')">↓</button>' +
      '<button type="button" class="btn ghost small" title="Hapus" onclick="' + cb('rowDel', i) + '">🗑</button></td>';
    const aksiB = (i, hapus) => '<td style="white-space:nowrap"><button type="button" class="btn ghost small" title="Naik" onclick="' + cb('rowMove', i, -1) + '">↑</button>' +
      '<button type="button" class="btn ghost small" title="Turun" onclick="' + cb('rowMove', i, 1) + '">↓</button>' +
      (hapus ? '<button type="button" class="btn ghost small" title="Hapus" onclick="' + cb('rowDel', i) + '">🗑</button>' : '') +
      '<select class="w-m" title="Sisipkan langkah tepat di bawah baris ini" onchange="PK.rowSisip(\'' + ns + '\',' + i + ',this.value)"><option value="">➕ Sisipkan…</option><option value="premedikasi">Premedikasi</option><option value="hidrasi">Hidrasi / flush</option><option value="postmedikasi">Postmedikasi</option></select></td>';
    const optJL = cur => ['premedikasi', 'hidrasi', 'postmedikasi'].map(k => '<option value="' + k + '"' + (k === cur ? ' selected' : '') + '>' + esc(JENIS[k]) + '</option>').join('');

    // A. Regimen: hanya nama obat, hari, dan dasar dosis
    const rowRegimen = x => { const r = x.r, i = x.i;
      return '<tr><td>' + inp(i, 'hari', r.hari, 'w-s', '1-3') + '</td>' +
        '<td><select onchange="' + rs(i, 'jenis', 'this.value,true') + '">' + optJ(r.jenis, FASE[1].jenis) + '</select></td>' +
        '<td>' + inp(i, 'nama_obat', r.nama_obat, 'w-xl', 'Nama obat', 'pkObatList') + '</td>' +
        '<td><select class="w-l" onchange="' + rs(i, 'basis', 'this.value,true') + '">' + optB(r.basis) + '</select></td>' +
        '<td>' + inp(i, 'nilai', r.nilai, 'w-s', '100') + '</td>' +
        '<td>' + (r.basis === 'persen_obat' ? inp(i, 'ref_obat', r.ref_obat, 'w-m', 'obat acuan', 'pkObatList') : '<span class="muted">—</span>') + '</td>' +
        '<td style="text-align:center"><input type="checkbox" ' + (r.ke_etiket ? 'checked' : '') + ' onchange="' + rs(i, 'ke_etiket', 'this.checked') + '"></td>' + aksiA(i) + '</tr>'; };

    // B. Urutan tata cara pemberian: satu daftar berurutan (premedikasi, obat terapi, hidrasi/flush, postmedikasi dapat bercampur)
    const rowLangkah = (x, no) => { const r = x.r, i = x.i, terapi = faseIdx(r.jenis) === 1;
      if (terapi) {
        const kp = kepalaGabung(rows, i), anggota = kp != null && kp !== i;
        const opt = ['', 'A', 'B', 'C', 'D'].map(k => '<option value="' + k + '"' + (k === (r.gabung || '') ? ' selected' : '') + '>' + (k ? 'Kantong ' + k : 'Sendiri') + '</option>').join('');
        const tdPel = anggota
          ? '<td colspan="4" class="muted">Satu kantong dengan <b>' + esc(rows[kp].nama_obat || '?') + '</b> (pelarut, volume, durasi &amp; cara mengikuti obat tersebut)</td>'
          : '<td>' + inp(i, 'pelarut', r.pelarut, 'w-l', 'NaCl 0,9%', 'pkPelarutList') + '</td>' +
            '<td>' + inp(i, 'volume_ml', r.volume_ml, 'w-s', 'mL') + '</td>' +
            '<td>' + inp(i, 'durasi_menit', r.durasi_menit, 'w-s', 'menit') + '</td>' + tdCara(i, r);
        return '<tr class="pk-terapi"><td><b>' + no + '</b></td><td>' + esc(r.hari) + '</td><td><span class="pill info">' + esc(JENIS[r.jenis]) + '</span></td>' +
          '<td><b>' + esc(r.nama_obat || '—') + '</b></td><td class="muted" style="white-space:nowrap">' + esc(rumusTeks(r)) + '</td>' +
          '<td><select class="w-m" onchange="' + rs(i, 'gabung', 'this.value,true') + '">' + opt + '</select></td>' + tdPel +
          '<td>' + inp(i, 'catatan', r.catatan, 'w-xl', 'mis. 60 tpm') + '</td>' + aksiB(i, false) + '</tr>';
      }
      return '<tr><td><b>' + no + '</b></td><td>' + inp(i, 'hari', r.hari, 'w-s', '1-3') + '</td>' +
        '<td><select onchange="' + rs(i, 'jenis', 'this.value,true') + '">' + optJL(r.jenis) + '</select></td>' +
        '<td>' + inp(i, 'nama_obat', r.nama_obat, 'w-xl', 'Nama obat / cairan', 'pkObatList') + '</td>' +
        '<td style="white-space:nowrap">' + dosisMg(i, r) + '</td><td class="muted">—</td>' +
        '<td>' + inp(i, 'pelarut', r.pelarut, 'w-l', 'NaCl 0,9%', 'pkPelarutList') + '</td>' +
        '<td>' + inp(i, 'volume_ml', r.volume_ml, 'w-s', 'mL') + '</td>' +
        '<td>' + inp(i, 'durasi_menit', r.durasi_menit, 'w-s', 'menit') + '</td>' + tdCara(i, r) +
        '<td>' + inp(i, 'catatan', r.catatan, 'w-xl', 'mis. /8 jam, 60 tpm') + '</td>' + aksiB(i, true) + '</tr>'; };

    const rowPulang = x => { const r = x.r, i = x.i;
      return '<tr><td>' + inp(i, 'nama_obat', r.nama_obat, 'w-xl', 'Nama obat', 'pkObatList') + '</td>' +
        '<td style="white-space:nowrap">' + dosisMg(i, r) + '</td>' +
        '<td>' + inp(i, 'catatan', r.catatan, 'w-xl', 'mis. 8 mg/8 jam p.o 5 hari') + '</td>' + aksi(i) + '</tr>'; };

    const sect = (fi, kls, heads, bodyRows, tombol, ov) => {
      const n = heads.length, no = ov && ov.no != null ? ov.no : fi + 1, jd = ov && ov.judul || FASE[fi].judul, sb = ov && ov.sub != null ? ov.sub : FASE[fi].sub;
      return '<div class="pk-fase"><div class="pk-fase-h"><div><span class="pk-fase-no">' + no + '</span><b>' + esc(jd) + '</b> <span class="muted">' + esc(sb) + '</span></div>' +
        '<div class="pk-actions">' + tombol.map(t => '<button type="button" class="btn secondary small" onclick="PK.rowAdd(\'' + ns + '\',\'' + t[0] + '\')">➕ ' + t[1] + '</button>').join('') + '</div></div>' +
        '<div class="pk-scroll"><table class="pk-edit ' + kls + '"><thead><tr>' + th(heads) + '</tr></thead><tbody>' +
        (bodyRows || '<tr><td colspan="' + n + '" class="muted" style="padding:10px">Belum ada.</td></tr>') + '</tbody></table></div></div>';
    };
    return '<h3 class="pk-bagian">Regimen obat kemoterapi</h3><p class="hint" style="margin:0 0 8px">Nama obat, hari, dan dasar dosis (mg/m², mg/kg, AUC, mg tetap, atau % obat lain). Dosis pasien dihitung otomatis dari sini.</p>' +
      sect(1, 't-regimen', ['Hari', 'Jenis', 'Obat', 'Dasar dosis', 'Nilai', 'Acuan', '<span title="Ikut ditarik ke Entri Etiket">Etiket</span>', ''],
        regimenRows.map(rowRegimen).join(''), [['kemo', 'Obat kemo'], ['suportif', 'Suportif (Mesna dll)']], { no: 'A', judul: 'Regimen', sub: 'obat kemoterapi & suportif' }) +
      '<h3 class="pk-bagian">Detail tata cara pemberian</h3><p class="hint" style="margin:0 0 8px">Satu daftar berurutan sesuai urutan pemberian (nomor langkah berlanjut di cetakan). Premedikasi, hidrasi/flush, dan postmedikasi boleh muncul di mana saja, berkali-kali, di antara obat terapi: tambahkan/sisipkan lalu atur dengan ↑ ↓. Pelarut dan volume berupa angka nominal saja. Obat terapi yang dicampur dalam satu kantong: pilih huruf kantong yang sama pada kolom <b>Gabung</b>.</p>' +
      sect(1, 't-langkah', ['No', 'Hari', 'Jenis', 'Obat', 'Dosis', 'Gabung', 'Pelarut', 'Vol (mL)', 'Durasi (mnt)', 'Cara', 'Catatan', ''],
        langkahRows.map((x, k) => rowLangkah(x, k + 1)).join(''), [['premedikasi', 'Premedikasi'], ['hidrasi', 'Hidrasi / flush'], ['postmedikasi', 'Postmedikasi']], { no: 'B', judul: 'Urutan pemberian', sub: 'dari langkah pertama sampai terakhir' }) +
      sect(3, 't-pulang', ['Obat', 'Dosis', 'Aturan pakai / catatan', ''], pulangRows.map(rowPulang).join(''), [['obat_pulang', 'Obat pulang']], { no: 'C' }) +
      '<datalist id="pkObatList">' + ((CACHE.obat || []).map(o => '<option value="' + esc(o.nama_obat) + '">').join('')) + '</datalist>' +
      '<datalist id="pkPelarutList">' + ((CACHE.pelarut || []).map(p => '<option value="' + esc(p.nama_pelarut) + '">').join('')) + '</datalist>';
  }
  function gambarEditor(ns) {
    const el = $(ns === 'tpl' ? 'tplEditorBox' : 'pfEditorBox');
    if (el) el.innerHTML = editorHtml(ns);
    if (ns === 'proto') protoHitung();
  }

  /* ============================================================
     TABEL DOSIS (dipakai form protokol 'proto' & halaman jadwal 'jd')
     ============================================================ */
  // Tabel dosis dikelompokkan per tahap. mode: 'edit' (dosis bisa dikoreksi) | 'lihat' | 'rumus' (rumus protokol saja)
  function grupHtml(rows, mode) {
    if (!rows.length) return '<p class="muted">Belum ada obat. Pilih regimen terlebih dahulu.</p>';
    const urut = rows.map((r, i) => ({ r, i })).sort((a, b) => (a.r.jenis === 'obat_pulang') - (b.r.jenis === 'obat_pulang') || a.i - b.i);
    const adaRumus = mode !== 'rumus', kol = adaRumus ? 7 : 6;
    let pulangTampil = false, out = '';
    urut.forEach(x => {
      const r = x.r, i = x.i;
      if (r.jenis === 'obat_pulang' && !pulangTampil) { pulangTampil = true; out += '<tr class="pk-fase-row"><td colspan="' + kol + '">Obat pulang<span>aturan pakai di rumah</span></td></tr>'; }
      const val = r.dosis_final == null ? '' : fmtNum(r.dosis_final);
      let dosis;
      if (mode === 'rumus') dosis = '<b class="pk-mono">' + esc(rumusTeks(r) || '—') + '</b>';
      else if (mode === 'edit' && (num(r.nilai) != null || r.dosis_final != null))
        dosis = '<input type="text" inputmode="decimal" class="pk-dosis ' + (r.dosis_manual ? 'manual' : '') + '" value="' + esc(val) + '" placeholder="—" onchange="PK.doseSet(\'' + 'ED' + '\',' + i + ',this.value)"> mg' +
          (r.dosis_manual ? ' <button type="button" class="btn ghost small" title="Kembalikan ke hasil hitung (' + esc(fmtNum(r.dosis_hitung)) + ')" onclick="PK.doseReset(\'' + 'ED' + '\',' + i + ')">↺</button> <span class="pill warn">diedit</span>' : '');
      else dosis = '<b class="pk-mono">' + (val ? esc(val) + ' mg' : '—') + '</b>' + (r.dosis_manual ? ' <span class="pill warn">diedit</span>' : '');
      const tag = r.jenis !== 'kemo' ? ' <span class="pill off">' + esc(JENIS[r.jenis] || r.jenis) + '</span>' : '';
      out += '<tr><td>' + esc(r.hari) + '</td><td><b>' + esc(r.nama_obat) + '</b>' + tag + '</td>' + (adaRumus ? '<td>' + esc(rumusTeks(r)) + '</td>' : '') +
        '<td style="white-space:nowrap">' + dosis + '</td><td>' + esc(pelarutTeks(r)) + '</td><td>' + (r.ke_etiket ? '✔' : '') + '</td><td>' + esc(r.catatan || '') + '</td></tr>';
    });
    return '<div class="pk-scroll"><table class="data-grid"><thead><tr><th>Hari</th><th>Obat</th>' + (adaRumus ? '<th>Rumus</th>' : '') + '<th>Dosis</th><th>Pelarut &amp; cara</th><th>Etiket</th><th>Catatan</th></tr></thead><tbody>' + out + '</tbody></table></div>';
  }
  function doseHtml(ns, editable) { return grupHtml(S.ed[ns].rows, editable ? 'edit' : 'lihat').split("'ED'").join("'" + ns + "'"); }
  function doseHtmlProtokol(rows) { return grupHtml(rows, 'rumus'); }
  function ctxInfoHtml(ctx) {
    const kv = (k, v) => '<div class="kv"><small>' + k + '</small><b>' + (v == null || v === '' ? '—' : v) + '</b></div>';
    return '<div class="pk-info">' + kv('BSA (m²)', ctx.bsa == null ? null : fmtNum(ctx.bsa)) + kv('GFR (mL/mnt)', ctx.gfr == null ? null : fmtNum(ctx.gfr)) +
      kv('Umur', ctx.umur == null ? null : ctx.umur + ' th') + '</div>';
  }
  function peringatanHtml(rows, ctx) {
    const w = peringatan(rows, ctx);
    return w.length ? '<ul class="pk-warn">' + w.map(x => '<li>' + x + '</li>').join('') + '</ul>' : '';
  }

  /* ============================================================
     1) TEMPLATE REGIMEN
     ============================================================ */
  async function muatTemplate() {
    const [t, o] = await Promise.all([
      supabase.from('pk_template').select('*').order('nama', { ascending: true }),
      supabase.from('pk_template_obat').select('*').order('urutan', { ascending: true })
    ]);
    if (t.error) throw t.error;
    if (o.error) throw o.error;
    S.tplList = (t.data || []).map(x => Object.assign({}, x, { obat: (o.data || []).filter(r => r.template_id === x.id) }));
    return S.tplList;
  }

  async function renderTemplateList(content) {
    let list;
    try { list = await muatTemplate(); } catch (e) { content.innerHTML = pesanSkema(e); return; }
    const w = bolehDokter();
    content.innerHTML =
      '<div id="tplMsg"></div>' +
      '<div class="toolbar">' + (w ? '<button class="btn" onclick="PK.tplBaru()">➕ Template baru</button>' : '<span class="muted">Hanya dokter/admin yang dapat mengubah template.</span>') + '</div>' +
      '<div class="card"><div class="pk-scroll"><table class="data-grid"><thead><tr><th>Regimen</th><th>Diagnosa umum</th><th>Obat</th><th>Siklus</th><th>Status</th><th></th></tr></thead><tbody>' +
      (list.map(t => '<tr><td><b>' + esc(t.nama) + '</b></td><td>' + esc(t.diagnosa_umum || '') + '</td>' +
        '<td>' + t.obat.length + ' baris: ' + esc(Array.from(new Set(t.obat.filter(o => o.jenis === 'kemo').map(o => o.nama_obat))).join(', ')) + '</td>' +
        '<td>' + (t.siklus_default ? t.siklus_default + '×' : '') + (t.interval_hari ? ' / ' + t.interval_hari + ' hari' : '') + '</td>' +
        '<td>' + (t.aktif ? '<span class="pill ok">Aktif</span>' : '<span class="pill off">Nonaktif</span>') + '</td>' +
        '<td style="white-space:nowrap"><button class="btn secondary small" title="Tampilan cetak PDF dengan dosis dikosongkan" onclick="PK.previewTemplate(\'' + t.id + '\')">📄 Preview</button> <button class="btn secondary small" onclick="PK.tplBuka(\'' + t.id + '\')">' + (w ? '✏️ Buka' : '👁 Lihat') + '</button>' +
        (w ? ' <button class="btn ghost small" onclick="PK.tplSalin(\'' + t.id + '\')">⧉ Salin</button> <button class="btn ghost small" onclick="PK.tplAktif(\'' + t.id + '\',' + (!t.aktif) + ')">' + (t.aktif ? 'Nonaktifkan' : 'Aktifkan') + '</button>' : '') + '</td></tr>').join('') ||
        '<tr><td colspan="6" class="muted">Belum ada template.</td></tr>') +
      '</tbody></table></div></div>';
  }

  function renderTemplateForm(content, tpl) {
    const w = bolehDokter();
    S.ed.tpl.rows = urutFase((tpl && tpl.obat ? tpl.obat : []).map(dariDb));
    S.ed.tpl.id = tpl ? tpl.id : null;
    const dis = w ? '' : ' disabled';
    content.innerHTML =
      '<div id="tplMsg"></div>' +
      '<div class="card"><h2>' + (tpl ? 'Template: ' + esc(tpl.nama) : 'Template regimen baru') + '</h2>' +
      '<div class="row3"><div><label>Nama regimen *</label><input type="text" id="tp_nama" value="' + esc(tpl ? tpl.nama : '') + '"' + dis + ' placeholder="mis. FOLFOX-4"></div>' +
      '<div><label>Diagnosa umum</label><input type="text" id="tp_dx" value="' + esc(tpl && tpl.diagnosa_umum || '') + '"' + dis + '></div>' +
      '<div class="row2"><div><label>Jumlah siklus</label><input type="text" inputmode="numeric" id="tp_siklus" value="' + esc(tpl && tpl.siklus_default || '') + '"' + dis + '></div>' +
      '<div><label>Interval (hari)</label><input type="text" inputmode="numeric" id="tp_interval" value="' + esc(tpl && tpl.interval_hari || '') + '"' + dis + '></div></div></div>' +
      '<label>Catatan / referensi (opsional)</label><textarea id="tp_catatan" rows="3"' + dis + '>' + esc(tpl && tpl.catatan || '') + '</textarea></div>' +
      '<div class="card"><h2>Regimen &amp; tata cara pemberian</h2>' +
      '<p class="hint" style="margin:0 0 10px">Hari: <b>1</b>, <b>1-3</b>, atau <b>1,2</b>. "Etiket" = baris ikut ditarik ke Entri Etiket. Obat basis "% dari obat lain" menghitung dari dosis obat acuan (mis. Mesna 25% dari Ifosfamid). Bagian <b>Detail tata cara pemberian</b> tampil terkunci di bawah protokol pasien dan pada cetak PDF.</p>' +
      '<div id="tplEditorBox">' + editorHtml('tpl') + '</div></div>' +
      '<div class="card pk-actions">' + (w ? '<button class="btn" onclick="PK.tplSimpan()">💾 Simpan template</button>' : '') +
      '<button class="btn secondary" title="Tampilan cetak PDF dengan dosis dikosongkan; belum perlu disimpan" onclick="PK.previewTemplate()">📄 Preview hasil cetak</button>' +
      '<button class="btn ghost" onclick="navigate(\'pk_template\')">' + (w ? 'Batal' : 'Kembali') + '</button></div>';
    if (!w) content.querySelectorAll('#tplEditorBox input, #tplEditorBox select, #tplEditorBox button').forEach(e => e.disabled = true);
  }

  /* ============================================================
     2) PROTOKOL PASIEN
     ============================================================ */
  async function renderProtokolList(content) {
    const [p, j] = await Promise.all([
      supabase.from('pk_protokol').select('*').order('created_at', { ascending: false }).limit(500),
      supabase.from('pk_jadwal').select('protokol_id,siklus_ke,tanggal_rencana,status')
    ]);
    if (p.error) { content.innerHTML = pesanSkema(p.error); return; }
    S.protoRows = p.data || [];
    S.protoJadwal = j.data || [];
    const q = S.f.protoQ;
    content.innerHTML =
      '<div id="pkMsg"></div>' +
      '<div class="toolbar">' + (bolehDokter() ? '<button class="btn" onclick="PK.protoBaru()">➕ Pasien kemo baru</button>' : '') +
      '<input type="text" class="search-box" id="pq" placeholder="Cari nama / No RM / regimen" value="' + esc(q) + '" oninput="PK.protoCari(this.value)">' +
      '<select id="pstat" onchange="PK.protoStatus(this.value)"><option value="">Semua status</option>' +
      ['aktif', 'selesai', 'dibatalkan'].map(s => '<option value="' + s + '"' + (S.f.protoStatus === s ? ' selected' : '') + '>' + s + '</option>').join('') + '</select></div>' +
      '<div class="card"><div class="pk-scroll"><table class="data-grid"><thead><tr><th>Pasien</th><th>No RM</th><th>Regimen</th><th>Dokter</th><th>Siklus</th><th>Status</th><th></th></tr></thead><tbody id="protoBody"></tbody></table></div></div>';
    protoIsiTabel();
  }
  function protoIsiTabel() {
    const q = norm(S.f.protoQ), st = S.f.protoStatus;
    const rows = (S.protoRows || []).filter(r => (!st || r.status === st) && (!q || norm(r.nama_pasien + ' ' + r.no_rm + ' ' + r.nama_regimen).includes(q)));
    const jml = id => (S.protoJadwal || []).filter(x => x.protokol_id === id && x.status !== 'dibatalkan').length;
    const el = $('protoBody');
    if (!el) return;
    el.innerHTML = rows.map(r => '<tr><td><b>' + esc(r.nama_pasien) + '</b></td><td>' + esc(r.no_rm) + '</td><td>' + esc(r.nama_regimen) + '</td>' +
      '<td>' + esc(r.dokter_nama || '') + '</td><td>' + jml(r.id) + (r.siklus_total ? ' / ' + r.siklus_total : '') + '</td>' +
      '<td><span class="pill ' + (r.status === 'aktif' ? 'ok' : r.status === 'selesai' ? 'info' : 'bad') + '">' + esc(r.status) + '</span></td>' +
      '<td><button class="btn secondary small" onclick="PK.protoBuka(\'' + r.id + '\')">Buka</button></td></tr>').join('') ||
      '<tr><td colspan="7" class="muted">Tidak ada protokol.</td></tr>';
  }

  async function renderProtokolDetail(content, id) {
    const [p, o, j] = await Promise.all([
      supabase.from('pk_protokol').select('*').eq('id', id).single(),
      supabase.from('pk_protokol_obat').select('*').eq('protokol_id', id).order('urutan', { ascending: true }),
      supabase.from('pk_jadwal').select('*').eq('protokol_id', id).order('siklus_ke', { ascending: true })
    ]);
    if (p.error) { content.innerHTML = pesanSkema(p.error); return; }
    const pr = p.data, rows = urutFase((o.data || []).map(dariDb)), jd = j.data || [];
    S.ed.proto.rows = rows; S.protoDetail = pr;
    content.innerHTML =
      '<div id="pkMsg"></div>' +
      '<div class="card"><div class="pk-actions" style="justify-content:space-between"><h2 style="margin:0">' + esc(pr.nama_pasien) + ' <span class="muted" style="font-weight:500">· ' + esc(pr.no_rm) + '</span></h2>' +
      '<div class="pk-actions">' + (bolehPerawat() && pr.status === 'aktif' ? '<button class="btn" onclick="PK.jadwalBaru(\'' + pr.id + '\')">🗓️ Jadwalkan siklus</button>' : '') +
      (jd.some(x => x.status !== 'dibatalkan') ? '<button class="btn secondary" title="PDF semua siklus pasien ini" onclick="PK.pdfProtokol(\'' + pr.id + '\')">📄 PDF semua siklus</button>' : '<button class="btn secondary" title="Tampilan cetak protokol (belum ada data siklus)" onclick="PK.reviewProtoDetail()">👁 Review protokol</button>') +
      (bolehDokter() ? '<button class="btn secondary" onclick="PK.protoEdit(\'' + pr.id + '\')">✏️ Edit protokol</button>' : '') +
      '<button class="btn ghost" onclick="navigate(\'pk_protokol\')">Kembali</button></div></div>' +
      '<div class="row3" style="margin-top:12px"><div><label>Regimen</label><b>' + esc(pr.nama_regimen) + '</b></div><div><label>Diagnosa</label>' + esc(pr.diagnosa || '—') + '</div>' +
      '<div><label>DPJP</label>' + esc(pr.dokter_nama || '—') + '</div></div>' +
      '<div class="row3" style="margin-top:8px"><div><label>Tgl lahir / JK</label>' + esc(pkTgl(pr.tanggal_lahir) || '—') + ' / ' + esc(pr.jenis_kelamin || '—') + '</div>' +
      '<div><label>Siklus</label>' + (pr.siklus_total ? pr.siklus_total + '×' : '—') + (pr.interval_hari ? ' tiap ' + pr.interval_hari + ' hari' : '') + '</div>' +
      '<div><label>Status</label>' + (bolehDokter()
        ? '<select onchange="PK.protoUbahStatus(\'' + pr.id + '\',this.value)">' + ['aktif', 'selesai', 'dibatalkan'].map(s => '<option' + (s === pr.status ? ' selected' : '') + '>' + s + '</option>').join('') + '</select>'
        : esc(pr.status)) + '</div></div></div>' +
      '<div class="card"><h2>Obat &amp; dosis standar</h2>' + doseHtmlProtokol(rows) +
      (pr.catatan ? '<div class="pk-notes" style="margin-top:12px">' + esc(pr.catatan) + '</div>' : '') + '</div>' +
      '<div class="card"><h2>Jadwal siklus</h2><div class="pk-scroll"><table class="data-grid"><thead><tr><th>Siklus</th><th>Tanggal</th><th>BB / TB</th><th>BSA</th><th>Kreatinin</th><th>Status</th><th></th></tr></thead><tbody>' +
      (jd.map(x => '<tr><td>' + x.siklus_ke + '</td><td>' + pkTgl(x.tanggal_rencana) + '</td><td>' + esc(fmtNum(x.bb) || '—') + ' / ' + esc(fmtNum(x.tb) || '—') + '</td><td>' + esc(fmtNum(x.bsa) || '—') + '</td><td>' + esc(fmtNum(x.kreatinin) || '—') + '</td><td>' + pill(x.status) + '</td>' +
        '<td style="white-space:nowrap"><button class="btn secondary small" onclick="PK.jadwalBuka(\'' + x.id + '\')">Buka</button> <button class="btn ghost small" title="PDF siklus ini" onclick="PK.pdfJadwal(\'' + x.id + '\')">📄 PDF</button></td></tr>').join('') || '<tr><td colspan="7" class="muted">Belum ada jadwal.</td></tr>') +
      '</tbody></table></div></div>';
  }
  /* ---------- form protokol (baru / edit) ----------
     Hanya bagian atas lembar protokol yang diisi dokter (identitas, kode protokol, TB/BB/BSA, obat & dosis,
     catatan khusus siklus). Detail pemberian terkunci di Template Regimen dan tampil sebagai pratinjau
     di bawahnya (print/protokol.html?embed=1): kosong dulu, lalu terisi dosis otomatis. */
  async function renderProtokolForm(content, editId) {
    let pr = null, rows = [];
    try { await muatTemplate(); } catch (e) { content.innerHTML = pesanSkema(e); return; }
    if (editId) {
      const [p, o] = await Promise.all([
        supabase.from('pk_protokol').select('*').eq('id', editId).single(),
        supabase.from('pk_protokol_obat').select('*').eq('protokol_id', editId).order('urutan', { ascending: true })
      ]);
      if (p.error) { content.innerHTML = pesanSkema(p.error); return; }
      pr = p.data; rows = urutFase((o.data || []).map(dariDb));
    }
    S.ed.proto.rows = rows; S.ed.proto.editId = editId || null; S.ed.proto.tplId = pr ? pr.template_id : null; S.ed.proto.diubah = false;
    S.pvSiap = false; S.pvData = null;
    const tplSel = pr ? S.tplList.find(t => t.id === pr.template_id) : null;
    const manual = !!editId && !(pr && pr.template_id); // protokol lama tanpa template: obat masih bisa diubah manual
    const tplOpt = '<option value="">' + (editId ? '— Tanpa template (obat manual) —' : '— Pilih kode protokol —') + '</option>' +
      S.tplList.filter(t => t.aktif || (pr && t.id === pr.template_id)).map(t => '<option value="' + t.id + '"' + (pr && pr.template_id === t.id ? ' selected' : '') + '>' + esc(t.nama) + (t.aktif ? '' : ' (nonaktif)') + '</option>').join('');
    const f = (label, html) => '<div><label>' + label + '</label>' + html + '</div>';
    const oninp = ' oninput="PK.protoHitung()"';
    const tabList = editId ? [['pasien', 'Pasien & protokol'], ['obat', 'Obat & dosis'], ['pratinjau', 'Pratinjau']]
      : [['pasien', 'Pasien & protokol'], ['obat', 'Obat & dosis'], ['catatan', 'Catatan siklus'], ['pratinjau', 'Pratinjau']];
    content.innerHTML =
      '<div id="pfMsg"></div>' + tabsHtml('pf', tabList) + paneAwal('pf', 'pasien', true) +
      '<div class="card"><h2>Protokol Kemoterapi</h2>' +
      (editId ? '<p class="hint" style="margin:0 0 10px">Mode edit: TB/BB di bawah hanya untuk menghitung pratinjau (tidak disimpan di protokol). Data siklus diisi di <b>Jadwal Kemoterapi</b>.</p>' : '') +
      '<div class="pk-g4">' +
        f('Nama pasien *', '<input type="text" id="pf_nama" value="' + esc(pr ? pr.nama_pasien : '') + '"' + oninp + '>') +
        f('No RM *', '<input type="text" id="pf_rm" list="pkRmList" value="' + esc(pr ? pr.no_rm : '') + '" oninput="PK.pfCariRM()"><datalist id="pkRmList">' + (CACHE.pasien || []).map(p => '<option value="' + esc(p.no_rm) + '">' + esc(p.nama_pasien) + '</option>').join('') + '</datalist>') +
        f('Tanggal lahir', '<input type="date" id="pf_lahir" value="' + esc(pr && pr.tanggal_lahir || '') + '" onchange="PK.protoHitung()">') +
        f('Jenis kelamin', '<select id="pf_jk" onchange="PK.protoHitung()"><option value="">—</option><option value="L"' + (pr && pr.jenis_kelamin === 'L' ? ' selected' : '') + '>Laki-laki</option><option value="P"' + (pr && pr.jenis_kelamin === 'P' ? ' selected' : '') + '>Perempuan</option></select>') +
      '</div><div class="pk-g4">' +
        f('Kode protokol *', '<select id="pf_tpl" onchange="PK.pfPilihTemplate(this.value)">' + tplOpt + '</select>') +
        f('Jenis kanker', '<input type="text" id="pf_jenis" readonly value="' + esc(tplSel && tplSel.diagnosa_umum || '') + '" placeholder="terisi dari template">') +
        f('Dokter (DPJP)', '<input type="text" id="pf_dokter" value="' + esc(pr ? (pr.dokter_nama || '') : S.nama) + '"' + oninp + '>') +
        f('Diagnosis', '<input type="text" id="pf_dx" value="' + esc(pr && pr.diagnosa || '') + '"' + oninp + '>') +
      '</div><div class="pk-g4">' +
        f('TB (cm)', '<input type="text" inputmode="decimal" id="pf_tb"' + oninp + '>') +
        f('BB (kg)', '<input type="text" inputmode="decimal" id="pf_bb"' + oninp + '>') +
        f('BSA (m²)', '<input type="text" id="pf_bsa" readonly placeholder="otomatis" style="font-weight:700">') +
        f('Metode BSA', '<select id="pf_metode" onchange="PK.protoHitung()"><option value="mosteller">Mosteller</option><option value="dubois">DuBois</option></select>') +
      '</div><div class="pk-g4">' +
        (editId ? '<div></div>' : f('Tanggal kemo (siklus 1)', '<input type="date" id="pf_tgl" value="' + esc(localDateKey(new Date())) + '" onchange="PK.protoHitung()">')) +
        f('Jumlah siklus', '<input type="text" inputmode="numeric" id="pf_siklus" value="' + esc(pr && pr.siklus_total || '') + '"' + oninp + '>') +
        f('Interval (hari)', '<input type="text" inputmode="numeric" id="pf_interval" value="' + esc(pr && pr.interval_hari || '') + '"' + oninp + '>') +
        '<div id="pfKrBox" style="display:none"><label>Serum kreatinin (mg/dL)</label><input type="text" inputmode="decimal" id="pf_kr"' + oninp + '></div>' +
      '</div>' +
      (manual ? '<div class="row2" style="margin-top:4px">' + f('Nama regimen pada cetakan *', '<input type="text" id="pf_regimen" value="' + esc(pr ? pr.nama_regimen : '') + '"' + oninp + '>') + '<div></div></div>'
              : '<input type="hidden" id="pf_regimen" value="' + esc(pr ? pr.nama_regimen : '') + '">') +
      '<textarea id="pf_catatan" hidden>' + esc(pr && pr.catatan || '') + '</textarea>' +
      '</div>' +
      lanjutHtml('pf', 'obat', 'Obat & dosis') + '</div>' + paneAwal('pf', 'obat', false) +
      '<div class="card"><h2>Obat-obat</h2><div id="pfInfo"></div><div id="pfDose"></div></div>' +
      (manual ? '<details class="card pk-det" open><summary>✏️ Obat protokol ini (tanpa template)</summary><div style="margin-top:12px"><div id="pfEditorBox">' + editorHtml('proto') + '</div></div></details>' : '') +
      lanjutHtml('pf', editId ? 'pratinjau' : 'catatan', editId ? 'Pratinjau' : 'Catatan siklus') + '</div>' +
      (editId ? '' : paneAwal('pf', 'catatan', false) +
'<div class="card"><h2>Catatan khusus siklus ini <span class="muted" style="font-weight:500;font-size:12.5px">(opsional)</span></h2>' +
        '<textarea id="pf_cat_siklus" rows="2" placeholder="Isi hanya bila ada instruksi khusus pada siklus ini, mis. reduksi dosis, penundaan, atau pemantauan tambahan." oninput="PK.pfPratinjau()"></textarea>' +
        '<p class="hint">Disimpan pada siklus 1 dan tercetak pada protokol siklus tersebut. Kosongkan bila tidak ada.</p>' +
        '<label class="checkbox-inline" style="margin-top:10px"><input type="checkbox" id="pf_buatjadwal" checked> Buat jadwal siklus 1 dengan dosis di atas (langsung terverifikasi dokter)</label></div>' +
        lanjutHtml('pf', 'pratinjau', 'Pratinjau') + '</div>') +
      paneAwal('pf', 'pratinjau', false) +
      '<div class="card"><h2>Tampilan protokol <span class="muted" style="font-weight:500;font-size:12.5px">— detail pemberian terkunci dari Template Regimen; dosis terisi otomatis</span></h2>' +
      '<iframe id="pfPreview" class="pk-prev" title="Tampilan protokol" src="print/protokol.html?embed=1"></iframe></div>' + '</div>' +
      '<div class="card pk-actions pk-sticky"><button class="btn" onclick="PK.protoSimpan()">💾 Simpan</button><button class="btn secondary" onclick="PK.reviewProto()">👁 Buka halaman cetak</button><button class="btn ghost" onclick="navigate(\'pk_protokol\')">Batal</button></div>';
    protoHitung();
  }

  // Pesan dari iframe pratinjau: siap menerima data / tinggi isi halaman.
  window.addEventListener('message', ev => {
    const fr = $('pfPreview');
    if (!fr || ev.origin !== location.origin || ev.source !== fr.contentWindow || !ev.data) return;
    if (ev.data.pkSiap) { S.pvSiap = true; if (S.pvData) fr.contentWindow.postMessage({ pkPratinjau: S.pvData }, location.origin); }
    if (ev.data.pkTinggi) fr.style.height = Math.max(420, Math.min(ev.data.pkTinggi + 8, 6000)) + 'px';
  });
  // Data halaman cetak dari isian form saat ini (dipakai pratinjau & tombol "Buka halaman cetak").
  function protoDataReview(status, verif) {
    const E = S.ed.proto, ctx = protoCtx(), v = id => ($(id) ? $(id).value : '');
    hitungSemua(E.rows, ctx);
    return dReview(
      { no_rm: v('pf_rm').trim(), nama: v('pf_nama').trim(), tanggal_lahir: v('pf_lahir') || null, jk: v('pf_jk') || null, diagnosa: v('pf_dx').trim() || null },
      { nama_regimen: v('pf_regimen').trim(), dokter_nama: v('pf_dokter').trim() || S.nama, siklus_total: num(v('pf_siklus')), interval_hari: num(v('pf_interval')), catatan: v('pf_catatan').trim() || null },
      { siklus_ke: E.editId ? '…' : 1, tanggal: v('pf_tgl') || localDateKey(new Date()), bb: ctx.bb, tb: ctx.tb, kreatinin: ctx.kr, bsa: ctx.bsa, metode_bsa: ctx.metode, gfr: ctx.gfr,
        catatan: v('pf_cat_siklus').trim() || null, diinput_nama: S.nama, verifikasi_nama: verif ? S.nama : null, verifikasi_at: verif ? new Date().toISOString() : null },
      E.rows, status);
  }
  let pvTimer = null;
  function pfPratinjau() {
    clearTimeout(pvTimer);
    pvTimer = setTimeout(() => {
      const fr = $('pfPreview');
      if (!fr) return;
      S.pvData = $('jdDose') ? (S.jd && S.jd.p ? [jdDataReview('pratinjau')] : [])
        : (S.ed.proto.rows.length ? [protoDataReview('pratinjau', false)] : []);
      if (S.pvSiap && fr.contentWindow) fr.contentWindow.postMessage({ pkPratinjau: S.pvData }, location.origin);
    }, 120);
  }

  function protoCtx() {
    return hitungCtx({
      bb: $('pf_bb') && $('pf_bb').value, tb: $('pf_tb') && $('pf_tb').value, kr: $('pf_kr') && $('pf_kr').value,
      metode: $('pf_metode') && $('pf_metode').value, lahir: $('pf_lahir') && $('pf_lahir').value,
      jk: $('pf_jk') && $('pf_jk').value, tgl: $('pf_tgl') && $('pf_tgl').value
    });
  }
  // Tabel "Obat-obat" pada bagian atas protokol: obat kemo & suportif saja (sama seperti lembar protokol).
  function obatHeaderHtml(rows, ns, editable) {
    const utama = rows.map((r, i) => ({ r, i })).filter(x => x.r.jenis === 'kemo' || x.r.jenis === 'suportif');
    if (!utama.length) return '<p class="muted">Template ini tidak memiliki obat kemoterapi.</p>';
    return '<div class="pk-scroll"><table class="data-grid"><thead><tr><th>Obat</th><th>Dosis protokol</th><th>Dosis</th><th>Hari</th></tr></thead><tbody>' +
      utama.map(x => {
        const r = x.r, i = x.i, val = r.dosis_final == null ? '' : fmtNum(r.dosis_final);
        const dosis = !editable ? '<b class="pk-mono">' + (val ? esc(val) + ' mg' : '—') + '</b>' + (r.dosis_manual ? ' <span class="pill warn">diedit</span>' : '')
          : (num(r.nilai) != null || r.dosis_final != null)
          ? '<input type="text" inputmode="decimal" class="pk-dosis ' + (r.dosis_manual ? 'manual' : '') + '" value="' + esc(val) + '" placeholder="—" onchange="PK.doseSet(\'' + ns + '\',' + i + ',this.value)"> mg' +
            (r.dosis_manual ? ' <button type="button" class="btn ghost small" title="Kembalikan ke hasil hitung (' + esc(fmtNum(r.dosis_hitung)) + ')" onclick="PK.doseReset(\'' + ns + '\',' + i + ')">↺</button> <span class="pill warn">diedit</span>' : '')
          : '<b>—</b>';
        return '<tr><td><b>' + esc(r.nama_obat) + '</b>' + (r.jenis === 'suportif' ? ' <span class="pill off">suportif</span>' : '') + '</td><td class="pk-mono">' + esc(rumusTeks(r) || '—') + '</td><td style="white-space:nowrap">' + dosis + '</td><td>Hari ' + esc(r.hari) + '</td></tr>';
      }).join('') + '</tbody></table></div>';
  }
  function protoHitung() {
    const box = $('pfDose');
    if (!box) return;
    const rows = S.ed.proto.rows, ctx = protoCtx();
    hitungSemua(rows, ctx);
    if ($('pf_bsa')) $('pf_bsa').value = ctx.bsa == null ? '' : fmtNum(ctx.bsa);
    const adaAuc = rows.some(r => r.basis === 'auc');
    if ($('pfKrBox')) $('pfKrBox').style.display = adaAuc ? '' : 'none';
    $('pfInfo').innerHTML = adaAuc ? ctxInfoHtml(ctx) : '';
    box.innerHTML = rows.length
      ? obatHeaderHtml(rows, 'proto', true) + peringatanHtml(rows, ctx)
      : '<p class="muted">Pilih kode protokol di atas — obat dan dosis akan terisi otomatis.</p>';
    pfPratinjau();
  }

  /* ============================================================
     3) JADWAL KEMOTERAPI (perawat) + data objektif + verifikasi dokter
     ============================================================ */
  async function renderJadwalList(content) {
    const hari = localDateKey(new Date());
    if (!S.f.jdDari) S.f.jdDari = hari;
    if (!S.f.jdSampai) S.f.jdSampai = addDaysKey(hari, 30);
    content.innerHTML =
      '<div id="pkMsg"></div><div id="jdAksiSaya"></div>' +
      '<div class="pk-seksi"><h3>Semua jadwal</h3>' + (bolehPerawat() ? '<button class="btn" onclick="PK.jadwalBaru()">➕ Jadwalkan kemoterapi</button>' : '') + '</div>' +
      '<div class="toolbar">' +
      '<span class="muted">Dari</span><input type="date" id="jf_dari" class="date-chip" value="' + esc(S.f.jdDari) + '" onchange="PK.jdFilter()">' +
      '<span class="muted">sampai</span><input type="date" id="jf_sampai" class="date-chip" value="' + esc(S.f.jdSampai) + '" onchange="PK.jdFilter()">' +
      '<input type="text" class="search-box" id="jf_q" placeholder="Cari nama / No RM" value="' + esc(S.f.jdQ) + '" oninput="PK.jdFilter()"></div>' +
      '<div class="chip-row" id="jf_chips"></div>' +
      '<div class="card"><div class="pk-scroll"><table class="data-grid"><thead><tr><th>Tanggal</th><th>Pasien</th><th>Regimen</th><th>Siklus</th><th>BB / TB</th><th>BSA</th><th>Kreat.</th><th>Status</th><th></th></tr></thead><tbody id="jdBody"><tr><td colspan="9" class="muted">Memuat...</td></tr></tbody></table></div></div>';
    jadwalMuatAksi();
    await jadwalMuatTabel();
  }
  // Kartu "Perlu tindakan saya": hanya jadwal yang menunggu peran pengguna ini
  async function jadwalMuatAksi() {
    const el = $('jdAksiSaya'); if (!el) return;
    const hari = localDateKey(new Date()), besok = addDaysKey(hari, 1);
    const cfg = S.peran === 'perawat' ? { st: 'terjadwal', judul: 'Perlu diisi data objektif (BB / TB / kreatinin)', btn: 'Isi data', ik: '✍️' }
      : (S.peran === 'dokter' || S.peran === 'admin') ? { st: 'menunggu_verifikasi', judul: 'Menunggu verifikasi dosis Anda', btn: 'Verifikasi', ik: '✔' }
      : { st: 'terverifikasi', judul: 'Siap ditarik ke Entri Etiket (hari ini & besok)', btn: 'Tarik ke Etiket', ik: '📥', dari: hari, sampai: besok };
    let q = supabase.from('pk_jadwal').select('id,siklus_ke,tanggal_rencana,pk_protokol(nama_pasien,no_rm,nama_regimen,siklus_total)').eq('status', cfg.st);
    if (cfg.dari) q = q.gte('tanggal_rencana', cfg.dari).lte('tanggal_rencana', cfg.sampai);
    const { data, error } = await q.order('tanggal_rencana', { ascending: true }).limit(12);
    if (!$('jdAksiSaya') || error) { if (el && error) el.innerHTML = ''; return; }
    const lst = (data || []).filter(x => x.pk_protokol);
    if (!lst.length) { el.innerHTML = '<div class="pk-aksi-kosong">✓ Tidak ada tindakan yang menunggu Anda saat ini.</div>'; return; }
    const lbl = k => { k = String(k || '').slice(0, 10); return k < hari ? ['Terlewat', 'lewat'] : k === hari ? ['Hari ini', 'ini'] : k === besok ? ['Besok', ''] : [pkTgl(k).slice(0, 5), '']; };
    el.innerHTML = '<div class="pk-aksi"><div class="pk-aksi-h"><b>' + cfg.ik + ' ' + esc(cfg.judul) + '</b><span class="pill warn">' + lst.length + (lst.length >= 12 ? '+' : '') + '</span></div><div class="pk-aksi-grid">' +
      lst.map(x => { const p = x.pk_protokol, l = lbl(x.tanggal_rencana); return '<div class="pk-aksi-k ' + l[1] + '"><div class="pk-aksi-t">' + esc(l[0]) + '</div><b>' + esc(p.nama_pasien) + '</b>' +
        '<div class="muted" style="font-size:12px">' + esc(p.nama_regimen) + ' · siklus ' + x.siklus_ke + (p.siklus_total ? '/' + p.siklus_total : '') + '</div>' +
        '<button class="btn small" style="margin-top:8px" onclick="' + (S.peran === 'farmasi' ? "PK.keEtiket('" + x.id + "')" : "PK.jadwalBuka('" + x.id + "')") + '">' + esc(cfg.btn) + '</button></div>'; }).join('') + '</div></div>';
  }
  async function jadwalMuatTabel() {
    const { data, error } = await supabase.from('pk_jadwal')
      .select('*, pk_protokol(nama_pasien,no_rm,nama_regimen,siklus_total,dokter_nama)')
      .gte('tanggal_rencana', S.f.jdDari).lte('tanggal_rencana', S.f.jdSampai)
      .order('tanggal_rencana', { ascending: true });
    const body = $('jdBody');
    if (!body) return;
    if (error) { body.innerHTML = '<tr><td colspan="9">' + pesanSkema(error) + '</td></tr>'; return; }
    S.jdRows = data || [];
    jadwalIsiTabel();
  }
  function jadwalIsiTabel() {
    const all = S.jdRows || [], q = norm(S.f.jdQ);
    const hit = r => !q || norm((r.pk_protokol ? r.pk_protokol.nama_pasien + ' ' + r.pk_protokol.no_rm + ' ' + r.pk_protokol.nama_regimen : '')).includes(q);
    const base = all.filter(hit);
    const chips = ['semua', 'terjadwal', 'menunggu_verifikasi', 'terverifikasi', 'selesai', 'dibatalkan'];
    const cnt = k => k === 'semua' ? base.length : base.filter(r => r.status === k).length;
    const el = $('jf_chips');
    if (el) el.innerHTML = chips.map(k => '<span class="chip ' + (S.f.jdStatus === k ? 'active' : '') + '" onclick="PK.jdStatus(\'' + k + '\')">' + (k === 'semua' ? 'Semua' : STATUS_J[k][0]) + ' <small>' + cnt(k) + '</small></span>').join('');
    const rows = S.f.jdStatus === 'semua' ? base : base.filter(r => r.status === S.f.jdStatus);
    $('jdBody').innerHTML = rows.map(r => {
      const p = r.pk_protokol || {};
      const bisaEtiket = r.status === 'terverifikasi' || r.status === 'menunggu_verifikasi';
      return '<tr><td>' + pkTgl(r.tanggal_rencana) + '</td><td><b>' + esc(p.nama_pasien || '') + '</b><div class="hint">' + esc(p.no_rm || '') + '</div></td><td>' + esc(p.nama_regimen || '') + '</td>' +
        '<td>' + r.siklus_ke + (p.siklus_total ? ' / ' + p.siklus_total : '') + '</td><td>' + esc(fmtNum(r.bb) || '—') + ' / ' + esc(fmtNum(r.tb) || '—') + '</td><td>' + esc(fmtNum(r.bsa) || '—') + '</td><td>' + esc(fmtNum(r.kreatinin) || '—') + '</td>' +
        '<td>' + pill(r.status) + '</td><td style="white-space:nowrap"><button class="btn secondary small" onclick="PK.jadwalBuka(\'' + r.id + '\')">Buka</button> <button class="btn ghost small" title="PDF protokol siklus ini" onclick="PK.pdfJadwal(\'' + r.id + '\')">📄 PDF</button>' +
        (bisaEtiket ? ' <button class="btn ghost small" title="Tarik dosis &amp; pelarut ke Entri Etiket" onclick="PK.keEtiket(\'' + r.id + '\')">📥 Etiket</button>' : '') + '</td></tr>';
    }).join('') || '<tr><td colspan="9" class="muted">Tidak ada jadwal pada rentang ini.</td></tr>';
  }

  // Halaman jadwal: jadwal baru (opts.protokolId) atau buka yang ada (opts.jadwalId)
  async function jenisKankerDari(p) {
    if (!p || !p.template_id) return '';
    const r = await supabase.from('pk_template').select('diagnosa_umum').eq('id', p.template_id).maybeSingle();
    return (r && r.data && r.data.diagnosa_umum) || '';
  }
  // Tampilan sama dengan form protokol baru (bagian atas saja). Identitas terkunci & terisi dari protokol,
  // TB/metode dari siklus sebelumnya; BB dikosongkan dengan tombol "pakai BB siklus sebelumnya".
  async function renderJadwalForm(content, opts) {
    opts = opts || {};
    let j = null, p = null, rows = [], semuaProto = [], riwayat = [];
    if (opts.jadwalId) {
      const r = await supabase.from('pk_jadwal').select('*, pk_protokol(*)').eq('id', opts.jadwalId).single();
      if (r.error) { content.innerHTML = pesanSkema(r.error); return; }
      j = r.data; p = j.pk_protokol;
      const [o, h] = await Promise.all([
        supabase.from('pk_jadwal_obat').select('*').eq('jadwal_id', j.id).order('urutan', { ascending: true }),
        supabase.from('pk_jadwal').select('id,siklus_ke,tanggal_rencana,bb,tb,kreatinin,metode_bsa,status').eq('protokol_id', j.protokol_id).order('siklus_ke', { ascending: true })
      ]);
      rows = urutFase((o.data || []).map(dariDb));
      riwayat = h.data || [];
    } else {
      const r = await supabase.from('pk_protokol').select('*').eq('status', 'aktif').order('nama_pasien', { ascending: true });
      if (r.error) { content.innerHTML = pesanSkema(r.error); return; }
      semuaProto = r.data || [];
      if (!semuaProto.length) { content.innerHTML = '<div class="msg warn">Belum ada protokol aktif. Dokter perlu membuat protokol pasien terlebih dahulu.</div>'; return; }
    }
    S.jd = { j, p, protos: semuaProto, riwayat, jenis: await jenisKankerDari(p), lama: j ? { bb: j.bb, tb: j.tb, kr: j.kreatinin } : null };
    S.ed.jd.rows = rows; S.pvSiap = false; S.pvData = null;
    const baru = !j;
    const kunci = j && (j.status === 'selesai' || j.status === 'dibatalkan');
    const tulisObj = bolehPerawat() && !kunci;
    const tulisDosis = bolehDokter() && !kunci;
    const dis = tulisObj ? '' : ' disabled';
    const f = (label, html) => '<div><label>' + label + '</label>' + html + '</div>';
    const ro = id => '<input type="text" id="' + id + '" readonly>';
    const oninp = ' oninput="PK.jdHitung()"';
    content.innerHTML =
      '<div id="jdMsg"></div>' + tabsHtml('jd', [['data', 'Data siklus'], ['obat', 'Obat & dosis'], ['catatan', 'Catatan'], ['pratinjau', 'Pratinjau']]) + paneAwal('jd', 'data', true) +
      '<div class="card"><div class="pk-actions" style="justify-content:space-between"><h2 style="margin:0">' + (baru ? 'Jadwalkan siklus kemoterapi' : 'Siklus ' + j.siklus_ke + ' — ' + esc(p.nama_pasien)) + '</h2>' +
      '<div class="pk-actions">' + (j ? pill(j.status) : '') + '<button class="btn ghost" onclick="navigate(\'pk_jadwal\')">Kembali</button></div></div>' +
      (baru
        ? '<div class="row2" style="margin-top:12px"><div><label>Protokol pasien *</label><select id="jd_proto" onchange="PK.jdPilihProtokol(this.value)"><option value="">— pilih —</option>' +
          semuaProto.map(x => '<option value="' + x.id + '"' + (x.id === opts.protokolId ? ' selected' : '') + '>' + esc(x.nama_pasien + ' · ' + x.no_rm + ' · ' + x.nama_regimen) + '</option>').join('') + '</select></div><div></div></div>'
        : (j.verifikasi_at ? '<p class="hint">Diverifikasi oleh ' + esc(j.verifikasi_nama || '—') + ' pada ' + esc(new Date(j.verifikasi_at).toLocaleString('id-ID')) + '</p>' : '')) +
      '<div id="jdRiwayat"></div>' +
      '<div class="pk-g4" style="margin-top:12px">' + f('Nama pasien', ro('jd_i_nama')) + f('No RM', ro('jd_i_rm')) + f('Tanggal lahir / JK', ro('jd_i_lahir')) + f('Kode protokol', ro('jd_i_tpl')) + '</div>' +
      '<div class="pk-g4">' + f('Jenis kanker', ro('jd_i_jenis')) + f('Dokter (DPJP)', ro('jd_i_dokter')) + f('Diagnosis', ro('jd_i_dx')) +
        f('Siklus ke *', '<input type="text" inputmode="numeric" id="jd_siklus" value="' + esc(j ? j.siklus_ke : '') + '"' + (baru ? '' : ' disabled') + '>') + '</div>' +
      '<div class="pk-g4">' + f('TB (cm)', '<input type="text" inputmode="decimal" id="jd_tb" value="' + esc(j ? fmtNum(j.tb) : '') + '"' + oninp + dis + '>') +
        f('BB (kg)', '<input type="text" inputmode="decimal" id="jd_bb" value="' + esc(j ? fmtNum(j.bb) : '') + '"' + oninp + dis + '><button type="button" class="btn secondary small" id="jd_bbprev" style="display:none;margin-top:6px" onclick="PK.jdPakaiBB()"></button>') +
        f('BSA (m²)', '<input type="text" id="jd_bsa" readonly placeholder="otomatis" style="font-weight:700">') +
        f('Metode BSA', '<select id="jd_metode" onchange="PK.jdHitung()"' + dis + '><option value="mosteller"' + (!j || j.metode_bsa !== 'dubois' ? ' selected' : '') + '>Mosteller</option><option value="dubois"' + (j && j.metode_bsa === 'dubois' ? ' selected' : '') + '>DuBois</option></select>') + '</div>' +
      '<div class="pk-g4">' + f('Tanggal kemo *', '<input type="date" id="jd_tgl" value="' + esc(j ? j.tanggal_rencana : localDateKey(new Date())) + '" onchange="PK.jdHitung()"' + dis + '>') +
        '<div id="jdKrBox" style="display:none"><label>Serum kreatinin (mg/dL)</label><input type="text" inputmode="decimal" id="jd_kr" value="' + esc(j ? fmtNum(j.kreatinin) : '') + '"' + oninp + dis + '></div><div></div><div></div></div>' +
      '</div>' +
      lanjutHtml('jd', 'obat', 'Obat & dosis') + '</div>' + paneAwal('jd', 'obat', false) +
      '<div class="card"><h2>Obat-obat</h2>' + (tulisDosis ? '<p class="hint" style="margin:0 0 8px">Dosis dihitung otomatis dari BSA. Dokter dapat mengubah angka dosis; ↺ mengembalikan ke hasil hitung.</p>' : '') +
      '<div id="jdInfo"></div><div id="jdDose"></div></div>' +
      lanjutHtml('jd', 'catatan', 'Catatan') + '</div>' + paneAwal('jd', 'catatan', false) +
      '<div class="card"><h2>Catatan khusus siklus ini <span class="muted" style="font-weight:500;font-size:12.5px">(opsional)</span></h2>' +
      '<textarea id="jd_cat" rows="2" placeholder="Isi hanya bila ada instruksi khusus pada siklus ini, mis. reduksi dosis, penundaan, atau pemantauan tambahan." oninput="PK.pfPratinjau()"' + dis + '>' + esc(j && j.catatan || '') + '</textarea>' +
      '<p class="hint">Tercetak pada protokol siklus ini.</p></div>' +
      lanjutHtml('jd', 'pratinjau', 'Pratinjau') + '</div>' + paneAwal('jd', 'pratinjau', false) +
'<div class="card"><h2>Tampilan protokol <span class="muted" style="font-weight:500;font-size:12.5px">— detail pemberian terkunci dari Template Regimen; dosis terisi otomatis</span></h2>' +
      '<iframe id="pfPreview" class="pk-prev" title="Tampilan protokol" src="print/protokol.html?embed=1"></iframe></div>' + '</div>' +
      '<div class="card pk-actions pk-sticky" id="jdAksi"></div>';
    S.jd.tulisObj = tulisObj; S.jd.tulisDosis = tulisDosis; S.jd.kunci = kunci;
    if (j) {
      const sblm = riwayat.filter(x => x.siklus_ke < j.siklus_ke);
      if (sblm.length) { const l = sblm[sblm.length - 1]; $('jdRiwayat').innerHTML = '<p class="hint">Siklus sebelumnya: ke-' + l.siklus_ke + ' (' + pkTgl(l.tanggal_rencana) + ') BB ' + esc(fmtNum(l.bb) || '—') + ' kg, TB ' + esc(fmtNum(l.tb) || '—') + ' cm.</p>'; }
      jdIsiIdentitas();
    } else if (opts.protokolId) { await jdPilihProtokol(opts.protokolId); }
    jdHitung();
    jdAksi();
  }
  function jdIsiIdentitas() {
    const J = S.jd, p = J.p, set = (id, v) => { if ($(id)) $(id).value = v || ''; };
    set('jd_i_nama', p && p.nama_pasien); set('jd_i_rm', p && p.no_rm); set('jd_i_tpl', p && p.nama_regimen);
    set('jd_i_lahir', p ? [pkTgl(p.tanggal_lahir), p.jenis_kelamin === 'L' ? 'Laki-laki' : p.jenis_kelamin === 'P' ? 'Perempuan' : ''].filter(Boolean).join(' / ') : '');
    set('jd_i_jenis', J.jenis); set('jd_i_dokter', p && p.dokter_nama); set('jd_i_dx', p && p.diagnosa);
  }
  // siklus terakhir sebelum siklus ini yang BB-nya tercatat
  function jdPrevBB() {
    const J = S.jd; if (!J) return null;
    const l = (J.riwayat || []).filter(x => (!J.j || x.siklus_ke < J.j.siklus_ke) && x.bb != null);
    return l.length ? l[l.length - 1] : null;
  }
  function jdIsiCatatanProto() {
    const p = S.jd.p, el = $('jdCatatanProto');
    if (el) el.innerHTML = p && p.catatan ? '<div class="pk-notes" style="margin-top:12px"><b>Catatan protokol</b>\n' + esc(p.catatan) + '</div>' : '';
  }
  async function jdPilihProtokol(id) {
    const J = S.jd;
    if (!id) { J.p = null; J.jenis = ''; J.riwayat = []; S.ed.jd.rows = []; jdIsiIdentitas(); jdHitung(); jdAksi(); $('jdRiwayat').innerHTML = ''; return; }
    const [pr, o, jr] = await Promise.all([
      supabase.from('pk_protokol').select('*').eq('id', id).single(),
      supabase.from('pk_protokol_obat').select('*').eq('protokol_id', id).order('urutan', { ascending: true }),
      supabase.from('pk_jadwal').select('*').eq('protokol_id', id).order('siklus_ke', { ascending: true })
    ]);
    if (pr.error) { toast($('jdMsg'), 'err', esc(pr.error.message)); return; }
    J.p = pr.data; J.riwayat = jr.data || []; J.jenis = await jenisKankerDari(J.p); jdIsiIdentitas();
    S.ed.jd.rows = urutFase((o.data || []).map(r => { const x = dariDb(r); delete x.id; return x; }));
    const last = J.riwayat.length ? J.riwayat[J.riwayat.length - 1] : null;
    $('jd_siklus').value = last ? last.siklus_ke + 1 : 1;
    if (last && J.p.interval_hari) $('jd_tgl').value = addDaysKey(last.tanggal_rencana, J.p.interval_hari);
    if (last && last.metode_bsa && $('jd_metode')) $('jd_metode').value = last.metode_bsa;
    if (last && last.tb && !$('jd_tb').value) $('jd_tb').value = fmtNum(last.tb);
    $('jdRiwayat').innerHTML = last
      ? '<p class="hint">Siklus terakhir: ke-' + last.siklus_ke + ' (' + pkTgl(last.tanggal_rencana) + ') BB ' + esc(fmtNum(last.bb) || '—') + ' kg, TB ' + esc(fmtNum(last.tb) || '—') + ' cm, kreatinin ' + esc(fmtNum(last.kreatinin) || '—') + '. <b>Ukur ulang BB (atau pakai BB siklus sebelumnya).</b></p>'
      : '<p class="hint">Belum ada siklus sebelumnya.</p>';
    jdIsiCatatanProto();
    jdHitung(); jdAksi();
  }
  function jdCtx() {
    const p = S.jd && S.jd.p;
    return hitungCtx({
      bb: $('jd_bb') && $('jd_bb').value, tb: $('jd_tb') && $('jd_tb').value, kr: $('jd_kr') && $('jd_kr').value,
      metode: $('jd_metode') && $('jd_metode').value, lahir: p && p.tanggal_lahir, jk: p && p.jenis_kelamin, tgl: $('jd_tgl') && $('jd_tgl').value
    });
  }
  function jdHitung() {
    if (!$('jdDose')) return;
    const rows = S.ed.jd.rows, ctx = jdCtx(), p = S.jd.p;
    hitungSemua(rows, ctx);
    if ($('jd_bsa')) $('jd_bsa').value = ctx.bsa == null ? '' : fmtNum(ctx.bsa);
    const adaAuc = rows.some(r => r.basis === 'auc');
    if ($('jdKrBox')) $('jdKrBox').style.display = adaAuc ? '' : 'none';
    let info = adaAuc ? ctxInfoHtml(ctx) : '';
    if (p && (!p.tanggal_lahir || !p.jenis_kelamin) && adaAuc)
      info += '<div class="msg warn">Tanggal lahir / jenis kelamin pasien belum diisi di protokol (dibutuhkan untuk GFR). Minta dokter melengkapinya.</div>';
    $('jdInfo').innerHTML = info;
    $('jdDose').innerHTML = (p || S.jd.j
      ? (rows.length ? obatHeaderHtml(rows, 'jd', !!S.jd.tulisDosis) : '<p class="muted">Protokol ini belum memiliki obat.</p>')
      : '<p class="muted">Pilih protokol pasien terlebih dahulu.</p>') + peringatanHtml(rows, ctx);
    const b = $('jd_bbprev'), prev = jdPrevBB();
    if (b) {
      const kosong = !String($('jd_bb').value || '').trim();
      b.style.display = (kosong && prev && S.jd.tulisObj) ? '' : 'none';
      if (prev) b.textContent = '↺ Pakai BB siklus sebelumnya (' + fmtNum(prev.bb) + ' kg, siklus ke-' + prev.siklus_ke + ')';
    }
    pfPratinjau();
  }
  function jdDataReview(status) {
    const J = S.jd, p = J.p, j = J.j, rows = S.ed.jd.rows, ctx = jdCtx(), v = id => ($(id) ? $(id).value : '');
    hitungSemua(rows, ctx);
    return dReview(
      { no_rm: p.no_rm, nama: p.nama_pasien, tanggal_lahir: p.tanggal_lahir, jk: p.jenis_kelamin, diagnosa: p.diagnosa },
      { nama_regimen: p.nama_regimen, dokter_nama: p.dokter_nama, siklus_total: p.siklus_total, interval_hari: p.interval_hari, catatan: p.catatan },
      { siklus_ke: num(v('jd_siklus')) || (j ? j.siklus_ke : ''), tanggal: v('jd_tgl'), bb: ctx.bb, tb: ctx.tb, kreatinin: ctx.kr, bsa: ctx.bsa, metode_bsa: ctx.metode, gfr: ctx.gfr,
        catatan: v('jd_cat').trim() || null, diinput_nama: j ? j.diinput_nama : S.nama, verifikasi_nama: j ? j.verifikasi_nama : null, verifikasi_at: j ? j.verifikasi_at : null },
      rows, status);
  }
  function jdAksi() {
    const J = S.jd, el = $('jdAksi');
    if (!el) return;
    const j = J.j, st = j ? j.status : null;
    const b = [];
    if (!J.kunci) {
      if (bolehPerawat()) b.push('<button class="btn" onclick="PK.jdSimpan(false)">💾 ' + (j ? 'Simpan data &amp; hitung ulang' : 'Simpan jadwal') + '</button>');
      if (bolehDokter()) b.push('<button class="btn" style="background:#0f766e" onclick="PK.jdSimpan(true)">✔ Simpan &amp; verifikasi dosis</button>');
    }
    if (J.p || j) b.push('<button class="btn secondary" onclick="PK.reviewJadwal()">👁 Review protokol</button>');
    if (j) b.push('<button class="btn secondary" onclick="PK.pdfJadwal(\'' + j.id + '\')">📄 PDF protokol</button>');
    if (j && (st === 'terverifikasi' || st === 'menunggu_verifikasi')) b.push('<button class="btn secondary" onclick="PK.keEtiket(\'' + j.id + '\')">📥 Tarik ke Entri Etiket</button>');
    if (j && !J.kunci && bolehPerawat() && st === 'terverifikasi') b.push('<button class="btn ghost" onclick="PK.jdStatusSet(\'selesai\')">Tandai selesai</button>');
    if (j && !J.kunci && bolehPerawat()) b.push('<button class="btn ghost" onclick="if(confirm(\'Batalkan jadwal ini?\'))PK.jdStatusSet(\'dibatalkan\')">Batalkan jadwal</button>');
    if (j && J.kunci && bolehDokter()) b.push('<button class="btn ghost" onclick="PK.jdStatusSet(\'menunggu_verifikasi\')">Buka kembali</button>');
    el.innerHTML = b.join('') || '<span class="muted">Tampilan hanya-lihat.</span>';
  }


  /* ============================================================
     REVIEW PROTOKOL — memakai halaman cetak yang SAMA (print/protokol.html),
     sehingga tampilan review identik dengan hasil cetak/PDF.
     ============================================================ */
  function obatReview(rows) {
    return rows.map((r, i) => Object.assign(barisDb(r, i), { dosis_hitung: r.dosis_hitung, dosis_final: r.dosis_final, dosis_manual: !!r.dosis_manual }));
  }
  function bukaReview(daftar) {
    try {
      const now = Date.now(), key = 'pkReview_' + now + '_' + Math.random().toString(36).slice(2, 8);
      Object.keys(localStorage).forEach(k => { if (k.indexOf('pkReview_') === 0 && now - Number(k.split('_')[1]) > 3600000) localStorage.removeItem(k); });
      localStorage.setItem(key, JSON.stringify(daftar));
      window.open('print/protokol.html?review=' + encodeURIComponent(key), '_blank');
    } catch (e) { alert('Review tidak dapat dibuka: ' + (e && e.message || e)); }
  }
  function dReview(pasien, protokol, siklus, rows, status) {
    return { sumber: 'review', status, pasien, protokol, siklus, obat: obatReview(rows) };
  }

  /* ============================================================
     ARSIP PROTOKOL — siklus yang sudah dijalankan, PDF bisa dibuat kapan saja
     (salinan dibuat otomatis oleh database saat siklus ditandai "selesai";
      lihat supabase/schema_protokol_arsip.sql)
     ============================================================ */
  const KOLOM_ARSIP = 'id,protokol_id,siklus_ke,tanggal_rencana,bb,tb,bsa,status,verifikasi_nama,selesai_at,selesai_nama,pk_protokol(nama_pasien,no_rm,nama_regimen,siklus_total,dokter_nama)';
  const ARSIP_MAKS_PDF = 40;

  async function renderArsip(content) {
    const hari = localDateKey(new Date());
    if (!S.f.arSampai) S.f.arSampai = hari;
    if (!S.f.arDari) S.f.arDari = addDaysKey(hari, -365);
    S.arSel = new Set();
    content.innerHTML =
      '<div id="pkMsg"></div>' +
      '<div class="toolbar"><span class="muted">Dari</span><input type="date" id="ar_dari" class="date-chip" value="' + esc(S.f.arDari) + '" onchange="PK.arFilter(true)">' +
      '<span class="muted">sampai</span><input type="date" id="ar_sampai" class="date-chip" value="' + esc(S.f.arSampai) + '" onchange="PK.arFilter(true)">' +
      '<input type="text" class="search-box" id="ar_q" placeholder="Cari nama / No RM / regimen" value="' + esc(S.f.arQ) + '" oninput="PK.arFilter()">' +
      '<button class="btn" onclick="PK.arPdf()">📄 PDF terpilih <span id="ar_n"></span></button></div>' +
      '<div class="chip-row" id="ar_chips"></div>' +
      '<div class="card"><p class="hint" style="margin:0 0 10px">Arsip berisi siklus yang sudah <b>selesai</b>. Salinannya (data pasien, BB/TB/BSA, dan dosis) disimpan saat siklus ditandai selesai, jadi PDF-nya tetap sama walau protokol diubah kemudian. Centang beberapa siklus untuk dicetak dalam satu PDF (maks. ' + ARSIP_MAKS_PDF + ').</p>' +
      '<div class="pk-scroll"><table class="data-grid"><thead><tr><th style="width:28px"><input type="checkbox" onchange="PK.arPilihSemua(this.checked)" title="Pilih semua yang tampil"></th><th>Tanggal</th><th>Pasien</th><th>Regimen</th><th>Siklus</th><th>BB / TB</th><th>BSA</th><th>Status</th><th>Diselesaikan</th><th></th></tr></thead><tbody id="arBody"><tr><td colspan="10" class="muted">Memuat...</td></tr></tbody></table></div></div>';
    await arMuat();
  }
  async function arMuat() {
    const { data, error } = await supabase.from('pk_jadwal').select(KOLOM_ARSIP)
      .in('status', ['selesai', 'terverifikasi'])
      .gte('tanggal_rencana', S.f.arDari).lte('tanggal_rencana', S.f.arSampai)
      .order('tanggal_rencana', { ascending: false }).limit(1000);
    const body = $('arBody');
    if (!body) return;
    if (error) { body.innerHTML = '<tr><td colspan="10">' + pesanSkema(error) + '</td></tr>'; return; }
    S.arRows = data || [];
    arIsi();
  }
  function arTampil() {
    const q = norm(S.f.arQ);
    return (S.arRows || []).filter(r => {
      const p = r.pk_protokol || {};
      return (S.f.arStatus === 'semua' || r.status === S.f.arStatus) && (!q || norm((p.nama_pasien || '') + ' ' + (p.no_rm || '') + ' ' + (p.nama_regimen || '')).includes(q));
    });
  }
  function arIsi() {
    const all = S.arRows || [], q = norm(S.f.arQ);
    const dasar = all.filter(r => { const p = r.pk_protokol || {}; return !q || norm((p.nama_pasien || '') + ' ' + (p.no_rm || '') + ' ' + (p.nama_regimen || '')).includes(q); });
    const chips = [['selesai', 'Selesai (diarsipkan)'], ['terverifikasi', 'Terverifikasi (belum ditandai selesai)'], ['semua', 'Keduanya']];
    const cnt = k => k === 'semua' ? dasar.length : dasar.filter(r => r.status === k).length;
    const el = $('ar_chips');
    if (el) el.innerHTML = chips.map(([k, l]) => '<span class="chip ' + (S.f.arStatus === k ? 'active' : '') + '" onclick="PK.arStatus(\'' + k + '\')">' + l + ' <small>' + cnt(k) + '</small></span>').join('');
    const rows = arTampil();
    $('arBody').innerHTML = rows.map(r => {
      const p = r.pk_protokol || {};
      return '<tr><td><input type="checkbox" ' + (S.arSel.has(r.id) ? 'checked' : '') + ' onchange="PK.arPilih(\'' + r.id + '\',this.checked)"></td>' +
        '<td>' + pkTgl(r.tanggal_rencana) + '</td><td><b>' + esc(p.nama_pasien || '') + '</b><div class="hint">' + esc(p.no_rm || '') + '</div></td><td>' + esc(p.nama_regimen || '') + '</td>' +
        '<td>' + r.siklus_ke + (p.siklus_total ? ' / ' + p.siklus_total : '') + '</td><td>' + esc(fmtNum(r.bb) || '—') + ' / ' + esc(fmtNum(r.tb) || '—') + '</td><td>' + esc(fmtNum(r.bsa) || '—') + '</td>' +
        '<td>' + pill(r.status) + '</td>' +
        '<td>' + (r.selesai_at ? '<div>' + esc(new Date(r.selesai_at).toLocaleDateString('id-ID')) + '</div><div class="hint">' + esc(r.selesai_nama || '') + '</div>' : '<span class="muted">—</span>') + '</td>' +
        '<td style="white-space:nowrap"><button class="btn secondary small" onclick="PK.pdfJadwal(\'' + r.id + '\')">📄 PDF</button> <button class="btn ghost small" onclick="PK.jadwalBuka(\'' + r.id + '\')">Buka</button></td></tr>';
    }).join('') || '<tr><td colspan="10" class="muted">Tidak ada siklus pada rentang ini.</td></tr>';
    arHitungPilih();
  }
  function arHitungPilih() { const e = $('ar_n'); if (e) e.textContent = S.arSel.size ? '(' + S.arSel.size + ')' : ''; }

  /* ============================================================
     4) PERAN PENGGUNA (admin)
     ============================================================ */
  async function renderPeran(content) {
    if (S.peran !== 'admin') { content.innerHTML = '<div class="msg err">Halaman ini khusus admin.</div>'; return; }
    const { data, error } = await supabase.rpc('pk_daftar_pengguna');
    if (error) { content.innerHTML = pesanSkema(error); return; }
    S.users = data || [];
    content.innerHTML = '<div id="prMsg"></div><div class="card"><p class="hint" style="margin:0 0 10px">Akun dibuat di Supabase &gt; Authentication &gt; Users. Akun tanpa peran dianggap <b>Farmasi</b> (hanya lihat). Perubahan berlaku saat pengguna login ulang.</p>' +
      '<div class="pk-scroll"><table class="data-grid"><thead><tr><th>Username</th><th>Peran</th><th>Nama tampil (mis. dr. ...)</th><th></th></tr></thead><tbody>' +
      S.users.map((u, i) => '<tr><td>' + esc(displayUsername(u.email)) + '</td><td><select id="pr_p_' + i + '">' +
        ['', 'dokter', 'perawat', 'farmasi', 'admin'].map(r => '<option value="' + r + '"' + ((u.peran || '') === r ? ' selected' : '') + '>' + (r || '(belum diatur → farmasi)') + '</option>').join('') + '</select></td>' +
        '<td><input type="text" id="pr_n_' + i + '" value="' + esc(u.nama_tampil || '') + '"></td>' +
        '<td><button class="btn secondary small" onclick="PK.peranSimpan(' + i + ')">Simpan</button></td></tr>').join('') +
      '</tbody></table></div></div>';
  }

  /* ============================================================
     5) KARTU "TARIK DARI PROTOKOL" DI ENTRI DATA BARU (satu-satunya sentuhan ke halaman lama)
     ============================================================ */
  async function pasangKartuEntri(content) {
    const edit = $('regimenContainer') && $('regimenContainer').dataset.editId;
    if (edit) { S.pendingEtiket = null; return; }
    if (!document.querySelector('#sidebar [data-pk-nav]')) { await mulai(); } // jaga-jaga bila modul belum sempat start
    const kartu = document.createElement('div');
    kartu.className = 'card'; kartu.id = 'pkEntriCard';
    kartu.innerHTML = '<h2>📥 Tarik dari protokol kemoterapi</h2>' +
      '<div class="row3"><div><label>Tanggal kemoterapi</label><input type="date" id="pe_tgl" value="' + esc(localDateKey(new Date())) + '" onchange="PK.entriMuat()"></div>' +
      '<div><label>Pasien / siklus</label><select id="pe_sel"><option value="">Memuat...</option></select></div>' +
      '<div style="align-self:end"><button type="button" class="btn secondary" onclick="PK.entriTarik()">📥 Tarik dosis &amp; pelarut</button></div></div>' +
      '<div class="hint">Mengisi data pasien &amp; baris obat (dosis, pelarut, volume, cara) dari jadwal yang dipilih. Semua isian tetap bisa diubah sebelum disimpan.</div>';
    content.insertBefore(kartu, content.firstChild);
    if (S.pendingEtiket) {
      const id = S.pendingEtiket; S.pendingEtiket = null;
      await isiEntri(id, true);
    }
    await entriMuat();
  }
  async function entriMuat() {
    const sel = $('pe_sel'), tgl = $('pe_tgl') && $('pe_tgl').value;
    if (!sel) return;
    const { data, error } = await supabase.from('pk_jadwal').select('id,status,siklus_ke,pk_protokol(nama_pasien,no_rm,nama_regimen)')
      .eq('tanggal_rencana', tgl).neq('status', 'dibatalkan').order('siklus_ke', { ascending: true });
    if (error) { sel.innerHTML = '<option value="">(modul protokol belum aktif)</option>'; return; }
    const lst = (data || []).filter(x => x.pk_protokol);
    sel.innerHTML = lst.length
      ? '<option value="">— pilih —</option>' + lst.map(x => '<option value="' + x.id + '">' + esc(x.pk_protokol.nama_pasien + ' · ' + x.pk_protokol.nama_regimen + ' siklus ' + x.siklus_ke + (x.status === 'terverifikasi' ? ' ✔' : ' (belum diverifikasi)')) + '</option>').join('')
      : '<option value="">Tidak ada jadwal pada tanggal ini</option>';
  }
  async function isiEntri(jadwalId, dariJadwal) {
    const msg = $('entriMsg');
    const r = await supabase.from('pk_jadwal').select('*, pk_protokol(*)').eq('id', jadwalId).single();
    const o = await supabase.from('pk_jadwal_obat').select('*').eq('jadwal_id', jadwalId).order('urutan', { ascending: true });
    if (r.error || o.error) { toast(msg, 'err', esc((r.error || o.error).message)); return; }
    const j = r.data, p = j.pk_protokol;
    if (j.status !== 'terverifikasi' && !confirm('Dosis siklus ini BELUM diverifikasi dokter. Tetap tarik ke etiket?')) return;
    const rows = (o.data || []).filter(x => x.ke_etiket);
    const kosong = rows.filter(x => x.dosis_final == null);
    if (!rows.length) { toast(msg, 'warn', 'Tidak ada baris obat bertanda "Etiket" pada siklus ini.'); return; }
    if (kosong.length && !confirm('Ada ' + kosong.length + ' obat tanpa dosis (BB/TB/kreatinin belum lengkap). Tarik tetap?')) return;
    // data pasien
    $('f_noRM').value = p.no_rm;
    if (typeof lookupPasienByRM === 'function') lookupPasienByRM();
    if (!$('f_namaPasien').value) $('f_namaPasien').value = p.nama_pasien;
    if (!$('f_tanggalLahir').value && p.tanggal_lahir) $('f_tanggalLahir').value = String(p.tanggal_lahir).slice(0, 10);
    const jam = ($('f_tanggalMulai').value || '').slice(11, 16) || '11:00';
    $('f_tanggalMulai').value = j.tanggal_rencana + 'T' + jam;
    // baris obat: tambahkan dulu, lalu buang baris kosong bawaan form
    const lama = Array.from(document.querySelectorAll('.regimen-item')).map(e => e.getAttribute('data-uid'));
    rows.forEach(x => {
      tambahRegimenItem({
        obatNama: x.nama_obat, dosisMg: x.dosis_final == null ? '' : String(x.dosis_final),
        namaPelarut: x.pelarut || '', volPelarut: x.volume_ml == null ? '' : String(x.volume_ml),
        caraPemberian: caraTeks(x), hariKe: x.hari || '1', budDurasi: 24
      });
      const uid = Array.from(document.querySelectorAll('.regimen-item')).pop().getAttribute('data-uid');
      if (typeof hitungOtomatis === 'function') hitungOtomatis(uid);
      if (typeof composePelarut === 'function') composePelarut(uid);
      if (typeof hitungTotalVolume === 'function') hitungTotalVolume(uid);
    });
    lama.forEach(uid => {
      const el = $('obatNama_' + uid);
      if (el && !el.value.trim() && typeof hapusRegimenItem === 'function') hapusRegimenItem(uid);
    });
    if (typeof updateAllTanggal === 'function') updateAllTanggal();
    toast(msg, 'ok', 'Terisi dari protokol <b>' + esc(p.nama_regimen) + '</b> siklus ' + j.siklus_ke + ' (' + esc(p.nama_pasien) + '): ' + rows.length + ' obat. Periksa kembali sebelum disimpan.');
    if (msg && msg.scrollIntoView) msg.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  /* ============================================================
     AKSI (dipanggil dari tombol; dikelompokkan di objek global PK)
     ============================================================ */
  const PK = window.PK = {
    // --- tab formulir ---
    tabGo(grp, key) {
      document.querySelectorAll('[data-tabs="' + grp + '"] .pk-tab').forEach(b => b.classList.toggle('on', b.getAttribute('data-tab') === key));
      document.querySelectorAll('.pk-pane[data-grp="' + grp + '"]').forEach(d => d.classList.toggle('on', d.getAttribute('data-pane') === key));
      if (key === 'pratinjau') pfPratinjau();
      const t = document.querySelector('[data-tabs="' + grp + '"]'); if (t && t.scrollIntoView) t.scrollIntoView({ block: 'start', behavior: 'smooth' });
    },
    // --- penyunting baris ---
    rowSet(ns, i, f, v, render) {
      const r = S.ed[ns].rows[i]; if (!r) return;
      r[f] = v;
      if (ns === 'proto') S.ed.proto.diubah = true;
      if (f === 'jenis') r.ke_etiket = !!JENIS_ETIKET[v];
      if (f === 'basis' && v !== 'persen_obat') r.ref_obat = '';
      if (f === 'gabung') { selaraskanGabung(S.ed[ns].rows, !!v); }
      if (ns === 'proto' && !render) protoHitung();
      if (render) gambarEditor(ns);
    },
    rowAdd(ns, jenis) {
      jenis = jenis || 'kemo';
      const rows = S.ed[ns].rows, terapi = faseIdx(jenis) === 1;
      const hari = rows.length ? rows[rows.length - 1].hari : '1';
      const nb = barisBaru({ jenis, hari: hari || '1', basis: terapi ? 'mg_m2' : 'mg_tetap', ke_etiket: !!JENIS_ETIKET[jenis] });
      const ip = rows.findIndex(r => r.jenis === 'obat_pulang');
      if (jenis !== 'obat_pulang' && ip >= 0) rows.splice(ip, 0, nb); else rows.push(nb); // obat pulang tetap di akhir
      if (ns === 'proto') S.ed.proto.diubah = true;
      gambarEditor(ns);
    },
    // sisipkan langkah (premedikasi / hidrasi-flush / postmedikasi) tepat di bawah baris i
    rowSisip(ns, i, jenis) {
      if (!jenis) return;
      const rows = S.ed[ns].rows, r = rows[i]; if (!r) return;
      rows.splice(i + 1, 0, barisBaru({ jenis, hari: r.hari || '1', basis: 'mg_tetap', ke_etiket: !!JENIS_ETIKET[jenis] }));
      if (ns === 'proto') S.ed.proto.diubah = true;
      gambarEditor(ns);
    },
    rowDel(ns, i) { S.ed[ns].rows.splice(i, 1); selaraskanGabung(S.ed[ns].rows); if (ns === 'proto') S.ed.proto.diubah = true; gambarEditor(ns); },
    // mode 'terapi': geser di antara obat regimen saja; default: geser di daftar langkah (atau di daftar obat pulang)
    rowMove(ns, i, d, mode) {
      const a = S.ed[ns].rows, pulang = a[i].jenis === 'obat_pulang';
      const ok = r => mode === 'terapi' ? faseIdx(r.jenis) === 1 : (pulang ? r.jenis === 'obat_pulang' : r.jenis !== 'obat_pulang');
      let k = i + d;
      while (k >= 0 && k < a.length && !ok(a[k])) k += d;
      if (k < 0 || k >= a.length) return;
      [a[i], a[k]] = [a[k], a[i]];
      if (ns === 'proto') S.ed.proto.diubah = true;
      gambarEditor(ns);
    },
    // --- dosis ---
    doseSet(ns, i, v) {
      const r = S.ed[ns].rows[i]; if (!r) return;
      const n = num(v);
      if (n == null) { r.dosis_manual = false; } else { r.dosis_final = round2(n); r.dosis_manual = (r.dosis_hitung == null || round2(n) !== r.dosis_hitung); }
      // gambar ulang ditunda: mengganti DOM saat input masih fokus dapat memicu error blur di sebagian browser
      setTimeout(() => (ns === 'proto' ? protoHitung() : jdHitung()), 0);
    },
    doseReset(ns, i) { const r = S.ed[ns].rows[i]; if (!r) return; r.dosis_manual = false; setTimeout(() => (ns === 'proto' ? protoHitung() : jdHitung()), 0); },
    peran() { return S.peran; },
    protoHitung, jdHitung, pfPratinjau,

    // --- template ---
    tplBaru() { renderTemplateForm($('content'), null); window.scrollTo(0, 0); },
    tplBuka(id) { const t = S.tplList.find(x => x.id === id); if (t) renderTemplateForm($('content'), t); },
    async tplSalin(id) {
      const t = S.tplList.find(x => x.id === id); if (!t) return;
      const { data, error } = await supabase.from('pk_template').insert({ nama: t.nama + ' (salinan)', diagnosa_umum: t.diagnosa_umum, siklus_default: t.siklus_default, interval_hari: t.interval_hari, catatan: t.catatan, aktif: true }).select().single();
      if (error) { toast($('tplMsg'), 'err', esc(error.message)); return; }
      const rows = t.obat.map((r, i) => Object.assign(barisDb(dariDb(r), i), { template_id: data.id }));
      if (rows.length) await supabase.from('pk_template_obat').insert(rows);
      navigate('pk_template');
    },
    async tplAktif(id, aktif) {
      const { error } = await supabase.from('pk_template').update({ aktif }).eq('id', id);
      if (error) { toast($('tplMsg'), 'err', esc(error.message)); return; }
      navigate('pk_template');
    },
    async tplSimpan() {
      const msg = $('tplMsg'), nama = $('tp_nama').value.trim();
      S.ed.tpl.rows = urutFase(S.ed.tpl.rows);
      const rows = S.ed.tpl.rows;
      if (!nama) return toast(msg, 'err', 'Nama regimen wajib diisi.');
      if (!rows.length || rows.some(r => !(r.nama_obat || '').trim())) return toast(msg, 'err', 'Lengkapi nama obat pada semua baris (atau hapus baris kosong).');
      const hdr = { nama, diagnosa_umum: $('tp_dx').value.trim() || null, siklus_default: num($('tp_siklus').value), interval_hari: num($('tp_interval').value), catatan: $('tp_catatan').value.trim() || null };
      let id = S.ed.tpl.id;
      if (id) { const r = await supabase.from('pk_template').update(hdr).eq('id', id); if (r.error) return toast(msg, 'err', esc(r.error.message)); await supabase.from('pk_template_obat').delete().eq('template_id', id); }
      else { const r = await supabase.from('pk_template').insert(hdr).select().single(); if (r.error) return toast(msg, 'err', /duplicate|unique/i.test(r.error.message) ? 'Nama regimen sudah dipakai template lain.' : esc(r.error.message)); id = r.data.id; }
      const ins = await supabase.from('pk_template_obat').insert(rows.map((r, i) => Object.assign(barisDb(r, i), { template_id: id })));
      if (ins.error) return toast(msg, 'err', esc(ins.error.message));
      navigate('pk_template');
    },

    // --- protokol ---
    protoBaru() { renderProtokolForm($('content'), null); window.scrollTo(0, 0); },
    protoEdit(id) { renderProtokolForm($('content'), id); window.scrollTo(0, 0); },
    protoBuka(id) { renderProtokolDetail($('content'), id); window.scrollTo(0, 0); },
    protoCari(v) { S.f.protoQ = v; protoIsiTabel(); },
    protoStatus(v) { S.f.protoStatus = v; protoIsiTabel(); },
    async protoUbahStatus(id, st) {
      const { error } = await supabase.from('pk_protokol').update({ status: st }).eq('id', id);
      toast($('pkMsg'), error ? 'err' : 'ok', error ? esc(error.message) : 'Status protokol diubah menjadi ' + esc(st) + '.');
    },
    pfCariRM() {
      const rm = $('pf_rm').value.trim();
      const p = (CACHE.pasien || []).find(x => x.no_rm === rm);
      if (p) {
        if (!$('pf_nama').value) $('pf_nama').value = p.nama_pasien;
        if (!$('pf_lahir').value && p.tanggal_lahir) $('pf_lahir').value = String(p.tanggal_lahir).slice(0, 10);
        protoHitung();
      }
    },
    pfPilihTemplate(id) {
      const t = S.tplList.find(x => x.id === id), E = S.ed.proto;
      if (!t) {
        E.tplId = null;
        if (!E.editId) { E.rows = []; ['pf_regimen', 'pf_jenis', 'pf_catatan'].forEach(k => { if ($(k)) $(k).value = ''; }); protoHitung(); }
        return;
      }
      if (E.rows.length && (E.editId || E.diubah) && !confirm('Ganti semua baris obat dengan template "' + t.nama + '"? Perubahan obat manual akan hilang.')) { $('pf_tpl').value = E.tplId || ''; return; }
      E.tplId = id; E.diubah = false;
      E.rows = urutFase(t.obat.map(r => { const x = dariDb(r); delete x.id; return x; }));
      $('pf_regimen').value = t.nama;
      $('pf_jenis').value = t.diagnosa_umum || '';
      if (!$('pf_dx').value.trim() && t.diagnosa_umum) $('pf_dx').value = t.diagnosa_umum;
      if (t.siklus_default) $('pf_siklus').value = t.siklus_default;
      if (t.interval_hari) $('pf_interval').value = t.interval_hari;
      $('pf_catatan').value = t.catatan || '';
      gambarEditor('proto');
    },
    async protoSimpan() {
      S.ed.proto.rows = urutFase(S.ed.proto.rows);
      const msg = $('pfMsg'), rows = S.ed.proto.rows, editId = S.ed.proto.editId;
      const rm = $('pf_rm').value.trim(), nama = $('pf_nama').value.trim(), regimen = $('pf_regimen').value.trim();
      if (!rm || !nama) return toast(msg, 'err', 'No RM dan nama pasien wajib diisi.');
      if (!regimen) return toast(msg, 'err', 'Pilih regimen (template) atau isi nama regimen.');
      if (!rows.length || rows.some(r => !(r.nama_obat || '').trim())) return toast(msg, 'err', 'Lengkapi nama obat pada semua baris (atau hapus baris kosong).');
      const hdr = {
        no_rm: rm, nama_pasien: nama, tanggal_lahir: $('pf_lahir').value || null, jenis_kelamin: $('pf_jk').value || null,
        diagnosa: $('pf_dx').value.trim() || null, template_id: $('pf_tpl').value || null, nama_regimen: regimen,
        dokter_nama: $('pf_dokter').value.trim() || S.nama, siklus_total: num($('pf_siklus').value), interval_hari: num($('pf_interval').value),
        catatan: $('pf_catatan').value.trim() || null
      };
      const catSiklus = ($('pf_cat_siklus') && $('pf_cat_siklus').value.trim()) || null;
      if (catSiklus && !($('pf_buatjadwal') && $('pf_buatjadwal').checked)) return toast(msg, 'warn', 'Catatan khusus siklus disimpan bersama jadwal siklus 1. Centang \"Buat jadwal siklus 1\" atau kosongkan catatannya.');
      let id = editId;
      if (editId) {
        const u = await supabase.from('pk_protokol').update(hdr).eq('id', editId);
        if (u.error) return toast(msg, 'err', esc(u.error.message));
        await supabase.from('pk_protokol_obat').delete().eq('protokol_id', editId);
      } else {
        const r = await supabase.from('pk_protokol').insert(hdr).select().single();
        if (r.error) return toast(msg, 'err', esc(r.error.message));
        id = r.data.id;
      }
      const ins = await supabase.from('pk_protokol_obat').insert(rows.map((r, i) => Object.assign(barisDb(r, i), { protokol_id: id })));
      if (ins.error) return toast(msg, 'err', esc(ins.error.message));
      // jadwal siklus 1 (opsional, hanya protokol baru)
      if (!editId && $('pf_buatjadwal') && $('pf_buatjadwal').checked) {
        const ctx = protoCtx(), tgl = $('pf_tgl').value;
        if (!tgl) return toast(msg, 'err', 'Protokol tersimpan, tetapi tanggal rencana siklus 1 kosong sehingga jadwal tidak dibuat.');
        hitungSemua(rows, ctx);
        const lengkap = ctx.bsa != null && rows.every(r => r.dosis_final != null || !r.ke_etiket);
        const jr = await supabase.from('pk_jadwal').insert({
          protokol_id: id, siklus_ke: 1, tanggal_rencana: tgl, bb: ctx.bb, tb: ctx.tb, kreatinin: ctx.kr, bsa: ctx.bsa, metode_bsa: ctx.metode, gfr: ctx.gfr,
          status: lengkap ? 'terverifikasi' : (ctx.bsa != null ? 'menunggu_verifikasi' : 'terjadwal'), catatan: catSiklus, diinput_nama: S.nama
        }).select().single();
        if (jr.error) return toast(msg, 'err', 'Protokol tersimpan, tetapi jadwal gagal dibuat: ' + esc(jr.error.message));
        const jo = await supabase.from('pk_jadwal_obat').insert(rows.map((r, i) => Object.assign(barisDb(r, i), { jadwal_id: jr.data.id, dosis_hitung: r.dosis_hitung, dosis_final: r.dosis_final, dosis_manual: !!r.dosis_manual })));
        if (jo.error) return toast(msg, 'err', 'Protokol tersimpan, tetapi dosis siklus gagal disimpan: ' + esc(jo.error.message));
      }
      PK.protoBuka(id);
    },

    // --- jadwal ---
    async jadwalBaru(protokolId) { await navigate('pk_jadwal'); await renderJadwalForm($('content'), { protokolId }); },
    jadwalBuka(id) { renderJadwalForm($('content'), { jadwalId: id }); window.scrollTo(0, 0); },
    jdFilter() {
      S.f.jdDari = $('jf_dari').value || S.f.jdDari; S.f.jdSampai = $('jf_sampai').value || S.f.jdSampai; S.f.jdQ = $('jf_q').value;
      jadwalMuatTabel();
    },
    jdStatus(k) { S.f.jdStatus = k; jadwalIsiTabel(); },
    jdPilihProtokol,
    async jdSimpan(verifikasi) {
      const J = S.jd, msg = $('jdMsg'), rows = S.ed.jd.rows;
      if (!J.p) return toast(msg, 'err', 'Pilih protokol pasien terlebih dahulu.');
      const tgl = $('jd_tgl').value, siklus = num($('jd_siklus').value);
      if (!tgl || !siklus) return toast(msg, 'err', 'Siklus ke- dan tanggal rencana wajib diisi.');
      const ctx = jdCtx();
      hitungSemua(rows, ctx);
      const lengkap = ctx.bsa != null;
      if (verifikasi) {
        if (!lengkap) return toast(msg, 'err', 'BB dan TB harus terisi sebelum diverifikasi.');
        const tanpa = rows.filter(r => r.ke_etiket && r.dosis_final == null);
        if (tanpa.length) return toast(msg, 'err', 'Dosis belum lengkap untuk: ' + esc(tanpa.map(r => r.nama_obat).join(', ')) + '.');
      }
      const lama = J.lama || {};
      const berubah = J.j && (num(lama.bb) !== ctx.bb || num(lama.tb) !== ctx.tb || num(lama.kr) !== ctx.kr);
      let status = J.j ? J.j.status : 'terjadwal';
      if (verifikasi) status = 'terverifikasi';
      else if (!lengkap) status = 'terjadwal';
      else if (!J.j || status === 'terjadwal' || (status === 'terverifikasi' && berubah)) status = 'menunggu_verifikasi';
      const hdr = {
        tanggal_rencana: tgl, bb: ctx.bb, tb: ctx.tb, kreatinin: ctx.kr, bsa: ctx.bsa, metode_bsa: ctx.metode, gfr: ctx.gfr,
        status, catatan: $('jd_cat').value.trim() || null
      };
      let id = J.j && J.j.id;
      if (id) {
        const u = await supabase.from('pk_jadwal').update(hdr).eq('id', id);
        if (u.error) return toast(msg, 'err', esc(u.error.message));
      } else {
        const ins = await supabase.from('pk_jadwal').insert(Object.assign({ protokol_id: J.p.id, siklus_ke: siklus, diinput_nama: S.nama }, hdr)).select().single();
        if (ins.error) return toast(msg, 'err', /duplicate|unique/i.test(ins.error.message) ? 'Siklus ke-' + siklus + ' untuk protokol ini sudah ada.' : esc(ins.error.message));
        id = ins.data.id;
      }
      // dosis: perbarui baris yang ada, tambah yang baru
      // (perawat tidak boleh menulis ulang dosis yang sudah diverifikasi — dijaga juga oleh trigger DB)
      if (!(S.peran === 'perawat' && status === 'terverifikasi')) {
        const payload = rows.map((r, i) => Object.assign(barisDb(r, i), { jadwal_id: id, dosis_hitung: r.dosis_hitung, dosis_final: r.dosis_final, dosis_manual: !!r.dosis_manual }));
        const lama2 = [], baru2 = [];
        rows.forEach((r, i) => (r.id ? lama2 : baru2).push(r.id ? Object.assign({ id: r.id }, payload[i]) : payload[i]));
        if (lama2.length) { const up = await supabase.from('pk_jadwal_obat').upsert(lama2); if (up.error) return toast(msg, 'err', 'Data tersimpan, tetapi dosis gagal diperbarui: ' + esc(up.error.message)); }
        if (baru2.length) { const ib = await supabase.from('pk_jadwal_obat').insert(baru2); if (ib.error) return toast(msg, 'err', 'Data tersimpan, tetapi dosis gagal disimpan: ' + esc(ib.error.message)); }
      }
      renderJadwalForm($('content'), { jadwalId: id });
      setTimeout(() => toast($('jdMsg'), 'ok', verifikasi ? 'Dosis diverifikasi.' : 'Tersimpan. Status: ' + esc((STATUS_J[status] || [status])[0]) + '.'), 400);
    },
    async jdStatusSet(st) {
      const id = S.jd && S.jd.j && S.jd.j.id; if (!id) return;
      const { error } = await supabase.from('pk_jadwal').update({ status: st }).eq('id', id);
      if (error) return toast($('jdMsg'), 'err', esc(error.message));
      renderJadwalForm($('content'), { jadwalId: id });
    },
    keEtiket(id) { S.pendingEtiket = id; navigate('entri'); },

    // --- review (sama dengan hasil cetak) ---
    reviewProto() {
      const E = S.ed.proto, msg = $('pfMsg');
      E.rows = urutFase(E.rows);
      if (!$('pf_rm').value.trim() || !$('pf_nama').value.trim()) return toast(msg, 'warn', 'Isi No RM dan nama pasien terlebih dahulu.');
      if (!E.rows.length) return toast(msg, 'warn', 'Pilih kode protokol terlebih dahulu.');
      const ctx = protoCtx();
      hitungSemua(E.rows, ctx);
      const lengkap = ctx.bsa != null && E.rows.every(r => r.dosis_final != null || !r.ke_etiket);
      const verif = !E.editId && $('pf_buatjadwal') && $('pf_buatjadwal').checked && lengkap;
      bukaReview([protoDataReview(verif ? 'terverifikasi' : 'terjadwal', verif)]);
    },
    reviewJadwal() {
      const J = S.jd, msg = $('jdMsg');
      if (!J || !J.p) return toast(msg, 'warn', 'Pilih protokol pasien terlebih dahulu.');
      // siklus yang sudah selesai: tampilkan salinan arsip yang sama persis dengan PDF
      if (J.j && J.j.status === 'selesai') return PK.pdfJadwal(J.j.id);
      bukaReview([jdDataReview(J.j ? J.j.status : 'terjadwal')]);
    },
    jdPakaiBB() { const prev = jdPrevBB(); if (!prev) return; $('jd_bb').value = fmtNum(prev.bb); jdHitung(); },
    // Preview template: halaman cetak yang SAMA dengan PDF, tetapi identitas pasien & dosis dikosongkan.
    // id diberikan -> dari daftar template; tanpa id -> dari form yang sedang dibuka (belum perlu disimpan).
    previewTemplate(id) {
      const msg = $('tplMsg');
      let nama, dx, siklus, interval, catatan, rows;
      if (id) {
        const t = S.tplList.find(x => x.id === id); if (!t) return;
        nama = t.nama; dx = t.diagnosa_umum; siklus = t.siklus_default; interval = t.interval_hari; catatan = t.catatan;
        rows = urutFase((t.obat || []).map(dariDb));
      } else {
        nama = ($('tp_nama').value || '').trim(); dx = $('tp_dx').value.trim(); siklus = $('tp_siklus').value; interval = $('tp_interval').value; catatan = $('tp_catatan').value.trim();
        rows = urutFase(S.ed.tpl.rows);
      }
      rows = rows.filter(r => (r.nama_obat || '').trim()).map(r => Object.assign({}, r, { dosis_hitung: null, dosis_final: null, dosis_manual: false }));
      if (!rows.length) return toast(msg, 'warn', 'Tambahkan minimal satu obat (dengan nama) agar preview bisa dibuat.');
      bukaReview([dReview(
        { no_rm: '', nama: '', tanggal_lahir: null, jk: null, diagnosa: dx || null },
        { nama_regimen: nama || '(nama regimen belum diisi)', dokter_nama: '', siklus_total: num(siklus), interval_hari: num(interval), catatan: catatan || null },
        { siklus_ke: '…', tanggal: null, bb: null, tb: null, kreatinin: null, bsa: null, metode_bsa: 'mosteller', gfr: null, catatan: null, diinput_nama: null, verifikasi_nama: null, verifikasi_at: null },
        rows, 'terverifikasi')]); // 'terverifikasi' hanya agar stempel DRAFT tidak muncul pada preview kosong
    },
    reviewProtoDetail() {
      const pr = S.protoDetail, rows = S.ed.proto.rows;
      if (!pr) return;
      const ctx = hitungCtx({ metode: 'mosteller' });
      hitungSemua(rows, ctx);
      bukaReview([dReview(
        { no_rm: pr.no_rm, nama: pr.nama_pasien, tanggal_lahir: pr.tanggal_lahir, jk: pr.jenis_kelamin, diagnosa: pr.diagnosa },
        { nama_regimen: pr.nama_regimen, dokter_nama: pr.dokter_nama, siklus_total: pr.siklus_total, interval_hari: pr.interval_hari, catatan: pr.catatan },
        { siklus_ke: '…', tanggal: localDateKey(new Date()), bb: null, tb: null, kreatinin: null, bsa: null, metode_bsa: 'mosteller', gfr: null, catatan: null, diinput_nama: S.nama },
        rows, 'terjadwal')]);
    },

    // --- PDF & arsip ---
    pdfJadwal(id) { window.open('print/protokol.html?jadwal=' + encodeURIComponent(id), '_blank'); },
    pdfProtokol(id) { window.open('print/protokol.html?protokol=' + encodeURIComponent(id), '_blank'); },
    arFilter(muatUlang) {
      S.f.arDari = $('ar_dari').value || S.f.arDari; S.f.arSampai = $('ar_sampai').value || S.f.arSampai; S.f.arQ = $('ar_q').value;
      if (muatUlang) arMuat(); else arIsi();
    },
    arStatus(k) { S.f.arStatus = k; arIsi(); },
    arPilih(id, on) { if (on) S.arSel.add(id); else S.arSel.delete(id); arHitungPilih(); },
    arPilihSemua(on) { arTampil().forEach(r => { if (on) S.arSel.add(r.id); else S.arSel.delete(r.id); }); arIsi(); },
    arPdf() {
      const ids = Array.from(S.arSel);
      if (!ids.length) return toast($('pkMsg'), 'warn', 'Centang siklus yang akan dicetak terlebih dahulu.');
      if (ids.length > ARSIP_MAKS_PDF) return toast($('pkMsg'), 'warn', 'Maksimal ' + ARSIP_MAKS_PDF + ' siklus per PDF. Kurangi pilihan Anda.');
      // urut: pasien lalu siklus, supaya halaman PDF rapi
      const info = id => S.arRows.find(r => r.id === id) || {};
      ids.sort((a, b) => { const x = info(a), y = info(b); return norm((x.pk_protokol || {}).nama_pasien).localeCompare(norm((y.pk_protokol || {}).nama_pasien)) || (x.siklus_ke || 0) - (y.siklus_ke || 0); });
      window.open('print/protokol.html?jadwal=' + encodeURIComponent(ids.join(',')), '_blank');
    },

    // --- entri etiket ---
    entriMuat,
    entriTarik() { const id = $('pe_sel') && $('pe_sel').value; if (!id) return toast($('entriMsg'), 'warn', 'Pilih pasien/siklus yang akan ditarik.'); isiEntri(id); },

    // --- peran ---
    async peranSimpan(i) {
      const u = (S.users || [])[i]; if (!u) return;
      const peran = $('pr_p_' + i).value, nama = $('pr_n_' + i).value.trim() || null;
      const msg = $('prMsg');
      const r = peran
        ? await supabase.from('pk_profil').upsert({ user_id: u.user_id, peran, nama_tampil: nama })
        : await supabase.from('pk_profil').delete().eq('user_id', u.user_id);
      toast(msg, r.error ? 'err' : 'ok', r.error ? esc(r.error.message) : 'Peran ' + esc(displayUsername(u.email)) + ' disimpan.');
    },

    _test: { hitungSemua, hitungCtx, bsaRumus, fmtNum, num, fmtDurasi, rumusTeks, pelarutTeks }
  };

  /* ============================================================
     PENDAFTARAN: halaman + pembungkus (tidak mengubah fungsi lama)
     ============================================================ */
  PAGES.pk_protokol = { title: 'Protokol Kemoterapi', sub: 'Daftar pasien kemoterapi; obat & dosis otomatis dari Template Regimen', render: renderProtokolList };
  PAGES.pk_jadwal = { title: 'Jadwal Kemoterapi', sub: 'Jadwal siklus, data objektif (BB/TB/kreatinin), dan verifikasi dosis', render: renderJadwalList };
  PAGES.pk_template = { title: 'Template Regimen', sub: 'Tempat input semua detail regimen: premedikasi, obat kemo, postmedikasi, dosis, pelarut, cara pemberian', render: renderTemplateList };
  PAGES.pk_arsip = { title: 'Arsip Protokol', sub: 'Siklus kemoterapi yang sudah dijalankan; PDF dapat dibuat kapan saja', render: renderArsip };
  PAGES.pk_peran = { title: 'Peran Pengguna', sub: 'Atur dokter / perawat / farmasi (khusus admin)', render: renderPeran };

  const entriAsli = PAGES.entri.render;
  PAGES.entri.render = async function (content) {
    await entriAsli(content);
    try { await pasangKartuEntri(content); } catch (e) { console.error('[protokol] kartu entri:', e); }
  };

  const showAppAsli = window.showApp;
  window.showApp = async function () {
    await showAppAsli.apply(this, arguments);
    await mulai();
  };

  // Bila sesi sudah terbuka sebelum berkas ini selesai dimuat
  if (typeof CURRENT_USER !== 'undefined' && CURRENT_USER && $('appShell') && !$('appShell').classList.contains('hidden')) mulai();
})();
