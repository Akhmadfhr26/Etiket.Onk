-- ============================================================
-- MODUL PROTOKOL KEMOTERAPI (tambahan, TERPISAH dari skema lama)
--
--   Dokter  : membuat/mengubah protokol, template regimen, memverifikasi dosis
--   Perawat : menjadwalkan kemoterapi + mengisi BB, TB, serum kreatinin
--   Farmasi : hanya melihat protokol/jadwal, lalu menarik dosis & pelarut
--             ke Entri Data Baru (etiket)
--   Admin   : mengatur peran pengguna + semua hak dokter
--
-- Skrip ini:
--   * HANYA membuat objek baru berawalan  pk_  (tidak menyentuh tabel lama:
--     pasien, etiket, obat, pelarut, dll. dan tidak mengubah RLS lama).
--   * Aman dijalankan berulang (idempotent).
--   * Jalankan di: Supabase Dashboard > SQL Editor > New query.
--     Jalankan SETELAH schema.sql.
--
-- Pengguna tanpa baris di pk_profil dianggap "farmasi" (hanya-lihat), jadi
-- akun lama tetap aman dan tidak bisa mengubah protokol.
-- ============================================================

-- 1) PROFIL / PERAN PENGGUNA
create table if not exists pk_profil (
  user_id     uuid primary key references auth.users(id) on delete cascade,
  peran       text not null check (peran in ('dokter','perawat','farmasi','admin')),
  nama_tampil text,
  created_at  timestamptz not null default now()
);

create or replace function pk_peran() returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select peran from pk_profil where user_id = auth.uid()), 'farmasi');
$$;

-- Daftar akun (email) untuk halaman admin "Peran Pengguna". Hanya admin.
create or replace function pk_daftar_pengguna()
returns table (user_id uuid, email text, peran text, nama_tampil text)
language plpgsql stable security definer set search_path = public, auth as $$
begin
  if pk_peran() <> 'admin' then
    raise exception 'Hanya admin yang boleh melihat daftar pengguna';
  end if;
  return query
    select u.id, u.email::text, p.peran, p.nama_tampil
      from auth.users u left join pk_profil p on p.user_id = u.id
     order by u.email;
end $$;

revoke all on function pk_peran() from public, anon;
revoke all on function pk_daftar_pengguna() from public, anon;
grant execute on function pk_peran() to authenticated;
grant execute on function pk_daftar_pengguna() to authenticated;

