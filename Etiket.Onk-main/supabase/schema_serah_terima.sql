-- ============================================================
-- SERAH TERIMA ONLINE (khusus KEMO) — perawat menerima lewat link, tanpa login
-- Alur: 1 dokumen/link per TANGGAL.
--   Dispensing (Farmasi) -> Serahkan (Farmasi) -> Diterima (perawat)  ATAU  Dikembalikan (perawat)
--   Dikembalikan -> Farmasi "Dispensing ulang" -> Serahkan lagi.
--   Perawat HANYA melihat item yang sudah diserahkan (diserahkan_at terisi).
-- Skrip ini aman dijalankan ulang di atas versi lama.
-- Jalankan di: Supabase Dashboard > SQL Editor > New query
-- Aman dijalankan berulang kali (idempotent). Jalankan SETELAH schema.sql.
--
-- Keamanan:
--  * Kedua tabel hanya bisa diakses role "authenticated" (petugas farmasi).
--  * Role "anon" TIDAK punya akses tabel sama sekali. Perawat hanya bisa memanggil
--    dua fungsi (get_serah_terima & terima_serah_terima) yang menuntut token link.
--  * Token = 2 UUID acak digabung (64 karakter hex, ~240 bit) -> tidak bisa ditebak.
-- ============================================================

-- 1) DOKUMEN serah terima (1 dokumen = 1 link)
create table if not exists serah_terima_dokumen (
  id              uuid primary key default gen_random_uuid(),
  token           text not null unique
                  default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  tanggal         date not null,
  status          text not null default 'aktif' check (status in ('aktif','selesai','dibatalkan')),
  dibuat_oleh     text,
  dibuat_at       timestamptz not null default now(),
  kedaluwarsa_at  timestamptz,           -- null = tidak kedaluwarsa
  ditutup_at      timestamptz,
  catatan         text
);

-- 2) ITEM (snapshot data saat didaftarkan; tidak ikut berubah bila etiket diedit/dihapus)
create table if not exists serah_terima_item (
  id            uuid primary key default gen_random_uuid(),
  dokumen_id    uuid not null references serah_terima_dokumen(id) on delete cascade,
  etiket_id     text,                    -- hanya referensi, tanpa FK
  urutan        integer not null default 0,
  snapshot      jsonb not null,          -- {pasien,no_rm,ruang,obat,hari_ke,pelarut,bud}
  diterima_at   timestamptz,
  diterima_oleh text
);
create index if not exists idx_st_item_dokumen on serah_terima_item (dokumen_id, urutan);
create index if not exists idx_st_dok_dibuat   on serah_terima_dokumen (dibuat_at desc);

-- 2b) PENYERAHAN oleh Farmasi: item baru terlihat perawat setelah diserahkan
alter table serah_terima_item add column if not exists diserahkan_at   timestamptz;
alter table serah_terima_item add column if not exists diserahkan_oleh text;
-- DISPENSING (disiapkan & dicek Farmasi, belum terlihat perawat)
alter table serah_terima_item add column if not exists dispensing_at    timestamptz;
alter table serah_terima_item add column if not exists dispensing_oleh  text;
-- PENGEMBALIAN oleh perawat (sediaan tidak sesuai)
alter table serah_terima_item add column if not exists dikembalikan_at    timestamptz;
alter table serah_terima_item add column if not exists dikembalikan_oleh   text;
alter table serah_terima_item add column if not exists alasan_kembali      text;
alter table serah_terima_item add column if not exists catatan_kembali     text;

-- Riwayat aksi (audit): dispensing, serah, kembali, dispensing_ulang, tarik, batal_dispensing
create table if not exists serah_terima_log (
  id          bigint generated always as identity primary key,
  dokumen_id  uuid not null references serah_terima_dokumen(id) on delete cascade,
  item_id     uuid,                    -- tanpa FK (baris item bisa dihapus)
  etiket_id   text,
  aksi        text not null,
  oleh        text,
  alasan      text,
  catatan     text,
  waktu       timestamptz not null default now(),
  snapshot    jsonb
);
create index if not exists idx_st_log_dok on serah_terima_log (dokumen_id, waktu desc);
-- dokumen versi lama (belum mengenal dispensing): anggap sudah diserahkan saat dokumen dibuat
update serah_terima_item i set diserahkan_at = d.dibuat_at
  from serah_terima_dokumen d
 where d.id = i.dokumen_id and i.diserahkan_at is null and i.dispensing_at is null;
