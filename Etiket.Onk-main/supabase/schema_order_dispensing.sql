-- ============================================================
-- ORDER DISPENSING (perawat -> Farmasi)
-- Alur: Perawat klik "Order Dispensing" per sediaan/etiket  ->  baru bisa di-Dispensing oleh Farmasi
--       di menu Serah Terima Online. Sediaan yang belum diorder TIDAK bisa di-dispensing
--       (dicek di aplikasi DAN di database).
--
-- Jalankan di: Supabase Dashboard > SQL Editor > New query.
-- Jalankan SETELAH schema_serah_terima.sql dan schema_protokol.sql (memakai pk_peran()).
-- Aman dijalankan berulang kali (idempotent).
--
-- Hak: hanya peran 'perawat' dan 'admin' (lihat pk_profil) yang dapat mengorder / membatalkan order.
-- ============================================================

create table if not exists order_dispensing (
  id             uuid primary key default gen_random_uuid(),
  etiket_id      text not null,                 -- referensi ke etiket (tanpa FK, sama seperti serah_terima_item)
  tanggal        date not null,                 -- tanggal etiket (tanggal kemo)
  snapshot       jsonb not null default '{}'::jsonb,  -- {pasien,no_rm,ruang,obat,hari_ke}
  status         text not null default 'diorder' check (status in ('diorder','dibatalkan')),
  diorder_oleh   text,
  diorder_at     timestamptz not null default now(),
  dibatalkan_oleh text,
  dibatalkan_at  timestamptz,
  alasan_batal   text
);
-- satu etiket hanya boleh punya satu order aktif
create unique index if not exists uq_od_etiket_aktif on order_dispensing (etiket_id) where status = 'diorder';
create index if not exists idx_od_tanggal on order_dispensing (tanggal, status);

alter table order_dispensing enable row level security;
drop policy if exists "auth_baca_order_dispensing" on order_dispensing;
create policy "auth_baca_order_dispensing" on order_dispensing for select to authenticated using (true);
-- tidak ada policy tulis: perubahan hanya lewat fungsi di bawah
revoke all on order_dispensing from anon;
revoke insert, update, delete on order_dispensing from authenticated;
grant select on order_dispensing to authenticated;

create or replace function od_nama() returns text
language sql stable security definer set search_path = public as $$
  select coalesce(
    nullif((select nama_tampil from pk_profil where user_id = auth.uid()), ''),
    replace(coalesce(auth.jwt() ->> 'email', ''), '@etiketkemo.local', ''));
$$;

