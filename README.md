# Sistem Pembayaran Multi-Kanal UMKM Laundry (MVP)

Aplikasi web MVP berbasis arsitektur **low-cost serverless** menggunakan **Google Apps Script (Web App)**, **Google Sheets**, dan **Midtrans Snap Sandbox** dengan antarmuka **mobile-first** yang bersih dan mudah digunakan.

## Struktur File
- `Code.gs` — Backend / Middleware Google Apps Script (`doGet`, `doPost` webhook, `include()`, Midtrans Snap API, pembayaran Cash & Cashless, SHA-512 signature check, idempotency gate, `LockService`, `MailApp` untuk nota digital & notifikasi cucian selesai).
- `index.html` — Struktur HTML5 utama yang mengimpor CSS & JS via `<?!= include('styles'); ?>` dan `<?!= include('script'); ?>`.
- `styles.html` — Stylesheet CSS3 mobile-first (kontras tinggi, teks & tombol besar).
- `script.html` — Logika frontend Vanilla JS & integrasi Midtrans Snap.js.
- `appsscript.json` — Manifest Google Apps Script (V8 runtime, timezone `Asia/Jakarta`, OAuth scopes).
- `ACTIVITY_DIAGRAM.md` — Activity Diagram alur operasional (PlantUML & Mermaid).

## Skema Database (3 Sheet di Google Sheets)
Jalankan fungsi `setupDatabase()` sekali di editor Apps Script untuk membuat 3 tab berikut secara otomatis:
1. **`Customers`**: `Customer_ID | Name | Phone | Email | Created_At`
2. **`Orders`**: `Order_ID | Customer_ID | Service_Type | Weight_Kg | Total_Price | Payment_Method | Payment_Status | Laundry_Status | Created_At | Paid_At`
3. **`Webhook_Logs`**: `Log_ID | Timestamp | Order_ID | Transaction_Status | Fraud_Status | Payment_Type | Gross_Amount | Signature_Valid | Raw_Payload_JSON | HTTP_Response_Code`

## Alur Bisnis (Sesuai Activity Diagram)
1. **Catat Pesanan Baru (`ORD-YYYYMMDD-xxxx`)**: Kasir memilih/mencari pelanggan, memilih layanan, memasukkan berat cucian (`Kg`), lalu memilih metode pembayaran:
   - **Cash (Tunai)**: Langsung tercatat `Paid` di `Orders` dan mengirim nota digital via `MailApp`.
   - **Cashless (Midtrans — QRIS / VA / E-Wallet)**: Backend meminta Snap Token Sandbox, menampilkan pop-up Snap, dan menerima status lunas otomatis via Webhook `doPost(e)` (verifikasi SHA-512, idempotensi, data lineage di `Webhook_Logs`, lalu kirim nota digital via `MailApp`).
2. **Proses Cucian & Notifikasi Selesai**:
   - Status cucian: `Antrian` → `Dicuci` → `Setrika` → **`Done`** → **`Taken`**.
   - Saat kasir menandai cucian **`Done`**, sistem otomatis mengirim email notifikasi cucian selesai & siap diambil ke pelanggan.
   - Saat pelanggan mengambil cucian, kasir menandai **`Taken`**.

## Panduan Setup & Deployment
1. Salin `Code.gs`, `index.html`, `styles.html`, `script.html`, dan `appsscript.json` ke editor Apps Script yang terikat ke Google Spreadsheet.
2. Di **Project Settings → Script Properties**, atur:
   - `MIDTRANS_SERVER_KEY`
   - `MIDTRANS_CLIENT_KEY`
   - `MIDTRANS_SIGNATURE_KEY` *(opsional, jika terpisah dari Server Key di Midtrans Dashboard)*
   - `CASHIER_USERNAME` *(default: `kasir`)*
   - `CASHIER_PASSWORD` *(default: `123456` — wajib diganti dengan PIN/password kuat)*
3. Jalankan fungsi `setupDatabase()` sekali. *(Catatan: jika sebelumnya sudah ada tab `Customers` dengan kolom `Current_Balance` atau tab `Deposits`, hapus kolom `Current_Balance` dan tab `Deposits` agar sesuai skema 3 sheet terbaru).*
4. **Deploy → Manage deployments → Edit → `New version` → Deploy** (`Execute as: Me`, `Who has access: Anyone`).
5. Pasang Web App URL (`/exec`) di **Midtrans Dashboard Sandbox → Settings → Configuration → Payment Notification URL**.