-- 2) TEMPLATE REGIMEN (master)
create table if not exists pk_template (
  id             uuid primary key default gen_random_uuid(),
  nama           text not null unique,
  diagnosa_umum  text,
  siklus_default int,
  interval_hari  int,
  catatan        text,            -- premedikasi, hidrasi, obat pulang, referensi (teks bebas)
  aktif          boolean not null default true,
  dibuat_oleh    uuid default auth.uid(),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

-- Baris obat. Bentuk kolomnya sama di template, protokol, dan jadwal.
--   basis : mg_m2 (x BSA) | mg_kg (x BB) | mg_tetap | auc (Calvert) | persen_obat (% dari dosis obat lain)
--   hari  : "1"  "1-3"  "1,2"  (format yang sama dengan kolom Hari Ke- di Entri etiket)
create table if not exists pk_template_obat (
  id           uuid primary key default gen_random_uuid(),
  template_id  uuid not null references pk_template(id) on delete cascade,
  urutan       int not null default 0,
  hari         text not null default '1',
  jenis        text not null default 'kemo'
               check (jenis in ('kemo','suportif','premedikasi','postmedikasi','hidrasi','obat_pulang')),
  nama_obat    text not null,
  basis        text not null default 'mg_m2'
               check (basis in ('mg_m2','mg_kg','mg_tetap','auc','persen_obat')),
  nilai        numeric,
  ref_obat     text,              -- dipakai bila basis = persen_obat
  pelarut      text,
  volume_ml    numeric,
  durasi_menit int,
  cara         text,
  ke_etiket    boolean not null default true,
  catatan      text
);
create index if not exists idx_pk_template_obat_tpl on pk_template_obat (template_id);

-- 3) PROTOKOL PASIEN (ditulis dokter)
create table if not exists pk_protokol (
  id             uuid primary key default gen_random_uuid(),
  no_rm          text not null,
  nama_pasien    text not null,
  tanggal_lahir  date,
  jenis_kelamin  text check (jenis_kelamin in ('L','P')),
  diagnosa       text,
  template_id    uuid references pk_template(id) on delete set null,
  nama_regimen   text not null,
  dokter_id      uuid default auth.uid(),
  dokter_nama    text,
  siklus_total   int,
  interval_hari  int,
  catatan        text,
  status         text not null default 'aktif' check (status in ('aktif','selesai','dibatalkan')),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index if not exists idx_pk_protokol_rm on pk_protokol (no_rm);

create table if not exists pk_protokol_obat (
  id           uuid primary key default gen_random_uuid(),
  protokol_id  uuid not null references pk_protokol(id) on delete cascade,
  urutan       int not null default 0,
  hari         text not null default '1',
  jenis        text not null default 'kemo'
               check (jenis in ('kemo','suportif','premedikasi','postmedikasi','hidrasi','obat_pulang')),
  nama_obat    text not null,
  basis        text not null default 'mg_m2'
               check (basis in ('mg_m2','mg_kg','mg_tetap','auc','persen_obat')),
  nilai        numeric,
  ref_obat     text,
  pelarut      text,
  volume_ml    numeric,
  durasi_menit int,
  cara         text,
  ke_etiket    boolean not null default true,
  catatan      text
);
create index if not exists idx_pk_protokol_obat_p on pk_protokol_obat (protokol_id);

-- 4) JADWAL / SIKLUS (perawat) + data objektif
create table if not exists pk_jadwal (
  id               uuid primary key default gen_random_uuid(),
  protokol_id      uuid not null references pk_protokol(id) on delete cascade,
  siklus_ke        int not null,
  tanggal_rencana  date not null,
  bb               numeric,          -- kg
  tb               numeric,          -- cm
  kreatinin        numeric,          -- serum kreatinin, mg/dL
  bsa              numeric,          -- m2
  metode_bsa       text not null default 'mosteller',
  gfr              numeric,          -- mL/menit (Cockcroft-Gault), diisi aplikasi
  status           text not null default 'terjadwal'
                   check (status in ('terjadwal','menunggu_verifikasi','terverifikasi','selesai','dibatalkan')),
  catatan          text,
  diinput_oleh     uuid default auth.uid(),
  diinput_nama     text,
  verifikasi_oleh  uuid,
  verifikasi_nama  text,
  verifikasi_at    timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (protokol_id, siklus_ke)
);
create index if not exists idx_pk_jadwal_tgl on pk_jadwal (tanggal_rencana);

-- Dosis hasil hitung per siklus (salinan baris protokol + dosis).
create table if not exists pk_jadwal_obat (
  id            uuid primary key default gen_random_uuid(),
  jadwal_id     uuid not null references pk_jadwal(id) on delete cascade,
  urutan        int not null default 0,
  hari          text not null default '1',
  jenis         text not null default 'kemo',
  nama_obat     text not null,
  basis         text not null default 'mg_m2',
  nilai         numeric,
  ref_obat      text,
  pelarut       text,
  volume_ml     numeric,
  durasi_menit  int,
  cara          text,
  ke_etiket     boolean not null default true,
  catatan       text,
  dosis_hitung  numeric,             -- hasil rumus (tanpa pembulatan, maks 2 desimal)
  dosis_final   numeric,             -- yang dipakai (= hitung, atau diedit dokter)
  dosis_manual  boolean not null default false
);
create index if not exists idx_pk_jadwal_obat_j on pk_jadwal_obat (jadwal_id);