-- diserahkan_at kini diisi eksplisit saat klik Serahkan (baris dispensing belum diserahkan)
alter table serah_terima_item alter column diserahkan_at drop default;
do $$ begin
  create unique index if not exists uq_st_item_etiket on serah_terima_item (dokumen_id, etiket_id) where etiket_id is not null;
exception when others then
  raise notice 'Index unik uq_st_item_etiket dilewati (ada data ganda): %', sqlerrm;
end $$;

-- 3) RLS: hanya authenticated; anon tanpa policy & tanpa hak tabel
alter table serah_terima_dokumen enable row level security;
alter table serah_terima_item    enable row level security;

drop policy if exists "auth_all_st_dokumen" on serah_terima_dokumen;
create policy "auth_all_st_dokumen" on serah_terima_dokumen for all
  to authenticated using (true) with check (true);

alter table serah_terima_log enable row level security;
drop policy if exists "auth_all_st_log" on serah_terima_log;
create policy "auth_all_st_log" on serah_terima_log for all to authenticated using (true) with check (true);
revoke all on serah_terima_log from anon;

drop policy if exists "auth_all_st_item" on serah_terima_item;
create policy "auth_all_st_item" on serah_terima_item for all
  to authenticated using (true) with check (true);

revoke all on serah_terima_dokumen from anon;
revoke all on serah_terima_item    from anon;

-- ============================================================
-- 4) FUNGSI FARMASI: buat dokumen + item sekaligus (atomik)
--    p_items: jsonb array, tiap elemen {etiket_id,pasien,no_rm,ruang,obat,hari_ke,pelarut,bud}
-- ============================================================
create or replace function buat_serah_terima(
  p_tanggal date, p_items jsonb, p_kedaluwarsa timestamptz default null, p_catatan text default null
) returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_id uuid; v_token text; v_n int;
begin
  if auth.uid() is null then raise exception 'Harus login'; end if;
  if p_tanggal is null then raise exception 'Tanggal wajib'; end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Daftar item kosong';
  end if;
  if jsonb_array_length(p_items) > 1000 then raise exception 'Terlalu banyak item (maks 1000)'; end if;

  insert into serah_terima_dokumen (tanggal, dibuat_oleh, kedaluwarsa_at, catatan)
  values (p_tanggal,
          replace(coalesce(auth.jwt() ->> 'email', ''), '@etiketkemo.local', ''),
          p_kedaluwarsa, nullif(btrim(coalesce(p_catatan, '')), ''))
  returning id, token into v_id, v_token;

  insert into serah_terima_item (dokumen_id, etiket_id, urutan, snapshot, diserahkan_at, diserahkan_oleh)
  select v_id, e.elem ->> 'etiket_id', (e.ord - 1)::int,
         jsonb_build_object(
           'pasien',  left(coalesce(e.elem ->> 'pasien',  ''), 120),
           'no_rm',   left(coalesce(e.elem ->> 'no_rm',   ''), 40),
           'ruang',   left(coalesce(e.elem ->> 'ruang',   ''), 80),
           'obat',    left(coalesce(e.elem ->> 'obat',    ''), 200),
           'hari_ke', left(coalesce(e.elem ->> 'hari_ke', ''), 10),
           'pelarut', left(coalesce(e.elem ->> 'pelarut', ''), 160),
           'bud',     left(coalesce(e.elem ->> 'bud',     ''), 40)),
         now(), replace(coalesce(auth.jwt() ->> 'email', ''), '@etiketkemo.local', '')
  from jsonb_array_elements(p_items) with ordinality as e(elem, ord);
  get diagnostics v_n = row_count;

  return jsonb_build_object('id', v_id, 'token', v_token, 'jumlah', v_n);
end;
$$;

