/* ============================================================
   NAVIGASI (sidebar) per peran — js/navigasi.js
   * Menu dikelompokkan: Protokol Kemo · Serah Terima · Etiket · TPN · Sistem
   * Isi & urutan menu mengikuti peran (dokter / perawat / farmasi / admin)
   * Badge angka "perlu tindakan" per menu (diperbarui tiap 60 detik & setelah pindah halaman)
   * Halaman awal setelah login mengikuti peran
   * Sidebar dapat digeser (HP) dan diciutkan (desktop)
   Dimuat SETELAH protokol.js (peran dibaca dari PK.peran()); menunggu event 'pk:siap'.
   Menu halaman Etiket tidak diubah isinya, hanya dikelompokkan.
   ============================================================ */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);

  const MENU = {
    pk_protokol: ['📝', 'Protokol Kemoterapi'], pk_jadwal: ['🗓️', 'Jadwal Kemoterapi'], pk_template: ['🧬', 'Template Regimen'], pk_arsip: ['🗂️', 'Arsip Protokol'],
    od_order: ['📨', 'Order Dispensing'], serah_terima: ['📲', 'Serah Terima Online'], riwayat_serah_terima: ['🕘', 'Riwayat Serah Terima'],
    dashboard: ['📋', 'Daftar Etiket'], entri: ['➕', 'Entri Data Baru'], pasien: ['🧑‍🤝‍🧑', 'Daftar Pasien'], obat: ['💊', 'Database Obat'], pelarut: ['🧪', 'Database Pelarut'], kalkulator: ['🧮', 'Kalkulator'],
    tpn_dashboard: ['📋', 'Daftar Etiket TPN'], tpn_entri: ['➕', 'Entri TPN Baru'], tpn_pasien: ['🧑‍🤝‍🧑', 'Daftar Pasien TPN'], tpn_sediaan: ['💧', 'Database Sediaan TPN'],
    pengaturan: ['⚙️', 'Pengaturan'], pk_peran: ['🔑', 'Peran Pengguna']
  };
  const GRUP = {
    protokol: 'Protokol Kemo', serah: 'Serah Terima', etiket: 'Etiket', tpn: 'TPN', sistem: 'Sistem'
  };
  const ETIKET = ['dashboard', 'entri', 'pasien', 'obat', 'pelarut', 'kalkulator'];
  const TPN = ['tpn_dashboard', 'tpn_entri', 'tpn_pasien', 'tpn_sediaan'];
  const PK_SEMUA = ['pk_protokol', 'pk_jadwal', 'pk_template', 'pk_arsip'];
  // urutan grup & isi menu tiap peran
  const RANCANGAN = {
    dokter: [['protokol', ['pk_protokol', 'pk_jadwal', 'pk_template', 'pk_arsip']]],
    perawat: [['protokol', ['pk_jadwal', 'pk_protokol', 'pk_arsip']], ['serah', ['od_order', 'riwayat_serah_terima']]],
    farmasi: [['etiket', ETIKET], ['serah', ['serah_terima', 'riwayat_serah_terima']], ['protokol', ['pk_jadwal', 'pk_protokol', 'pk_template', 'pk_arsip']], ['tpn', TPN], ['sistem', ['pengaturan']]],
    admin: [['protokol', PK_SEMUA], ['serah', ['od_order', 'serah_terima', 'riwayat_serah_terima']], ['etiket', ETIKET], ['tpn', TPN], ['sistem', ['pengaturan', 'pk_peran']]]
  };
  const LANDING = { dokter: 'pk_jadwal', perawat: 'od_order', farmasi: 'serah_terima', admin: null };
  const NAMA_PERAN = { dokter: 'Dokter', perawat: 'Perawat', farmasi: 'Farmasi', admin: 'Admin' };

  const peran = () => (window.PK && typeof PK.peran === 'function' && PK.peran()) || 'farmasi';

  function bangunMenu() {
    const nav = document.querySelector('#sidebar .nav');
    if (!nav) return;
    const p = peran(), rancangan = RANCANGAN[p] || RANCANGAN.farmasi;
    nav.innerHTML = rancangan.map(([g, routes]) =>
      '<div class="nav-section-label">' + GRUP[g] + '</div>' +
      routes.filter(r => MENU[r] && PAGES[r]).map(r =>
        '<a class="nav-item" data-route="' + r + '" onclick="navigate(\'' + r + '\')" title="' + MENU[r][1] + '"><span class="ic">' + MENU[r][0] + '</span><span class="label">' + MENU[r][1] + '</span><span class="nav-badge" hidden></span></a>').join('')
    ).join('');
    nav.querySelectorAll('.nav-item').forEach(el => el.classList.toggle('active', el.getAttribute('data-route') === (typeof CURRENT_ROUTE !== 'undefined' ? CURRENT_ROUTE : '')));
    // label peran di bawah nama pengguna
    const em = $('sbUserEmail');
    if (em) {
      let chip = $('sbPeran');
      if (!chip) { chip = document.createElement('span'); chip.id = 'sbPeran'; chip.className = 'role-chip'; em.insertAdjacentElement('afterend', chip); }
      chip.textContent = NAMA_PERAN[p] || p;
      chip.className = 'role-chip r-' + p;
    }
  }

  /* ---------------- badge "perlu tindakan" ---------------- */
  const cacheBadge = {};
  function tampilBadge() {
    document.querySelectorAll('#sidebar .nav-item').forEach(el => {
      const b = el.querySelector('.nav-badge'); if (!b) return;
      const n = cacheBadge[el.getAttribute('data-route')];
      if (n > 0) { b.textContent = n > 99 ? '99+' : n; b.hidden = false; b.title = n + ' perlu tindakan'; } else { b.hidden = true; }
    });
  }
  async function segarBadge() {
    const p = peran(), hari = localDateKey(new Date());
    const hitung = (q, key) => q.then(r => { if (!r.error) cacheBadge[key] = r.count || 0; else delete cacheBadge[key]; }, () => { delete cacheBadge[key]; });
    const job = [];
    const jml = () => supabase.from('pk_jadwal').select('id', { count: 'exact', head: true });
    if (p === 'dokter' || p === 'admin') job.push(hitung(jml().eq('status', 'menunggu_verifikasi'), 'pk_jadwal'));
    else if (p === 'perawat') job.push(hitung(jml().eq('status', 'terjadwal'), 'pk_jadwal'));
    else if (p === 'farmasi') job.push(hitung(jml().eq('status', 'terverifikasi').eq('tanggal_rencana', hari), 'pk_jadwal'));
    if (p === 'perawat' || p === 'admin' || p === 'farmasi') {
      job.push((async () => {
        const od = await supabase.from('order_dispensing').select('etiket_id').eq('tanggal', hari).eq('status', 'diorder');
        if (od.error) { delete cacheBadge.od_order; delete cacheBadge.serah_terima; return; }
        const ordered = new Set((od.data || []).map(o => String(o.etiket_id)));
        if (p !== 'farmasi') {
          const et = (CACHE.etiket || []).filter(r => localDateKey(r.tanggal_dibuat) === hari);
          cacheBadge.od_order = et.filter(r => !ordered.has(String(r.id))).length;
        }
        if (p !== 'perawat') {
          const dr = await supabase.from('serah_terima_dokumen').select('serah_terima_item(etiket_id)').eq('tanggal', hari).neq('status', 'dibatalkan');
          const sudah = new Set();
          (dr.data || []).forEach(d => (d.serah_terima_item || []).forEach(i => sudah.add(String(i.etiket_id))));
          cacheBadge.serah_terima = Array.from(ordered).filter(id => !sudah.has(id)).length;
        }
      })().catch(() => {}));
    }
    await Promise.all(job);
    tampilBadge();
  }
  let timerBadge = null;
  function mulaiBadge() {
    segarBadge();
    clearInterval(timerBadge);
    timerBadge = setInterval(() => { if (!document.hidden) segarBadge(); }, 60000);
  }

  /* ---------------- sidebar: ciut (desktop) / geser (HP) ---------------- */
  const mobile = () => window.matchMedia('(max-width: 820px)').matches;
  window.toggleSidebar = function () {
    const sb = $('sidebar'); if (!sb) return;
    if (mobile()) { sb.classList.toggle('open'); const bd = $('sbBackdrop'); if (bd) bd.classList.toggle('show', sb.classList.contains('open')); }
    else sb.classList.toggle('collapsed');
  };
  function tutupMobile() { const sb = $('sidebar'); if (sb) sb.classList.remove('open'); const bd = $('sbBackdrop'); if (bd) bd.classList.remove('show'); }
  function pasangKerangka() {
    if (!$('sbBackdrop') && $('appShell')) {
      const bd = document.createElement('div'); bd.id = 'sbBackdrop'; bd.className = 'sb-backdrop'; bd.onclick = tutupMobile; $('appShell').appendChild(bd);
    }
    const tb = document.querySelector('.topbar');
    if (tb && !$('menuBtn')) {
      const b = document.createElement('button'); b.id = 'menuBtn'; b.className = 'menu-btn'; b.type = 'button'; b.setAttribute('aria-label', 'Menu'); b.textContent = '☰'; b.onclick = window.toggleSidebar;
      tb.insertBefore(b, tb.firstChild);
    }
  }

  // pindah halaman: tutup menu HP & segarkan badge (navigate dibungkus; fungsi asli tetap dipanggil)
  const navigateAsli = window.navigate;
  let tundaBadge = null;
  window.navigate = async function () {
    tutupMobile();
    const r = await navigateAsli.apply(this, arguments);
    clearTimeout(tundaBadge); tundaBadge = setTimeout(segarBadge, 400);
    return r;
  };

  /* ---------------- boot: menunggu peran selesai dibaca oleh protokol.js ---------------- */
  document.addEventListener('pk:siap', async () => {
    pasangKerangka();
    bangunMenu();
    mulaiBadge();
    const tujuan = LANDING[peran()];
    if (tujuan && typeof CURRENT_ROUTE !== 'undefined' && CURRENT_ROUTE === 'dashboard' && PAGES[tujuan]) await window.navigate(tujuan);
  });
})();