-- 5) TRIGGER PENGAMAN
-- a) hanya dokter/admin yang boleh menandai "terverifikasi"; cap waktu otomatis.
create or replace function pk_jadwal_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.updated_at := now();
  if new.status = 'terverifikasi'
     and (tg_op = 'INSERT' or old.status is distinct from 'terverifikasi') then
    if pk_peran() not in ('dokter','admin') then
      raise exception 'Hanya dokter yang boleh memverifikasi dosis';
    end if;
    new.verifikasi_oleh := auth.uid();
    new.verifikasi_at   := now();
    new.verifikasi_nama := (select nama_tampil from pk_profil where user_id = auth.uid());
  end if;
  return new;
end $$;
drop trigger if exists trg_pk_jadwal_guard on pk_jadwal;
create trigger trg_pk_jadwal_guard before insert or update on pk_jadwal
  for each row execute function pk_jadwal_guard();

-- b) perawat tidak boleh mengubah dosis siklus yang sudah diverifikasi/selesai.
create or replace function pk_jadwal_obat_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_jadwal uuid; v_status text;
begin
  v_jadwal := case when tg_op = 'DELETE' then old.jadwal_id else new.jadwal_id end;
  select status into v_status from pk_jadwal where id = v_jadwal;
  if pk_peran() = 'perawat' and v_status in ('terverifikasi','selesai') then
    raise exception 'Dosis sudah diverifikasi dokter; perubahan hanya oleh dokter';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
drop trigger if exists trg_pk_jadwal_obat_guard on pk_jadwal_obat;
create trigger trg_pk_jadwal_obat_guard before insert or update or delete on pk_jadwal_obat
  for each row execute function pk_jadwal_obat_guard();

create or replace function pk_touch() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;
drop trigger if exists trg_pk_protokol_touch on pk_protokol;
create trigger trg_pk_protokol_touch before update on pk_protokol for each row execute function pk_touch();
drop trigger if exists trg_pk_template_touch on pk_template;
create trigger trg_pk_template_touch before update on pk_template for each row execute function pk_touch();

-- 6) ROW LEVEL SECURITY (semua tabel baru; tabel lama tidak disentuh)
alter table pk_profil        enable row level security;
alter table pk_template      enable row level security;
alter table pk_template_obat enable row level security;
alter table pk_protokol      enable row level security;
alter table pk_protokol_obat enable row level security;
alter table pk_jadwal        enable row level security;
alter table pk_jadwal_obat   enable row level security;

-- Baca: semua pengguna yang login. Tulis: sesuai peran.
do $$
declare t text;
begin
  foreach t in array array['pk_profil','pk_template','pk_template_obat','pk_protokol','pk_protokol_obat','pk_jadwal','pk_jadwal_obat'] loop
    execute format('drop policy if exists "%s_baca" on %I', t, t);
    execute format('create policy "%s_baca" on %I for select to authenticated using (true)', t, t);
  end loop;
end $$;

-- profil: hanya admin
drop policy if exists "pk_profil_tulis" on pk_profil;
create policy "pk_profil_tulis" on pk_profil for all to authenticated
  using (pk_peran() = 'admin') with check (pk_peran() = 'admin');

-- template & protokol: dokter / admin
do $$
declare t text;
begin
  foreach t in array array['pk_template','pk_template_obat','pk_protokol','pk_protokol_obat'] loop
    execute format('drop policy if exists "%s_tulis" on %I', t, t);
    execute format('create policy "%s_tulis" on %I for all to authenticated using (pk_peran() in (''dokter'',''admin'')) with check (pk_peran() in (''dokter'',''admin''))', t, t);
  end loop;
end $$;

-- jadwal & dosis siklus: perawat / dokter / admin (trigger di atas menjaga hal yang lebih halus)
do $$
declare t text;
begin
  foreach t in array array['pk_jadwal','pk_jadwal_obat'] loop
    execute format('drop policy if exists "%s_tulis" on %I', t, t);
    execute format('create policy "%s_tulis" on %I for all to authenticated using (pk_peran() in (''perawat'',''dokter'',''admin'')) with check (pk_peran() in (''perawat'',''dokter'',''admin''))', t, t);
  end loop;
