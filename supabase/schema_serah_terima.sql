-- ============================================================
-- SERAH TERIMA ONLINE (khusus KEMO) — perawat menerima lewat link, tanpa login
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

-- 3) RLS: hanya authenticated; anon tanpa policy & tanpa hak tabel
alter table serah_terima_dokumen enable row level security;
alter table serah_terima_item    enable row level security;

drop policy if exists "auth_all_st_dokumen" on serah_terima_dokumen;
create policy "auth_all_st_dokumen" on serah_terima_dokumen for all
  to authenticated using (true) with check (true);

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

  insert into serah_terima_item (dokumen_id, etiket_id, urutan, snapshot)
  select v_id, e.elem ->> 'etiket_id', (e.ord - 1)::int,
         jsonb_build_object(
           'pasien',  left(coalesce(e.elem ->> 'pasien',  ''), 120),
           'no_rm',   left(coalesce(e.elem ->> 'no_rm',   ''), 40),
           'ruang',   left(coalesce(e.elem ->> 'ruang',   ''), 80),
           'obat',    left(coalesce(e.elem ->> 'obat',    ''), 200),
           'hari_ke', left(coalesce(e.elem ->> 'hari_ke', ''), 10),
           'pelarut', left(coalesce(e.elem ->> 'pelarut', ''), 160),
           'bud',     left(coalesce(e.elem ->> 'bud',     ''), 40))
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
               'diterima_at', i.diterima_at, 'diterima_oleh', i.diterima_oleh)
             order by i.urutan)
      from serah_terima_item i where i.dokumen_id = d.id), '[]'::jsonb)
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
   where dokumen_id = d.id and id = any(p_item_ids) and diterima_at is null;
  get diagnostics v_n = row_count;

  select count(*) into v_sisa from serah_terima_item where dokumen_id = d.id and diterima_at is null;
  if v_sisa = 0 then
    update serah_terima_dokumen set status = 'selesai', ditutup_at = now() where id = d.id;
  end if;

  return jsonb_build_object('ok', true, 'diterima', v_n,
                            'status', case when v_sisa = 0 then 'selesai' else 'aktif' end);
end;
$$;

-- 7) HAK EKSEKUSI: cabut dari PUBLIC lalu beri hanya yang perlu
revoke all on function buat_serah_terima(date, jsonb, timestamptz, text) from public, anon;
grant execute on function buat_serah_terima(date, jsonb, timestamptz, text) to authenticated;

revoke all on function get_serah_terima(text) from public;
grant execute on function get_serah_terima(text) to anon, authenticated;

revoke all on function terima_serah_terima(text, uuid[], text) from public;
grant execute on function terima_serah_terima(text, uuid[], text) to anon, authenticated;
