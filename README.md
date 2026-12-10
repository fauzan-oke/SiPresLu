# SiPresLu — Aplikasi Presensi Online Penataan di Luar Kantor (MySQL + Docker)

Aplikasi web presensi online khusus petugas penataan di luar kantor dengan validasi **titik lokasi GPS (geofencing)**, **tangkap wajah kamera + deteksi wajah + watermark koordinat & waktu**, **manajemen periode & jam presensi tertentu**, **import petugas CSV**, serta siap dijalankan di dalam **Docker** dengan database **MySQL**.

## Fitur Utama

1. **Penyimpanan Database MySQL**:
   - Menggunakan `mysql2/promise` dengan *connection pooling* dan pembuatan tabel otomatis (`employees`, `assignments`, `assignment_employees`, `attendance_logs`).
2. **Titik Lokasi GPS & Geofencing**:
   - Menghitung jarak Haversine ke titik penataan, peta interaktif (Esri World Street Map / Satelit / OpenStreetMap + radar offline).
3. **Tangkap Wajah (Face Capture)**:
   - Kamera depan WebRTC dengan panduan oval, deteksi wajah & pencahayaan, serta *watermark* Nama, NIP, Kode Penugasan, Koordinat GPS, Jarak, dan Waktu WIB.
4. **Periode & Jam Presensi Tertentu**:
   - Rentang tanggal periode (`start_date` – `end_date`) serta jendela jam Masuk & Pulang berbasis WIB (`Asia/Jakarta`).
5. **Keamanan & Manajemen Petugas**:
   - Pembatasan percobaan login (*rate limit*), header keamanan HTTP, konfirmasi modal logout & hapus, pencarian petugas, serta import/template CSV.

---

## Menjalankan di Server Production (Docker)

1. Clone dari GitHub lalu salin `.env.example` menjadi `.env`:
   ```bash
   cp .env.example .env
   nano .env
   ```
   Sesuaikan `APP_SECRET`, `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, dan `DB_NAME`:
   - Jika MySQL berjalan langsung di server host yang sama, gunakan `DB_HOST=host.docker.internal`.
   - Jika MySQL berada di container lain / jaringan Docker atau IP server terpisah, isi dengan nama service/IP server MySQL tersebut.

2. Build & jalankan container:
   ```bash
   docker compose up -d --build
   ```
   *(Atau menggunakan `docker build` & `docker run` jika server memakai Docker CLI tanpa Compose.)*

3. Cek status container & log:
   ```bash
   docker ps
   docker logs -f sipreslu-presensi
   ```

4. Pasang **Nginx Reverse Proxy + HTTPS (SSL)** di depan port `3050` agar kamera dan GPS diizinkan oleh browser.

---

## Menjalankan Lokal Tanpa Docker

```bash
npm install
# Pastikan file .env sudah berisi DB_HOST=127.0.0.1 dan kredensial MySQL lokal
npm start
```

## Pengujian Otomatis

```bash
npm test
```
