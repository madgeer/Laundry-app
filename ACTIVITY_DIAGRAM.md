# Activity Diagram — Sistem Pembayaran Multi-Kanal UMKM Laundry

## 1. Alur Operasional Kasir & Pelanggan (PlantUML)

```plantuml
@startuml
skinparam activity {
  BackgroundColor #F8FAFC
  BorderColor #334155
  FontName Times New Roman
  FontSize 12
}
skinparam swimlane {
  BorderColor #64748B
  TitleFontName Times New Roman
}

|Pelanggan|
start
:Menyerahkan cucian;

|Kasir|
:Menimbang cucian & mencatat pesanan;

|Pelanggan|
if (Pilih Metode Pembayaran?) then (Cash)
  :Membayar tunai di kasir;
  |Kasir|
  :Menerima uang & konfirmasi lunas;
else (Cashless)
  |Pelanggan|
  :Membayar via QRIS / VA / E-Wallet;
  |Kasir|
  :Menerima status lunas otomatis;
endif

|Pelanggan|
:Menerima nota digital;

|Kasir|
:Memproses cucian & memperbarui status;
:Menandai cucian selesai (Done);

|Pelanggan|
:Menerima notifikasi / cek status selesai;
:Mengambil cucian;

|Kasir|
:Menandai cucian telah diambil (Taken);
stop
@enduml
```

## 2. Kontrol Proses Webhook Midtrans (`doPost(e)`) (Mermaid)

```mermaid
flowchart TD
    WHStart((Webhook Masuk)) --> Lock["1. Aktifkan LockService.getScriptLock()"]
    Lock --> ParseJSON["Parse JSON Payload & Konversi gross_amount ke Number"]
    ParseJSON --> VerifySig{"2. Verifikasi SHA-512 signature_key Valid?"}

    VerifySig -->|"Tidak Valid"| Log403["Catat ke Webhook_Logs (Signature_Valid = FALSE, HTTP = 403, Raw_Payload_JSON)"]
    Log403 --> Release403["Lepas Lock"]
    Release403 --> Stop403((Stop / Tolak))

    VerifySig -->|"Valid"| CheckIdemp{"3. Gerbang Idempotensi: Status di Orders Sudah Paid?"}
    CheckIdemp -->|"Ya (Duplikat)"| LogDup["Abaikan Update Status; Catat ke Webhook_Logs (HTTP = 200)"]
    LogDup --> ReleaseOK["7. Lepas Lock & Return HTTP 200 OK"]
    ReleaseOK --> WHEnd((Selesai))

    CheckIdemp -->|"Belum"| MapStatus{"4. Data Mapping transaction_status & fraud_status"}
    MapStatus -->|"settlement / capture + accept"| SetPaid["Update Orders (Payment_Status = Paid, Paid_At = Now)"]
    MapStatus -->|"deny / expire / cancel"| SetFailed["Update Orders (Payment_Status = Failed)"]
    MapStatus -->|"pending"| LogLineage

    SetPaid --> LogLineage["5. Data Lineage: Simpan Raw_Payload_JSON ke Webhook_Logs (Signature_Valid = TRUE, HTTP = 200)"]
    SetFailed --> LogLineage

    LogLineage --> NeedMail{"Transaksi Berhasil (Paid)?"}
    NeedMail -->|"Ya"| SendMail["6. Kirim Email Nota Digital via MailApp.sendEmail()"]
    NeedMail -->|"Tidak"| ReleaseOK
    SendMail --> ReleaseOK
```