-- ============================================================
-- 5) FUNGSI PERAWAT (anon): baca dokumen berdasarkan token
-- ============================================================
create or replace function get_serah_terima(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare d serah_terima_dokumen%rowtype;
begin
  if p_token is null or length(p_token) < 32 or length(p_token) > 200 then
    return jsonb_build_object('status', 'tidak_ditemukan');
  end if;
  select * into d from serah_terima_dokumen where token = p_token;
  if not found then return jsonb_build_object('status', 'tidak_ditemukan'); end if;
  if d.status = 'dibatalkan' then return jsonb_build_object('status', 'dibatalkan'); end if;
  if d.kedaluwarsa_at is not null and d.kedaluwarsa_at < now() then
    return jsonb_build_object('status', 'kedaluwarsa');
  end if;

  return jsonb_build_object(
    'status',  d.status,                         -- 'aktif' | 'selesai'
    'tanggal', d.tanggal,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', i.id, 'urutan', i.urutan,
               'pasien',  i.snapshot ->> 'pasien',
               'no_rm',   i.snapshot ->> 'no_rm',
               'ruang',   i.snapshot ->> 'ruang',
               'obat',    i.snapshot ->> 'obat',
               'hari_ke', i.snapshot ->> 'hari_ke',
               'pelarut', i.snapshot ->> 'pelarut',
               'bud',     i.snapshot ->> 'bud',
               'diterima_at', i.diterima_at, 'diterima_oleh', i.diterima_oleh,
               'dikembalikan_at', i.dikembalikan_at, 'dikembalikan_oleh', i.dikembalikan_oleh,
               'alasan_kembali', i.alasan_kembali, 'catatan_kembali', i.catatan_kembali)
             order by i.urutan)
      from serah_terima_item i where i.dokumen_id = d.id and i.diserahkan_at is not null), '[]'::jsonb)
  );
end;
$$;

-- ============================================================
-- 6) FUNGSI PERAWAT (anon): tandai item diterima
--    Item yang sudah diterima TIDAK bisa ditimpa; tidak ada fungsi pembatalan.
-- ============================================================
create or replace function terima_serah_terima(p_token text, p_item_ids uuid[], p_nama text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  d serah_terima_dokumen%rowtype;
  v_nama text; v_n int; v_sisa int;
begin
  v_nama := left(btrim(regexp_replace(coalesce(p_nama, ''), '[[:cntrl:]]', '', 'g')), 60);
  if length(v_nama) < 2 then return jsonb_build_object('ok', false, 'error', 'nama_wajib'); end if;
  if p_item_ids is null or coalesce(array_length(p_item_ids, 1), 0) = 0
     or array_length(p_item_ids, 1) > 1000 then
    return jsonb_build_object('ok', false, 'error', 'item_tidak_valid');
  end if;
  if p_token is null or length(p_token) < 32 or length(p_token) > 200 then
    return jsonb_build_object('ok', false, 'error', 'tidak_ditemukan');
  end if;

  select * into d from serah_terima_dokumen where token = p_token for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'tidak_ditemukan'); end if;
  if d.status <> 'aktif' then return jsonb_build_object('ok', false, 'error', d.status); end if;
  if d.kedaluwarsa_at is not null and d.kedaluwarsa_at < now() then
    return jsonb_build_object('ok', false, 'error', 'kedaluwarsa');
  end if;

  update serah_terima_item
     set diterima_at = now(), diterima_oleh = v_nama
   where dokumen_id = d.id and id = any(p_item_ids) and diterima_at is null and diserahkan_at is not null and dikembalikan_at is null;
  get diagnostics v_n = row_count;

  -- dokumen TIDAK ditutup otomatis: Farmasi masih bisa menyerahkan sediaan lain hari itu
  select count(*) into v_sisa from serah_terima_item
   where dokumen_id = d.id and diterima_at is null and diserahkan_at is not null and dikembalikan_at is null;

  return jsonb_build_object('ok', true, 'diterima', v_n, 'sisa', v_sisa, 'status', d.status);
end;
$$;

