-- ============================================================
-- ARSIP PROTOKOL KEMOTERAPI (tambahan untuk schema_protokol.sql)
--
-- Saat sebuah siklus ditandai "selesai", database otomatis menyimpan SALINAN
-- lengkapnya (data pasien, regimen, BB/TB/BSA, dan semua dosis obat) di kolom
-- pk_jadwal.arsip. PDF siklus selesai dibuat dari salinan ini, jadi hasilnya
-- tetap sama walaupun protokol/template diubah di kemudian hari.
--
--   * Aman dijalankan berulang (idempotent). Tidak menghapus/mengubah data lama.
--   * Jalankan SETELAH schema_protokol.sql:
--     Supabase Dashboard > SQL Editor > New query > tempel > Run.
--   * Salinan arsip tidak bisa diubah lewat aplikasi/API; hanya dibuat ulang
--     saat siklus ditandai selesai lagi (mis. setelah dokter "Buka kembali").
-- ============================================================

-- 1) Kolom baru
alter table pk_jadwal add column if not exists arsip        jsonb;
alter table pk_jadwal add column if not exists selesai_at   timestamptz;
alter table pk_jadwal add column if not exists selesai_nama text;

create index if not exists idx_pk_jadwal_status_tgl on pk_jadwal (status, tanggal_rencana);

-- 2) Pembuat salinan arsip dari satu baris jadwal
create or replace function pk_arsip_json(j pk_jadwal) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'versi', 1,
    'dibuat_at', now(),
    'pasien', jsonb_build_object(
      'no_rm', p.no_rm, 'nama', p.nama_pasien, 'tanggal_lahir', p.tanggal_lahir,
      'jk', p.jenis_kelamin, 'diagnosa', p.diagnosa),
    'protokol', jsonb_build_object(
      'id', p.id, 'nama_regimen', p.nama_regimen, 'dokter_nama', p.dokter_nama,
      'siklus_total', p.siklus_total, 'interval_hari', p.interval_hari, 'catatan', p.catatan),
    'siklus', jsonb_build_object(
      'siklus_ke', j.siklus_ke, 'tanggal', j.tanggal_rencana, 'bb', j.bb, 'tb', j.tb,
      'kreatinin', j.kreatinin, 'bsa', j.bsa, 'metode_bsa', j.metode_bsa, 'gfr', j.gfr,
      'catatan', j.catatan, 'diinput_nama', j.diinput_nama,
      'verifikasi_nama', j.verifikasi_nama, 'verifikasi_at', j.verifikasi_at),
    'obat', coalesce(
      (select jsonb_agg(to_jsonb(o) - 'id' - 'jadwal_id' order by o.urutan, o.id)
         from pk_jadwal_obat o where o.jadwal_id = j.id),
      '[]'::jsonb)
  )
  from pk_protokol p where p.id = j.protokol_id;
$$;
revoke all on function pk_arsip_json(pk_jadwal) from public, anon, authenticated;

-- 3) Trigger pengaman jadwal (menggantikan versi lama; semua aturan lama tetap ada)
--    + salinan arsip dibuat saat status berubah menjadi 'selesai'
--    + kolom arsip tidak dapat diubah dari luar
create or replace function pk_jadwal_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.updated_at := now();

  -- hanya dokter/admin yang boleh menandai "terverifikasi"; cap waktu otomatis
  if new.status = 'terverifikasi'
     and (tg_op = 'INSERT' or old.status is distinct from 'terverifikasi') then
    if pk_peran() not in ('dokter','admin') then
      raise exception 'Hanya dokter yang boleh memverifikasi dosis';
    end if;
    new.verifikasi_oleh := auth.uid();
    new.verifikasi_at   := now();
    new.verifikasi_nama := (select nama_tampil from pk_profil where user_id = auth.uid());
  end if;

  -- arsip: nilai lama selalu dipertahankan, kecuali saat transisi ke 'selesai'
  if tg_op = 'UPDATE' then
    new.arsip := old.arsip; new.selesai_at := old.selesai_at; new.selesai_nama := old.selesai_nama;
  else
    new.arsip := null; new.selesai_at := null; new.selesai_nama := null;
  end if;
  if new.status = 'selesai' and (tg_op = 'INSERT' or old.status is distinct from 'selesai') then
    new.selesai_at   := now();
    new.selesai_nama := coalesce((select nama_tampil from pk_profil where user_id = auth.uid()), '');
    new.arsip        := pk_arsip_json(new);
  end if;

  return new;
end $$;

drop trigger if exists trg_pk_jadwal_guard on pk_jadwal;
create trigger trg_pk_jadwal_guard before insert or update on pk_jadwal
  for each row execute function pk_jadwal_guard();

-- 4) Siklus yang SUDAH berstatus 'selesai' sebelum skrip ini dijalankan:
--    buatkan salinan arsipnya sekarang (sekali saja; trigger dimatikan sebentar
--    supaya salinan tidak ditimpa).
alter table pk_jadwal disable trigger trg_pk_jadwal_guard;
update pk_jadwal j
   set arsip = pk_arsip_json(j),
       selesai_at = coalesce(j.selesai_at, j.updated_at, now())
 where j.status = 'selesai' and j.arsip is null;
alter table pk_jadwal enable trigger trg_pk_jadwal_guard;