end $$;

-- ============================================================
-- 7) CONTOH TEMPLATE (dari lembar protokol RSUD A.M. Parikesit).
--    Nilai ini CONTOH: dokter/admin wajib memeriksa & menyesuaikannya di menu
--    "Template Regimen". Nama obat disamakan dengan Database Obat aplikasi
--    (Etoposid, Karboplatin, Oksaliplatin, Calcium Folinat, dst.).
--    Hanya dibuat bila nama template belum ada.
-- ============================================================
do $$
declare v_id uuid;
begin
  -- ICE
  if not exists (select 1 from pk_template where nama = 'ICE') then
    insert into pk_template (nama, diagnosa_umum, catatan)
    values ('ICE', null,
      E'Ifosfamid + Carboplatin + Etoposide. Dosis ifosfamid pada lembar asal sempat dikoreksi (5000 -> 2000 mg/m2): periksa.\n'
      E'H1: Tiamin 100 mg/8 jam; Hidrasi NaCl 500 mL 60 tpm; Granisetron 3 mg iv/24 jam; Difenhidramin 10 mg iv; Dexamethasone 10 mg iv; Rehidrasi NaCl 30 tpm.\n'
      E'H2: Tiamin 100 mg/8 jam; Hidrasi NaCl 500 mL 60 tpm; Granisetron 3 mg/8 jam iv; Omeprazole 40 mg/12 jam; Difenhidramin 20 mg/12 jam; Dexamethasone 10 mg iv. Flush NaCl 100 mL antar obat. Total cairan 2500 mL/24 jam.\n'
      E'H3: Tiamin 100 mg/8 jam; Hidrasi NaCl 500 mL 60 tpm; Granisetron 3 mg/8 jam iv; Difenhidramin 20 mg/12 jam; Dexamethasone 5 mg iv. Total cairan 2500 mL/24 jam.\n'
      E'Obat pulang: Ondansetron tab 8 mg/8 jam p.o 5 hari; Metaneuron tab/8 jam p.o 5 hari.')
    returning id into v_id;
    insert into pk_template_obat (template_id, urutan, hari, jenis, nama_obat, basis, nilai, ref_obat, pelarut, volume_ml, durasi_menit, cara, ke_etiket, catatan) values
      (v_id, 1, '1-3', 'kemo',     'Etoposid',    'mg_m2', 100,  null,       'NaCl 0,9%', 500,  60,   'Drip',   true, 'H1 lembar: 30-60 menit'),
      (v_id, 2, '2',   'kemo',     'Karboplatin', 'mg_m2', 300,  null,       'D5%',       500,  60,   'Drip',   true, 'AUC 5 (lembar memakai 300 mg/m2)'),
      (v_id, 3, '2',   'suportif', 'Mesna',       'persen_obat', 25,  'Ifosfamid', 'NaCl 0,9%', 100,  null, 'Bolus',  true, '25% dosis ifosfamid, bolus sebelum ifosfamid'),
      (v_id, 4, '2',   'kemo',     'Ifosfamid',   'mg_m2', 2000, null,       'NaCl 0,9%', 1000, 1440, 'Drip',   true, 'Drip 24 jam'),
      (v_id, 5, '2',   'suportif', 'Mesna',       'persen_obat', 100, 'Ifosfamid', 'NaCl 0,9%', 1000, 1440, 'Drip',   true, '100% dosis ifosfamid, bersama ifosfamid 24 jam'),
      (v_id, 6, '3',   'suportif', 'Mesna',       'persen_obat', 50,  'Ifosfamid', 'NaCl 0,9%', 1000, 720,  'Drip',   true, '50% dosis ifosfamid, drip 12 jam');
  end if;

  -- FOLFOX-4
  if not exists (select 1 from pk_template where nama = 'FOLFOX-4') then
    insert into pk_template (nama, diagnosa_umum, siklus_default, interval_hari, catatan)
    values ('FOLFOX-4', 'Kanker kolorektal', 12, 14,
      E'Induksi sebelum long course radioterapi. Oksaliplatin hanya hari 1. Leukovorin bersamaan dengan oksaliplatin (konektor Y) pada hari 1.\n'
      E'Hari 1: Hidrasi NaCl 500 mL habis 1 jam; Difenhidramin 20 mg; Ondansetron 8 mg/8 jam; Dexamethason 10 mg; Flush NaCl 50 mL sebelum 5-FU.\n'
      E'Hari 2: Hidrasi NaCl 500 mL habis 1 jam; Difenhidramin 10 mg; Ondansetron 8 mg/8 jam; Dexamethason 10 mg; Flush NaCl 50 mL; Rehidrasi NaCl 2000 mL dalam 12 jam setelah semua obat selesai.\n'
      E'Obat pulang: Ondansetron 8 mg/8 jam (3 hari); Mecobalamin 500 mcg/8 jam.')
    returning id into v_id;
    insert into pk_template_obat (template_id, urutan, hari, jenis, nama_obat, basis, nilai, pelarut, volume_ml, durasi_menit, cara, ke_etiket, catatan) values
      (v_id, 1, '1',   'kemo',     'Oksaliplatin',   'mg_m2', 85,  'D5%',       500, 120,  'Drip',  true, null),
      (v_id, 2, '1,2', 'suportif', 'Calcium Folinat','mg_m2', 200, 'D5%',       250, 120,  'Drip',  true, 'Leukovorin'),
      (v_id, 3, '1,2', 'kemo',     'Fluorouracil',   'mg_m2', 400, 'NaCl 0,9%', 100, 15,   'Bolus', true, 'Bolus'),
      (v_id, 4, '1,2', 'kemo',     'Fluorouracil',   'mg_m2', 600, 'NaCl 0,9%', 500, 1320, 'Drip',  true, 'Dilanjutkan drip 22 jam');
  end if;

  -- FEC (Cyclophosphamide + Epirubicin + 5-FU)
  if not exists (select 1 from pk_template where nama = 'FEC') then
    insert into pk_template (nama, diagnosa_umum, catatan)
    values ('FEC', 'Kanker payudara',
      E'Premedikasi 15 menit sebelum kemoterapi: Difenhidramin 10 mg, Dexamethasone 5 mg, Omeprazole 40 mg, Granisetron 3 mg (inj). Postmedikasi 15 menit setelah kemoterapi: obat yang sama.\n'
      E'Perhatikan: KU, keluhan, TTV, reaksi alergi, ekstravasasi. Setiap pergantian regimen/obat WAJIB flush NaCl 100 cc.')
    returning id into v_id;
    insert into pk_template_obat (template_id, urutan, hari, jenis, nama_obat, basis, nilai, pelarut, volume_ml, durasi_menit, cara, ke_etiket) values
      (v_id, 1, '1', 'kemo', 'Siklofosfamid', 'mg_m2', 500, 'NaCl 0,9%', 500, 60, 'Drip', true),
      (v_id, 2, '1', 'kemo', 'Epirubicin',    'mg_m2', 50,  'NaCl 0,9%', 250, 60, 'Drip', true),
      (v_id, 3, '1', 'kemo', 'Fluorouracil',  'mg_m2', 500, 'NaCl 0,9%', 500, 60, 'Drip', true);
  end if;
end $$;

-- ============================================================
-- LANGKAH SETELAH MENJALANKAN SKRIP INI
-- 1) Jadikan satu akun sebagai admin (ganti username-nya), lalu jalankan:
--
--    insert into pk_profil (user_id, peran, nama_tampil)
--    select id, 'admin', 'Admin' from auth.users
--     where email = 'depo@etiketkemo.local'
--    on conflict (user_id) do update set peran = 'admin';
--
-- 2) Buat akun dokter & perawat di Supabase > Authentication > Users
--    (username@etiketkemo.local), lalu atur perannya di menu aplikasi
--    "Peran Pengguna" (khusus admin).
-- ============================================================