-- ============================================================
-- 6a) HELPER FARMASI: ambil/buat dokumen untuk satu tanggal (1 tanggal = 1 link)
-- ============================================================
create or replace function st_ambil_dokumen(p_tanggal date, p_kedaluwarsa timestamptz)
returns serah_terima_dokumen
language plpgsql
security invoker
set search_path = public
as $$
declare d serah_terima_dokumen%rowtype; v_oleh text;
begin
  if auth.uid() is null then raise exception 'Harus login'; end if;
  if p_tanggal is null then raise exception 'Tanggal wajib'; end if;
  v_oleh := replace(coalesce(auth.jwt() ->> 'email', ''), '@etiketkemo.local', '');
  perform pg_advisory_xact_lock(hashtext('serah_terima:' || p_tanggal::text));
  select * into d from serah_terima_dokumen
   where tanggal = p_tanggal and status <> 'dibatalkan' order by dibuat_at desc limit 1;
  if not found then
    insert into serah_terima_dokumen (tanggal, dibuat_oleh, kedaluwarsa_at)
    values (p_tanggal, v_oleh, p_kedaluwarsa) returning * into d;
  elsif d.status = 'selesai' then
    raise exception 'Dokumen tanggal ini sudah ditutup. Buka kembali dahulu.';
  elsif p_kedaluwarsa is not null and d.kedaluwarsa_at is not null and p_kedaluwarsa > d.kedaluwarsa_at then
    update serah_terima_dokumen set kedaluwarsa_at = p_kedaluwarsa where id = d.id returning * into d;
  end if;
  return d;
end;
$$;

-- ============================================================
-- 6b) FARMASI: DISPENSING (menyiapkan & mengecek sediaan; BELUM terlihat perawat)
--     p_items: [{etiket_id,pasien,no_rm,ruang,obat,hari_ke,pelarut,bud}]. Yang sudah ada dilewati.
-- ============================================================
create or replace function dispensing_serah_terima(
  p_tanggal date, p_items jsonb default '[]'::jsonb, p_kedaluwarsa timestamptz default null
) returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare d serah_terima_dokumen%rowtype; v_n int := 0; v_oleh text; v_base int;
begin
  if p_items is null then p_items := '[]'::jsonb; end if;
  if jsonb_typeof(p_items) <> 'array' then raise exception 'Format item salah'; end if;
  if jsonb_array_length(p_items) > 1000 then raise exception 'Terlalu banyak item (maks 1000)'; end if;
  d := st_ambil_dokumen(p_tanggal, p_kedaluwarsa);
  v_oleh := replace(coalesce(auth.jwt() ->> 'email', ''), '@etiketkemo.local', '');
  select coalesce(max(urutan), -1) + 1 into v_base from serah_terima_item where dokumen_id = d.id;

  with ins as (
    insert into serah_terima_item (dokumen_id, etiket_id, urutan, snapshot, dispensing_at, dispensing_oleh)
    select d.id, e.elem ->> 'etiket_id', v_base + (e.ord - 1)::int,
           jsonb_build_object(
             'pasien',  left(coalesce(e.elem ->> 'pasien',  ''), 120),
             'no_rm',   left(coalesce(e.elem ->> 'no_rm',   ''), 40),
             'ruang',   left(coalesce(e.elem ->> 'ruang',   ''), 80),
             'obat',    left(coalesce(e.elem ->> 'obat',    ''), 200),
             'hari_ke', left(coalesce(e.elem ->> 'hari_ke', ''), 10),
             'pelarut', left(coalesce(e.elem ->> 'pelarut', ''), 160),
             'bud',     left(coalesce(e.elem ->> 'bud',     ''), 40)),
           now(), v_oleh
      from jsonb_array_elements(p_items) with ordinality as e(elem, ord)
     where coalesce(e.elem ->> 'etiket_id', '') <> ''
    on conflict (dokumen_id, etiket_id) where etiket_id is not null do nothing
    returning id, etiket_id, snapshot
  ), lg as (
    insert into serah_terima_log (dokumen_id, item_id, etiket_id, aksi, oleh, snapshot)
    select d.id, id, etiket_id, 'dispensing', v_oleh, snapshot from ins returning 1
  )
  select count(*) into v_n from lg;

  return jsonb_build_object('id', d.id, 'token', d.token, 'jumlah', v_n);
end;
$$;

