# SiPresLu — Aplikasi Presensi Online Penataan di Luar Kantor (MySQL)

Aplikasi web presensi online khusus petugas penataan di luar kantor dengan validasi **titik lokasi GPS (geofencing)**, **tangkap wajah kamera + deteksi wajah + watermark koordinat & waktu**, serta **manajemen periode dan jam presensi tertentu**, terhubung ke **database MySQL**.

## Fitur Utama

1. **Penyimpanan Database MySQL**:
   - Menggunakan `mysql2/promise` dengan *connection pooling* dan skema tabel otomatis (`employees`, `assignments`, `assignment_employees`, `attendance_logs`).
   - Otomatis membuat tabel dan mengisi data awal (*seed*) saat pertama kali terhubung ke database MySQL yang masih kosong.
2. **Titik Lokasi GPS & Geofencing**:
   - Mengunci koordinat GPS petugas secara real-time dan menghitung jarak Haversine ke titik lokasi penataan.
   - Mendukung peta interaktif (OpenStreetMap via Leaflet.js, dilengkapi *Canvas Coordinate Radar* otomatis jika offline).
3. **Tangkap Wajah (Face Capture)**:
   - Kamera depan WebRTC dengan panduan bingkai oval, deteksi wajah & pencahayaan, serta *watermark* Nama, NIP, Kode Penugasan, Koordinat GPS, Jarak, dan Waktu WIB.
4. **Periode & Jam Presensi Tertentu**:
   - Rentang tanggal periode (`start_date` – `end_date`) serta jendela jam Masuk & Pulang berbasis WIB (`Asia/Jakarta`).
5. **Dashboard Koordinator & Ekspor CSV**:
   - KPI harian, peta titik penataan, verifikasi foto wajah vs referensi, CRUD Lokasi/Periode & Petugas, serta ekspor CSV.

---

## Cara Menjalankan (Node.js + MySQL)

Membutuhkan **Node.js >= 22** dan server **MySQL** yang sudah aktif.

1. Pasang dependensi (jika belum):
   ```bash
   npm install
   ```

2. Salin `.env.example` menjadi `.env`, lalu isi kredensial MySQL Anda (`DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`):
   ```powershell
   Copy-Item .env.example .env
   ```
   *(Pastikan database `DB_NAME` sudah dibuat di MySQL Anda, atau ubah `DB_CREATE_IF_MISSING=true` bila user memiliki hak `CREATE DATABASE`.)*

3. Jalankan aplikasi:
   ```bash
   npm start
   ```

4. Buka browser ke `http://localhost:3050`.

## Pengujian Otomatis

```bash
npm test
```

## Akun Demo Bawaan

| Peran | NIP / ID | PIN | Nama |
| :--- | :--- | :--- | :--- |
| **Koordinator (Admin)** | `19880101001` | `123456` | Rizky Pratama |
| **Petugas Lapangan** | `19920415002` | `123456` | Budi Santoso |
| **Petugas Lapangan** | `19950822003` | `123456` | Siti Aminah |
| **Petugas Lapangan** | `19941103004` | `123456` | Andi Wijaya |
