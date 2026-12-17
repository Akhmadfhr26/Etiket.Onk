-- ============================================================
-- Obat yang digabung dalam satu kantong pelarut (Protokol Kemoterapi)
-- Jalankan sekali di Supabase > SQL Editor (aman diulang).
--
-- Kolom "gabung" berisi huruf kantong (A, B, C, D). Baris terapi dengan huruf yang sama
-- ditampilkan sebagai satu langkah pemberian: "Obat 1 .. mg + Obat 2 .. mg dalam <pelarut> <mL> ...".
-- Kosong = obat diberikan sendiri.
-- ============================================================
alter table pk_template_obat add column if not exists gabung text;
alter table pk_protokol_obat add column if not exists gabung text;
alter table pk_jadwal_obat   add column if not exists gabung text;
-- Salinan arsip memakai to_jsonb(baris obat), sehingga kolom baru ikut tersimpan otomatis.