-- ============================================================
-- 6c) FARMASI: SERAHKAN — hanya item yang SUDAH dispensing (dan belum diserahkan)
--     p_items boleh kosong (= hanya menyiapkan link). Item lain dilewati.
-- ============================================================
create or replace function serahkan_serah_terima(
  p_tanggal date, p_items jsonb default '[]'::jsonb, p_kedaluwarsa timestamptz default null
) returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare d serah_terima_dokumen%rowtype; v_n int := 0; v_oleh text; v_req int;
begin
  if p_items is null then p_items := '[]'::jsonb; end if;
  if jsonb_typeof(p_items) <> 'array' then raise exception 'Format item salah'; end if;
  if jsonb_array_length(p_items) > 1000 then raise exception 'Terlalu banyak item (maks 1000)'; end if;
  d := st_ambil_dokumen(p_tanggal, p_kedaluwarsa);
  v_oleh := replace(coalesce(auth.jwt() ->> 'email', ''), '@etiketkemo.local', '');
  v_req := jsonb_array_length(p_items);

  with upd as (
    update serah_terima_item i
       set diserahkan_at = now(), diserahkan_oleh = v_oleh
     where i.dokumen_id = d.id
       and i.etiket_id in (select e.elem ->> 'etiket_id' from jsonb_array_elements(p_items) e(elem))
       and i.dispensing_at is not null and i.diserahkan_at is null
       and i.dikembalikan_at is null and i.diterima_at is null
    returning i.id, i.etiket_id, i.snapshot
  ), lg as (
    insert into serah_terima_log (dokumen_id, item_id, etiket_id, aksi, oleh, snapshot)
    select d.id, id, etiket_id, 'serah', v_oleh, snapshot from upd returning 1
  )
  select count(*) into v_n from lg;

  return jsonb_build_object('id', d.id, 'token', d.token, 'jumlah', v_n, 'dilewati', v_req - v_n);
end;
$$;

-- ============================================================
-- 6d) FARMASI: ubah status satu item
--     batal_dispensing : hapus baris (hanya bila belum diserahkan)
--     tarik            : kembali ke dispensing (diserahkan tapi belum diterima/dikembalikan)
--     dispensing_ulang : item yang dikembalikan perawat -> dispensing lagi
-- ============================================================
create or replace function st_ubah_item(p_item_id uuid, p_aksi text)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare i serah_terima_item%rowtype; v_oleh text;
begin
  if auth.uid() is null then raise exception 'Harus login'; end if;
  if p_aksi not in ('batal_dispensing', 'tarik', 'dispensing_ulang') then raise exception 'Aksi tidak dikenal'; end if;
  v_oleh := replace(coalesce(auth.jwt() ->> 'email', ''), '@etiketkemo.local', '');
  select * into i from serah_terima_item where id = p_item_id for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'tidak_ditemukan'); end if;
  if i.diterima_at is not null then return jsonb_build_object('ok', false, 'error', 'sudah_diterima'); end if;

  if p_aksi = 'batal_dispensing' then
    if i.diserahkan_at is not null or i.dikembalikan_at is not null then
      return jsonb_build_object('ok', false, 'error', 'sudah_diserahkan'); end if;
    delete from serah_terima_item where id = i.id;
  elsif p_aksi = 'tarik' then
    if i.diserahkan_at is null or i.dikembalikan_at is not null then
      return jsonb_build_object('ok', false, 'error', 'status_tidak_sesuai'); end if;
    update serah_terima_item set diserahkan_at = null, diserahkan_oleh = null,
           dispensing_at = now(), dispensing_oleh = v_oleh where id = i.id;
  else -- dispensing_ulang
    if i.dikembalikan_at is null then return jsonb_build_object('ok', false, 'error', 'status_tidak_sesuai'); end if;
    update serah_terima_item set diserahkan_at = null, diserahkan_oleh = null,
           dikembalikan_at = null, dikembalikan_oleh = null, alasan_kembali = null, catatan_kembali = null,
           dispensing_at = now(), dispensing_oleh = v_oleh where id = i.id;
  end if;

  insert into serah_terima_log (dokumen_id, item_id, etiket_id, aksi, oleh, snapshot)
  values (i.dokumen_id, i.id, i.etiket_id, p_aksi, v_oleh, i.snapshot);
  return jsonb_build_object('ok', true);
end;
$$;