-- ------------------------------------------------------------
-- Perawat: order dispensing. p_items: [{etiket_id,pasien,no_rm,ruang,obat,hari_ke}]
-- Yang sudah punya order aktif dilewati.
-- ------------------------------------------------------------
create or replace function od_buat(p_tanggal date, p_items jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare v_n int := 0; v_req int;
begin
  if auth.uid() is null then raise exception 'Harus login'; end if;
  if pk_peran() not in ('perawat', 'admin') then
    raise exception 'Hanya perawat yang dapat membuat order dispensing';
  end if;
  if p_tanggal is null then raise exception 'Tanggal wajib'; end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Daftar item kosong';
  end if;
  if jsonb_array_length(p_items) > 1000 then raise exception 'Terlalu banyak item (maks 1000)'; end if;
  v_req := jsonb_array_length(p_items);

  with ins as (
    insert into order_dispensing (etiket_id, tanggal, snapshot, diorder_oleh)
    select e.elem ->> 'etiket_id', p_tanggal,
           jsonb_build_object(
             'pasien',  left(coalesce(e.elem ->> 'pasien',  ''), 120),
             'no_rm',   left(coalesce(e.elem ->> 'no_rm',   ''), 40),
             'ruang',   left(coalesce(e.elem ->> 'ruang',   ''), 80),
             'obat',    left(coalesce(e.elem ->> 'obat',    ''), 200),
             'hari_ke', left(coalesce(e.elem ->> 'hari_ke', ''), 10)),
           od_nama()
      from jsonb_array_elements(p_items) as e(elem)
     where coalesce(e.elem ->> 'etiket_id', '') <> ''
    on conflict (etiket_id) where status = 'diorder' do nothing
    returning 1
  )
  select count(*) into v_n from ins;

  return jsonb_build_object('jumlah', v_n, 'dilewati', v_req - v_n);
end;
$$;

-- ------------------------------------------------------------
-- Perawat: batalkan order. Hanya bila Farmasi belum memulai dispensing sediaan itu.
-- ------------------------------------------------------------
create or replace function od_batal(p_etiket_id text, p_alasan text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare v_id uuid;
begin
  if auth.uid() is null then raise exception 'Harus login'; end if;
  if pk_peran() not in ('perawat', 'admin') then
    raise exception 'Hanya perawat yang dapat membatalkan order dispensing';
  end if;
  select id into v_id from order_dispensing where etiket_id = p_etiket_id and status = 'diorder' for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'tidak_ditemukan'); end if;
  if exists (select 1 from serah_terima_item i join serah_terima_dokumen d on d.id = i.dokumen_id
              where i.etiket_id = p_etiket_id and d.status <> 'dibatalkan') then
    return jsonb_build_object('ok', false, 'error', 'sudah_diproses');
  end if;
  update order_dispensing
     set status = 'dibatalkan', dibatalkan_oleh = od_nama(), dibatalkan_at = now(),
         alasan_batal = nullif(left(btrim(coalesce(p_alasan, '')), 200), '')
   where id = v_id;
  return jsonb_build_object('ok', true);
end;
$$;

-- ------------------------------------------------------------
-- Farmasi: DISPENSING kini hanya memproses sediaan yang SUDAH diorder perawat.
-- (menggantikan fungsi di schema_serah_terima.sql; parameter & hasil lama tetap, ditambah 'tanpa_order')
-- ------------------------------------------------------------
create or replace function dispensing_serah_terima(
  p_tanggal date, p_items jsonb default '[]'::jsonb, p_kedaluwarsa timestamptz default null
) returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare d serah_terima_dokumen%rowtype; v_n int := 0; v_oleh text; v_base int; v_tanpa int := 0;
begin
  if p_items is null then p_items := '[]'::jsonb; end if;
  if jsonb_typeof(p_items) <> 'array' then raise exception 'Format item salah'; end if;
  if jsonb_array_length(p_items) > 1000 then raise exception 'Terlalu banyak item (maks 1000)'; end if;

  -- sediaan yang belum diorder perawat ditolak
  select count(*) into v_tanpa
    from jsonb_array_elements(p_items) e(elem)
   where coalesce(e.elem ->> 'etiket_id', '') <> ''
     and not exists (select 1 from order_dispensing o where o.etiket_id = e.elem ->> 'etiket_id' and o.status = 'diorder');
  if v_tanpa > 0 and v_tanpa = jsonb_array_length(p_items) then
    raise exception 'Sediaan belum diorder perawat (Order Dispensing). Minta perawat mengorder terlebih dahulu.';
  end if;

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
       and exists (select 1 from order_dispensing o where o.etiket_id = e.elem ->> 'etiket_id' and o.status = 'diorder')
    on conflict (dokumen_id, etiket_id) where etiket_id is not null do nothing
    returning id, etiket_id, snapshot
  ), lg as (
    insert into serah_terima_log (dokumen_id, item_id, etiket_id, aksi, oleh, snapshot)
    select d.id, id, etiket_id, 'dispensing', v_oleh, snapshot from ins returning 1
  )
  select count(*) into v_n from lg;

  return jsonb_build_object('id', d.id, 'token', d.token, 'jumlah', v_n, 'tanpa_order', v_tanpa);
end;
$$;

revoke all on function od_nama() from public, anon;
grant execute on function od_nama() to authenticated;
revoke all on function od_buat(date, jsonb) from public, anon;
grant execute on function od_buat(date, jsonb) to authenticated;
revoke all on function od_batal(text, text) from public, anon;
grant execute on function od_batal(text, text) to authenticated;
revoke all on function dispensing_serah_terima(date, jsonb, timestamptz) from public, anon;
grant execute on function dispensing_serah_terima(date, jsonb, timestamptz) to authenticated;