-- ============================================================
-- 6e) PERAWAT (anon): KEMBALIKAN sediaan yang tidak sesuai ke Farmasi
--     Hanya item yang sudah diserahkan & belum diterima/dikembalikan.
-- ============================================================
create or replace function kembalikan_serah_terima(
  p_token text, p_item_id uuid, p_alasan text, p_catatan text, p_nama text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  d serah_terima_dokumen%rowtype; i serah_terima_item%rowtype;
  v_nama text; v_cat text;
begin
  v_nama := left(btrim(regexp_replace(coalesce(p_nama, ''), '[[:cntrl:]]', '', 'g')), 60);
  if length(v_nama) < 2 then return jsonb_build_object('ok', false, 'error', 'nama_wajib'); end if;
  if p_alasan is null or p_alasan not in ('salah_pasien','salah_obat','salah_dosis','kemasan_rusak','label_tidak_sesuai','lainnya') then
    return jsonb_build_object('ok', false, 'error', 'alasan_tidak_valid');
  end if;
  v_cat := left(btrim(regexp_replace(coalesce(p_catatan, ''), '[[:cntrl:]]', ' ', 'g')), 300);
  if p_alasan = 'lainnya' and length(v_cat) < 3 then
    return jsonb_build_object('ok', false, 'error', 'catatan_wajib');
  end if;
  if p_token is null or length(p_token) < 32 or length(p_token) > 200 or p_item_id is null then
    return jsonb_build_object('ok', false, 'error', 'tidak_ditemukan');
  end if;

  select * into d from serah_terima_dokumen where token = p_token for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'tidak_ditemukan'); end if;
  if d.status <> 'aktif' then return jsonb_build_object('ok', false, 'error', d.status); end if;
  if d.kedaluwarsa_at is not null and d.kedaluwarsa_at < now() then
    return jsonb_build_object('ok', false, 'error', 'kedaluwarsa');
  end if;

  select * into i from serah_terima_item where id = p_item_id and dokumen_id = d.id for update;
  if not found or i.diserahkan_at is null then return jsonb_build_object('ok', false, 'error', 'item_tidak_valid'); end if;
  if i.diterima_at is not null then return jsonb_build_object('ok', false, 'error', 'sudah_diterima'); end if;
  if i.dikembalikan_at is not null then return jsonb_build_object('ok', false, 'error', 'sudah_dikembalikan'); end if;

  update serah_terima_item
     set dikembalikan_at = now(), dikembalikan_oleh = v_nama,
         alasan_kembali = p_alasan, catatan_kembali = nullif(v_cat, '')
   where id = i.id;
  insert into serah_terima_log (dokumen_id, item_id, etiket_id, aksi, oleh, alasan, catatan, snapshot)
  values (d.id, i.id, i.etiket_id, 'kembali', v_nama, p_alasan, nullif(v_cat, ''), i.snapshot);

  return jsonb_build_object('ok', true);
end;
$$;

-- 7) HAK EKSEKUSI: cabut dari PUBLIC lalu beri hanya yang perlu
revoke all on function buat_serah_terima(date, jsonb, timestamptz, text) from public, anon;
grant execute on function buat_serah_terima(date, jsonb, timestamptz, text) to authenticated;

revoke all on function get_serah_terima(text) from public;
grant execute on function get_serah_terima(text) to anon, authenticated;

revoke all on function terima_serah_terima(text, uuid[], text) from public;
grant execute on function terima_serah_terima(text, uuid[], text) to anon, authenticated;

revoke all on function serahkan_serah_terima(date, jsonb, timestamptz) from public, anon;
grant execute on function serahkan_serah_terima(date, jsonb, timestamptz) to authenticated;

revoke all on function st_ambil_dokumen(date, timestamptz) from public, anon;
grant execute on function st_ambil_dokumen(date, timestamptz) to authenticated;
revoke all on function dispensing_serah_terima(date, jsonb, timestamptz) from public, anon;
grant execute on function dispensing_serah_terima(date, jsonb, timestamptz) to authenticated;
revoke all on function st_ubah_item(uuid, text) from public, anon;
grant execute on function st_ubah_item(uuid, text) to authenticated;
revoke all on function kembalikan_serah_terima(text, uuid, text, text, text) from public;
grant execute on function kembalikan_serah_terima(text, uuid, text, text, text) to anon, authenticated;
