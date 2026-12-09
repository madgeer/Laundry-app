/**
 * ============================================================================
 * SISTEM PEMBAYARAN MULTI-KANAL UMKM LAUNDRY (MVP)
 * Backend / Middleware: Google Apps Script (Web App: doGet & doPost)
 * Database: Google Sheets (3 Sheet: Customers, Orders, Webhook_Logs)
 * Payment Gateway: Midtrans Snap Sandbox (Cashless: QRIS / VA / E-Wallet)
 * ============================================================================
 */

// ----------------------------------------------------------------------------
// 1. KONFIGURASI SISTEM
// ----------------------------------------------------------------------------
// Kunci sensitif WAJIB disimpan di Project Settings -> Script Properties:
//   - MIDTRANS_SERVER_KEY (wajib)
//   - MIDTRANS_CLIENT_KEY (wajib)
//   - MIDTRANS_SIGNATURE_KEY (opsional, jika terpisah dari Server Key di Midtrans)
//   - CASHIER_USERNAME (default: 'kasir')
//   - CASHIER_PASSWORD (default: '123456' -> WAJIB ganti di Script Properties!)
//   - SPREADSHEET_ID (opsional jika script sudah bound ke Google Sheets)
const CONFIG = {
  MIDTRANS_SNAP_URL: 'https://app.sandbox.midtrans.com/snap/v1/transactions',
  TIMEZONE: 'Asia/Jakarta',
  SHOP_NAME: 'UMKM Laundry Express',
  DEFAULT_USERNAME: 'kasir',
  DEFAULT_PASSWORD: '123456',
  SESSION_TTL_SECONDS: 21600, // 6 jam (batas maksimal CacheService)
  SHEETS: {
    CUSTOMERS: 'Customers',
    ORDERS: 'Orders',
    WEBHOOK_LOGS: 'Webhook_Logs'
  }
};

// Skema header 3 Sheet (Customers, Orders, Webhook_Logs)
const SHEET_HEADERS = {
  Customers: [
    'Customer_ID',
    'Name',
    'Phone',
    'Email',
    'Created_At'
  ],
  Orders: [
    'Order_ID',
    'Customer_ID',
    'Service_Type',
    'Weight_Kg',
    'Total_Price',
    'Payment_Method',
    'Payment_Status',
    'Laundry_Status',
    'Created_At',
    'Paid_At'
  ],
  Webhook_Logs: [
    'Log_ID',
    'Timestamp',
    'Order_ID',
    'Transaction_Status',
    'Fraud_Status',
    'Payment_Type',
    'Gross_Amount',
    'Signature_Valid',
    'Raw_Payload_JSON',
    'HTTP_Response_Code'
  ]
};

// Daftar layanan default UMKM Laundry (harga per kg / satuan)
const LAUNDRY_SERVICES = [
  { name: 'Cuci Komplit (Cuci + Kering + Setrika)', pricePerKg: 7000 },
  { name: 'Cuci Kering Lipat', pricePerKg: 5000 },
  { name: 'Setrika Saja', pricePerKg: 4000 },
  { name: 'Cuci Express (6 Jam)', pricePerKg: 12000 },
  { name: 'Cuci Bed Cover / Selimut', pricePerKg: 15000 }
];

// Status cucian sesuai Activity Diagram (termasuk Done & Taken)
const LAUNDRY_STATUSES = ['Antrian', 'Dicuci', 'Setrika', 'Done', 'Taken'];

// ----------------------------------------------------------------------------
// 2. HELPER KONFIGURASI & SPREADSHEET
// ----------------------------------------------------------------------------

function getServerKey_() {
  const key = PropertiesService.getScriptProperties().getProperty('MIDTRANS_SERVER_KEY');
  if (!key || key.trim() === '') {
    throw new Error('MIDTRANS_SERVER_KEY belum diatur di Project Settings -> Script Properties.');
  }
  return key.trim();
}

/**
 * Mengambil kunci untuk verifikasi SHA-512 webhook.
 * Mendukung MIDTRANS_SIGNATURE_KEY (jika akun Midtrans memisahkan Signature Key
 * di Settings -> Access Keys), dengan fallback otomatis ke MIDTRANS_SERVER_KEY.
 */
function getSignatureKey_() {
  const props = PropertiesService.getScriptProperties();
  const sigKey = props.getProperty('MIDTRANS_SIGNATURE_KEY');
  if (sigKey && sigKey.trim() !== '') {
    return sigKey.trim();
  }
  return getServerKey_();
}

function getClientKey_() {
  const key = PropertiesService.getScriptProperties().getProperty('MIDTRANS_CLIENT_KEY');
  if (!key || key.trim() === '') {
    throw new Error('MIDTRANS_CLIENT_KEY belum diatur di Project Settings -> Script Properties.');
  }
  return key.trim();
}

function getSpreadsheet_() {
  const ssId = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  if (ssId && ssId.trim() !== '') {
    return SpreadsheetApp.openById(ssId.trim());
  }
  const active = SpreadsheetApp.getActiveSpreadsheet();
  if (!active) {
    throw new Error(
      'Spreadsheet tidak ditemukan. Bind script ke Google Sheets atau atur SPREADSHEET_ID di Script Properties.'
    );
  }
  return active;
}

function getSheet_(sheetName) {
  const ss = getSpreadsheet_();
  let sheet = ss.getSheetByName(sheetName);
  if (!sheet) {
    sheet = ss.insertSheet(sheetName);
    const headers = SHEET_HEADERS[sheetName];
    if (headers) {
      sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
      sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold');
      sheet.setFrozenRows(1);
    }
  }
  return sheet;
}

/**
 * Jalankan fungsi ini sekali dari editor Apps Script untuk membuat
 * 3 sheet (Customers, Orders, Webhook_Logs) beserta header kolom.
 */
function setupDatabase() {
  const ss = getSpreadsheet_();
  Object.keys(SHEET_HEADERS).forEach(function (sheetName) {
    let sheet = ss.getSheetByName(sheetName);
    if (!sheet) {
      sheet = ss.insertSheet(sheetName);
    }
    const headers = SHEET_HEADERS[sheetName];
    const existingFirstRow = sheet.getLastRow() > 0
      ? sheet.getRange(1, 1, 1, headers.length).getValues()[0]
      : [];
    const hasHeader = existingFirstRow.some(function (cell) {
      return String(cell).trim() !== '';
    });
    if (!hasHeader) {
      sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    }
    sheet.getRange(1, 1, 1, headers.length)
      .setFontWeight('bold')
      .setBackground('#E8F0FE');
    sheet.setFrozenRows(1);
  });
  return { success: true, message: '3 Sheet database (Customers, Orders, Webhook_Logs) berhasil diinisialisasi.' };
}

function nowTimestamp_() {
  return Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM-dd HH:mm:ss');
}

function generatePrefixedId_(prefix) {
  const datePart = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyyMMdd');
  const randomPart = Math.floor(1000 + Math.random() * 9000).toString();
  return prefix + '-' + datePart + '-' + randomPart;
}

function formatRupiah_(amount) {
  const num = Number(amount) || 0;
  return 'Rp ' + num.toFixed(0).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

// ----------------------------------------------------------------------------
// 3. WEB APP ENTRY POINTS: doGet & doPost
// ----------------------------------------------------------------------------

function doGet(e) {
  const template = HtmlService.createTemplateFromFile('index');
  template.clientKey = getClientKey_();
  template.shopName = CONFIG.SHOP_NAME;
  return template
    .evaluate()
    .setTitle(CONFIG.SHOP_NAME + ' - Kasir Laundry')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/**
 * Helper untuk memuat file HTML parsial (styles.html & script.html)
 * ke dalam index.html menggunakan scriptlet <?!= include('...'); ?>.
 */
function include(filename) {
  return HtmlService.createHtmlOutputFromFile(filename).getContent();
}

/**
 * Endpoint Webhook Midtrans (HTTP Notification URL).
 * Kontrol Proses Berurutan:
 *   1. Aktifkan LockService.getScriptLock()
 *   2. Verifikasi signature_key SHA-512 (jika tidak valid -> log 403 & stop)
 *   3. Gerbang Idempotensi / De-duping (cek apakah Orders sudah Paid)
 *   4. Data Mapping & Transformasi (status, gross_amount -> number)
 *   5. Data Lineage (simpan raw JSON ke Webhook_Logs)
 *   6. Kirim email nota digital via MailApp.sendEmail()
 *   7. Lepas lock & kembalikan ContentService.createTextOutput("OK") (HTTP 200)
 */
function doPost(e) {
  const lock = LockService.getScriptLock();
  let lockAcquired = false;

  try {
    // 1. Aktifkan LockService.getScriptLock()
    lock.waitLock(30000);
    lockAcquired = true;

    const rawBody = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';
    let payload = {};
    try {
      payload = JSON.parse(rawBody);
    } catch (parseErr) {
      logWebhook_({
        orderId: '',
        transactionStatus: 'INVALID_JSON',
        fraudStatus: '',
        paymentType: '',
        grossAmount: 0,
        signatureValid: false,
        rawPayloadJson: rawBody,
        httpResponseCode: 400
      });
      return ContentService.createTextOutput('Invalid JSON Payload');
    }

    const orderId = String(payload.order_id || '').trim();
    const statusCode = String(payload.status_code || '').trim();
    const grossAmountRaw = String(payload.gross_amount || '').trim();
    const incomingSignature = String(payload.signature_key || '').trim();
    const transactionStatus = String(payload.transaction_status || '').trim().toLowerCase();
    const fraudStatus = String(payload.fraud_status || '').trim().toLowerCase();
    const paymentType = String(payload.payment_type || '').trim();
    const rawPayloadJson = JSON.stringify(payload);
    const grossAmountNum = parseFloat(grossAmountRaw) || 0;

    // 2. Verifikasi signature_key SHA-512
    const serverKey = getSignatureKey_();
    const expectedSignature = computeSha512Hex_(
      orderId + statusCode + grossAmountRaw + serverKey
    );
    const isSignatureValid =
      incomingSignature !== '' &&
      incomingSignature.toLowerCase() === expectedSignature.toLowerCase();

    if (!isSignatureValid) {
      logWebhook_({
        orderId: orderId,
        transactionStatus: transactionStatus,
        fraudStatus: fraudStatus,
        paymentType: paymentType,
        grossAmount: grossAmountNum,
        signatureValid: false,
        rawPayloadJson: rawPayloadJson,
        httpResponseCode: 403
      });
      return ContentService.createTextOutput('Forbidden: Invalid Signature');
    }

    // 3. Gerbang Idempotensi (De-duping)
    const orderRecord = orderId.indexOf('ORD-') === 0 ? findOrderById_(orderId) : null;
    if (orderRecord) {
      const currentStatus = String(orderRecord.data.Payment_Status || '').trim();
      if (currentStatus === 'Paid' || currentStatus === 'Settlement') {
        logWebhook_({
          orderId: orderId,
          transactionStatus: transactionStatus,
          fraudStatus: fraudStatus,
          paymentType: paymentType,
          grossAmount: grossAmountNum,
          signatureValid: true,
          rawPayloadJson: rawPayloadJson,
          httpResponseCode: 200
        });
        return ContentService.createTextOutput('OK');
      }
    }

    // 4. Data Mapping & Transformasi
    let mappedOrderStatus = null;
    let shouldSendReceipt = false;
    let receiptContext = null;

    const isSuccessPayment =
      transactionStatus === 'settlement' ||
      (transactionStatus === 'capture' && fraudStatus === 'accept');
    const isFailedPayment =
      transactionStatus === 'deny' ||
      transactionStatus === 'expire' ||
      transactionStatus === 'cancel';

    if (isSuccessPayment) {
      mappedOrderStatus = 'Paid';
    } else if (isFailedPayment) {
      mappedOrderStatus = 'Failed';
    }

    const now = nowTimestamp_();

    if (orderRecord && mappedOrderStatus) {
      const ordersSheet = getSheet_(CONFIG.SHEETS.ORDERS);
      // Kolom Orders: 7 = Payment_Status, 10 = Paid_At
      ordersSheet.getRange(orderRecord.rowIndex, 7).setValue(mappedOrderStatus);
      if (mappedOrderStatus === 'Paid') {
        ordersSheet.getRange(orderRecord.rowIndex, 10).setValue(now);
        const customer = findCustomerById_(orderRecord.data.Customer_ID);
        if (customer) {
          shouldSendReceipt = true;
          receiptContext = {
            type: 'ORDER_PAID',
            customer: customer.data,
            transactionId: orderId,
            serviceType: orderRecord.data.Service_Type,
            weightKg: orderRecord.data.Weight_Kg,
            amount: grossAmountNum || Number(orderRecord.data.Total_Price),
            paymentMethod: 'Cashless (' + (paymentType || 'Midtrans') + ')',
            paidAt: now
          };
        }
      }
    }

    // 5. Data Lineage: Simpan seluruh raw JSON ke Webhook_Logs
    logWebhook_({
      orderId: orderId,
      transactionStatus: transactionStatus,
      fraudStatus: fraudStatus,
      paymentType: paymentType,
      grossAmount: grossAmountNum,
      signatureValid: true,
      rawPayloadJson: rawPayloadJson,
      httpResponseCode: 200
    });

    // 6. Kirim email nota digital ke pelanggan via MailApp.sendEmail()
    if (shouldSendReceipt && receiptContext) {
      sendCustomerEmailSafe_(receiptContext);
    }

    // 7. Kembalikan HTTP 200 OK
    return ContentService.createTextOutput('OK');
  } catch (err) {
    Logger.log('Webhook doPost error: ' + err.stack);
    return ContentService.createTextOutput('OK');
  } finally {
    if (lockAcquired) {
      lock.releaseLock();
    }
  }
}

// ----------------------------------------------------------------------------
// 4. KRIPTOGRAFI & WEBHOOK LOGGER
// ----------------------------------------------------------------------------

function computeSha512Hex_(input) {
  const digest = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_512,
    input,
    Utilities.Charset.UTF_8
  );
  return digest
    .map(function (byteVal) {
      const unsigned = byteVal < 0 ? byteVal + 256 : byteVal;
      const hex = unsigned.toString(16);
      return hex.length === 1 ? '0' + hex : hex;
    })
    .join('');
}

function logWebhook_(logData) {
  const sheet = getSheet_(CONFIG.SHEETS.WEBHOOK_LOGS);
  const logId = generatePrefixedId_('LOG');
  const row = [
    logId,
    nowTimestamp_(),
    logData.orderId || '',
    logData.transactionStatus || '',
    logData.fraudStatus || '',
    logData.paymentType || '',
    Number(logData.grossAmount) || 0,
    logData.signatureValid ? 'TRUE' : 'FALSE',
    logData.rawPayloadJson || '{}',
    Number(logData.httpResponseCode) || 200
  ];
  sheet.appendRow(row);
}

// ----------------------------------------------------------------------------
// 5. INTEGRASI MIDTRANS SNAP SANDBOX
// ----------------------------------------------------------------------------

function requestMidtransSnapToken_(params) {
  const serverKey = getServerKey_();
  const authHeader = 'Basic ' + Utilities.base64Encode(serverKey + ':');

  const requestBody = {
    transaction_details: {
      order_id: params.orderId,
      gross_amount: Math.round(Number(params.grossAmount))
    },
    item_details: params.itemDetails,
    customer_details: {
      first_name: params.customer.Name,
      email: params.customer.Email,
      phone: params.customer.Phone
    }
  };

  const options = {
    method: 'post',
    contentType: 'application/json',
    headers: {
      Accept: 'application/json',
      Authorization: authHeader
    },
    payload: JSON.stringify(requestBody),
    muteHttpExceptions: true
  };

  const response = UrlFetchApp.fetch(CONFIG.MIDTRANS_SNAP_URL, options);
  const statusCode = response.getResponseCode();
  const responseText = response.getContentText();
  let parsed = {};
  try {
    parsed = JSON.parse(responseText);
  } catch (e) {
    throw new Error('Respons Midtrans tidak valid (HTTP ' + statusCode + '): ' + responseText);
  }

  if (statusCode < 200 || statusCode >= 300 || !parsed.token) {
    const errMsg = parsed.error_messages
      ? parsed.error_messages.join(', ')
      : responseText;
    throw new Error('Gagal mendapatkan Snap Token Midtrans: ' + errMsg);
  }

  return {
    token: parsed.token,
    redirectUrl: parsed.redirect_url || ''
  };
}

// ----------------------------------------------------------------------------
// 6. NOTIFIKASI EMAIL NOTA & STATUS SELESAI (MailApp)
// ----------------------------------------------------------------------------

function sendCustomerEmailSafe_(ctx) {
  try {
    if (!ctx || !ctx.customer || !ctx.customer.Email) {
      return;
    }
    const email = String(ctx.customer.Email).trim();
    if (email.indexOf('@') === -1) {
      return;
    }

    let subject = '';
    let plainBody = '';
    let htmlBody = '';

    if (ctx.type === 'ORDER_PAID') {
      subject = '[' + CONFIG.SHOP_NAME + '] Nota Pembayaran ' + ctx.transactionId;
      plainBody =
        'Halo ' + ctx.customer.Name + ',\n\n' +
        'Terima kasih telah menggunakan layanan ' + CONFIG.SHOP_NAME + '.\n' +
        'Berikut rincian nota digital Anda:\n' +
        '- ID Pesanan   : ' + ctx.transactionId + '\n' +
        '- Layanan      : ' + ctx.serviceType + '\n' +
        '- Berat        : ' + ctx.weightKg + ' Kg\n' +
        '- Total Bayar  : ' + formatRupiah_(ctx.amount) + '\n' +
        '- Metode Bayar : ' + ctx.paymentMethod + '\n' +
        '- Status       : LUNAS (PAID)\n' +
        '- Waktu Bayar  : ' + ctx.paidAt + '\n\n' +
        'Terima kasih,\n' + CONFIG.SHOP_NAME;

      htmlBody =
        '<div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto;border:1px solid #dcdcd6;border-radius:10px;overflow:hidden;">' +
        '<div style="background:#1d4ed8;color:#fff;padding:16px 20px;">' +
        '<h2 style="margin:0;font-size:18px;">' + CONFIG.SHOP_NAME + '</h2>' +
        '<p style="margin:4px 0 0;font-size:13px;opacity:0.9;">Nota Pembayaran Digital</p>' +
        '</div>' +
        '<div style="padding:20px;color:#18181b;font-size:14px;">' +
        '<p>Halo <strong>' + escapeHtml_(ctx.customer.Name) + '</strong>,</p>' +
        '<p>Pembayaran pesanan laundry Anda telah kami terima.</p>' +
        '<table style="width:100%;border-collapse:collapse;margin:14px 0;">' +
        '<tr><td style="padding:6px 0;color:#52525b;">ID Pesanan</td><td style="padding:6px 0;text-align:right;font-weight:bold;">' + escapeHtml_(ctx.transactionId) + '</td></tr>' +
        '<tr><td style="padding:6px 0;color:#52525b;">Layanan</td><td style="padding:6px 0;text-align:right;">' + escapeHtml_(ctx.serviceType) + '</td></tr>' +
        '<tr><td style="padding:6px 0;color:#52525b;">Berat</td><td style="padding:6px 0;text-align:right;">' + escapeHtml_(ctx.weightKg) + ' Kg</td></tr>' +
        '<tr><td style="padding:6px 0;color:#52525b;">Metode Pembayaran</td><td style="padding:6px 0;text-align:right;">' + escapeHtml_(ctx.paymentMethod) + '</td></tr>' +
        '<tr><td style="padding:6px 0;color:#52525b;">Waktu Bayar</td><td style="padding:6px 0;text-align:right;">' + escapeHtml_(ctx.paidAt) + '</td></tr>' +
        '<tr style="border-top:1px solid #dcdcd6;"><td style="padding:10px 0;font-weight:bold;">Total Dibayar</td><td style="padding:10px 0;text-align:right;font-weight:bold;color:#15803d;font-size:16px;">' + formatRupiah_(ctx.amount) + '</td></tr>' +
        '</table>' +
        '<p style="margin-top:16px;font-size:12px;color:#52525b;">Simpan email ini sebagai bukti pembayaran resmi.</p>' +
        '</div></div>';
    } else if (ctx.type === 'ORDER_DONE') {
      subject = '[' + CONFIG.SHOP_NAME + '] Cucian Anda Sudah Selesai (' + ctx.transactionId + ')';
      plainBody =
        'Halo ' + ctx.customer.Name + ',\n\n' +
        'Kabar baik! Cucian Anda sudah selesai (Done) dan siap diambil di ' + CONFIG.SHOP_NAME + '.\n' +
        '- ID Pesanan : ' + ctx.transactionId + '\n' +
        '- Layanan    : ' + ctx.serviceType + ' (' + ctx.weightKg + ' Kg)\n' +
        '- Status     : DONE (Siap Diambil)\n\n' +
        'Silakan tunjukkan ID Pesanan saat mengambil cucian.\nTerima kasih,\n' + CONFIG.SHOP_NAME;

      htmlBody =
        '<div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto;border:1px solid #dcdcd6;border-radius:10px;overflow:hidden;">' +
        '<div style="background:#15803d;color:#fff;padding:16px 20px;">' +
        '<h2 style="margin:0;font-size:18px;">' + CONFIG.SHOP_NAME + '</h2>' +
        '<p style="margin:4px 0 0;font-size:13px;opacity:0.9;">Cucian Selesai &amp; Siap Diambil</p>' +
        '</div>' +
        '<div style="padding:20px;color:#18181b;font-size:14px;">' +
        '<p>Halo <strong>' + escapeHtml_(ctx.customer.Name) + '</strong>,</p>' +
        '<p>Cucian Anda dengan ID <strong>' + escapeHtml_(ctx.transactionId) + '</strong> (' + escapeHtml_(ctx.serviceType) + ', ' + escapeHtml_(ctx.weightKg) + ' Kg) sudah <strong>selesai (Done)</strong> dan siap diambil.</p>' +
        '<p style="margin-top:14px;color:#52525b;">Silakan datang ke outlet dan tunjukkan nomor pesanan ini saat pengambilan.</p>' +
        '</div></div>';
    }

    if (subject) {
      MailApp.sendEmail({
        to: email,
        subject: subject,
        body: plainBody,
        htmlBody: htmlBody
      });
    }
  } catch (mailErr) {
    Logger.log('Gagal mengirim email: ' + mailErr.message);
  }
}

function escapeHtml_(str) {
  return String(str === null || str === undefined ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ----------------------------------------------------------------------------
// 7. QUERY & LOOKUP HELPER (3 SHEETS)
// ----------------------------------------------------------------------------

function readSheetObjects_(sheetName) {
  const sheet = getSheet_(sheetName);
  const lastRow = sheet.getLastRow();
  const headers = SHEET_HEADERS[sheetName];
  if (lastRow < 2) {
    return [];
  }
  const values = sheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
  return values.map(function (row, idx) {
    const obj = {};
    headers.forEach(function (h, colIdx) {
      let val = row[colIdx];
      if (val instanceof Date || Object.prototype.toString.call(val) === '[object Date]') {
        val = Utilities.formatDate(val, CONFIG.TIMEZONE, 'yyyy-MM-dd HH:mm:ss');
      }
      obj[h] = val;
    });
    return { rowIndex: idx + 2, data: obj };
  });
}

function findCustomerById_(customerId) {
  const rows = readSheetObjects_(CONFIG.SHEETS.CUSTOMERS);
  for (let i = 0; i < rows.length; i++) {
    if (String(rows[i].data.Customer_ID).trim() === String(customerId).trim()) {
      return rows[i];
    }
  }
  return null;
}

function findOrderById_(orderId) {
  const rows = readSheetObjects_(CONFIG.SHEETS.ORDERS);
  for (let i = 0; i < rows.length; i++) {
    if (String(rows[i].data.Order_ID).trim() === String(orderId).trim()) {
      return rows[i];
    }
  }
  return null;
}

// ----------------------------------------------------------------------------
// 8. AUTENTIKASI KASIR (SERVER-SIDE SESSION VIA CacheService)
// ----------------------------------------------------------------------------

function getCashierCredentials_() {
  const props = PropertiesService.getScriptProperties();
  const username = (props.getProperty('CASHIER_USERNAME') || CONFIG.DEFAULT_USERNAME).trim();
  const password = (props.getProperty('CASHIER_PASSWORD') || CONFIG.DEFAULT_PASSWORD).trim();
  return { username: username, password: password };
}

function requireAuth_(token) {
  const cleanToken = String(token || '').trim();
  if (!cleanToken) {
    return null;
  }
  const cache = CacheService.getScriptCache();
  const user = cache.get('SESSION_' + cleanToken);
  if (!user) {
    return null;
  }
  // Perpanjang sesi aktif
  cache.put('SESSION_' + cleanToken, user, CONFIG.SESSION_TTL_SECONDS);
  return user;
}

function loginCashier(username, password) {
  const inputUser = String(username || '').trim();
  const inputPass = String(password || '').trim();
  if (!inputUser || !inputPass) {
    return { success: false, message: 'Username dan PIN / Password wajib diisi.' };
  }

  const creds = getCashierCredentials_();
  if (inputUser.toLowerCase() !== creds.username.toLowerCase() || inputPass !== creds.password) {
    return { success: false, message: 'Username atau PIN / Password salah.' };
  }

  const token = Utilities.getUuid() + '-' + Utilities.getUuid();
  CacheService.getScriptCache().put('SESSION_' + token, creds.username, CONFIG.SESSION_TTL_SECONDS);

  return {
    success: true,
    token: token,
    username: creds.username,
    message: 'Berhasil masuk sebagai ' + creds.username + '.'
  };
}

function logoutCashier(token) {
  const cleanToken = String(token || '').trim();
  if (cleanToken) {
    CacheService.getScriptCache().remove('SESSION_' + cleanToken);
  }
  return { success: true, message: 'Anda telah keluar.' };
}

// ----------------------------------------------------------------------------
// 9. API UNTUK FRONTEND (google.script.run - WAJIB TERAUTENTIKASI)
// ----------------------------------------------------------------------------

/**
 * Mengambil seluruh data awal untuk dashboard frontend (dalam JSON string).
 */
function getDashboardData(token) {
  try {
    const user = requireAuth_(token);
    if (!user) {
      return JSON.stringify({
        success: false,
        unauthorized: true,
        message: 'Silakan masuk terlebih dahulu.'
      });
    }

    const customers = readSheetObjects_(CONFIG.SHEETS.CUSTOMERS).map(function (r) {
      return r.data;
    });
    const orders = readSheetObjects_(CONFIG.SHEETS.ORDERS)
      .map(function (r) {
        return r.data;
      })
      .reverse();
    const webhookLogs = readSheetObjects_(CONFIG.SHEETS.WEBHOOK_LOGS)
      .map(function (r) {
        return r.data;
      })
      .reverse()
      .slice(0, 100);

    return JSON.stringify({
      success: true,
      username: user,
      services: LAUNDRY_SERVICES,
      laundryStatuses: LAUNDRY_STATUSES,
      customers: customers,
      orders: orders,
      webhookLogs: webhookLogs
    });
  } catch (err) {
    return JSON.stringify({
      success: false,
      message: 'Error backend getDashboardData: ' + err.message
    });
  }
}

/**
 * Menambahkan pelanggan baru ke sheet Customers.
 */
function createCustomer(payload, token) {
  if (!requireAuth_(token)) {
    return { success: false, unauthorized: true, message: 'Sesi habis. Silakan masuk kembali.' };
  }

  const name = String(payload.name || '').trim();
  const phone = String(payload.phone || '').trim();
  const email = String(payload.email || '').trim();

  if (!name || !phone || !email) {
    return { success: false, message: 'Nama, No. HP, dan Email wajib diisi.' };
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const sheet = getSheet_(CONFIG.SHEETS.CUSTOMERS);
    const customerId = generatePrefixedId_('CUST');
    const createdAt = nowTimestamp_();
    // Customers: Customer_ID | Name | Phone | Email | Created_At
    sheet.appendRow([customerId, name, phone, email, createdAt]);
    return {
      success: true,
      message: 'Pelanggan ' + name + ' berhasil didaftarkan.',
      customer: {
        Customer_ID: customerId,
        Name: name,
        Phone: phone,
        Email: email,
        Created_At: createdAt
      }
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Membuat pesanan laundry baru dengan 2 metode pembayaran (sesuai Activity Diagram):
 *   1. 'Cash'     -> langsung simpan Paid tanpa Midtrans, kirim nota via MailApp
 *   2. 'Midtrans' -> Cashless (QRIS/VA/E-Wallet), prefiks ORD-YYYYMMDD-xxxx, request Snap Token
 */
function createOrder(payload, token) {
  if (!requireAuth_(token)) {
    return { success: false, unauthorized: true, message: 'Sesi habis. Silakan masuk kembali.' };
  }

  const customerId = String(payload.customerId || '').trim();
  const serviceType = String(payload.serviceType || '').trim();
  const weightKg = parseFloat(payload.weightKg);
  const totalPrice = Math.round(parseFloat(payload.totalPrice));
  const paymentMethod = String(payload.paymentMethod || '').trim(); // 'Cash' | 'Midtrans'

  if (!customerId || !serviceType || isNaN(weightKg) || weightKg <= 0 || isNaN(totalPrice) || totalPrice <= 0) {
    return { success: false, message: 'Data pesanan tidak valid. Pastikan pelanggan, layanan, berat, dan total harga terisi benar.' };
  }

  if (['Cash', 'Midtrans'].indexOf(paymentMethod) === -1) {
    return { success: false, message: 'Metode pembayaran harus Cash atau Cashless (Midtrans).' };
  }

  const orderId = generatePrefixedId_('ORD');
  const now = nowTimestamp_();

  // --- METODE 1: PEMBAYARAN TUNAI (CASH) ---
  if (paymentMethod === 'Cash') {
    const lock = LockService.getScriptLock();
    lock.waitLock(15000);
    try {
      const customerRecord = findCustomerById_(customerId);
      if (!customerRecord) {
        return { success: false, message: 'Pelanggan tidak ditemukan.' };
      }

      const ordersSheet = getSheet_(CONFIG.SHEETS.ORDERS);
      ordersSheet.appendRow([
        orderId,
        customerId,
        serviceType,
        weightKg,
        totalPrice,
        'Cash',
        'Paid',
        'Antrian',
        now,
        now
      ]);

      sendCustomerEmailSafe_({
        type: 'ORDER_PAID',
        customer: customerRecord.data,
        transactionId: orderId,
        serviceType: serviceType,
        weightKg: weightKg,
        amount: totalPrice,
        paymentMethod: 'Tunai (Cash)',
        paidAt: now
      });

      return {
        success: true,
        paymentMethod: 'Cash',
        orderId: orderId,
        message: 'Pesanan tunai ' + orderId + ' berhasil dicatat (Lunas) dan nota dikirim.'
      };
    } finally {
      lock.releaseLock();
    }
  }

  // --- METODE 2: PEMBAYARAN CASHLESS (MIDTRANS SNAP SANDBOX) ---
  const customerRecord = findCustomerById_(customerId);
  if (!customerRecord) {
    return { success: false, message: 'Pelanggan tidak ditemukan.' };
  }

  try {
    const snap = requestMidtransSnapToken_({
      orderId: orderId,
      grossAmount: totalPrice,
      customer: customerRecord.data,
      itemDetails: [
        {
          id: orderId,
          price: totalPrice,
          quantity: 1,
          name: (serviceType + ' (' + weightKg + 'kg)').substring(0, 50)
        }
      ]
    });

    const lock = LockService.getScriptLock();
    lock.waitLock(15000);
    try {
      const ordersSheet = getSheet_(CONFIG.SHEETS.ORDERS);
      ordersSheet.appendRow([
        orderId,
        customerId,
        serviceType,
        weightKg,
        totalPrice,
        'Midtrans',
        'Pending',
        'Antrian',
        now,
        ''
      ]);
    } finally {
      lock.releaseLock();
    }

    return {
      success: true,
      paymentMethod: 'Midtrans',
      orderId: orderId,
      snapToken: snap.token,
      redirectUrl: snap.redirectUrl,
      message: 'Snap Token berhasil dibuat untuk pesanan ' + orderId
    };
  } catch (err) {
    return { success: false, message: err.message };
  }
}

/**
 * Memperbarui status operasional laundry (Antrian -> Dicuci -> Setrika -> Done -> Taken).
 * Jika diubah menjadi 'Done', otomatis kirim email notifikasi selesai ke pelanggan.
 */
function updateLaundryStatus(orderId, newStatus, token) {
  if (!requireAuth_(token)) {
    return { success: false, unauthorized: true, message: 'Sesi habis. Silakan masuk kembali.' };
  }

  if (LAUNDRY_STATUSES.indexOf(newStatus) === -1) {
    return { success: false, message: 'Status laundry tidak valid.' };
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const orderRecord = findOrderById_(orderId);
    if (!orderRecord) {
      return { success: false, message: 'Pesanan tidak ditemukan.' };
    }
    const previousStatus = String(orderRecord.data.Laundry_Status || '').trim();
    const ordersSheet = getSheet_(CONFIG.SHEETS.ORDERS);
    // Kolom Orders: 8 = Laundry_Status
    ordersSheet.getRange(orderRecord.rowIndex, 8).setValue(newStatus);

    // Kirim notifikasi email saat status ditandai selesai (Done)
    if (newStatus === 'Done' && previousStatus !== 'Done') {
      const customer = findCustomerById_(orderRecord.data.Customer_ID);
      if (customer) {
        sendCustomerEmailSafe_({
          type: 'ORDER_DONE',
          customer: customer.data,
          transactionId: orderId,
          serviceType: orderRecord.data.Service_Type,
          weightKg: orderRecord.data.Weight_Kg
        });
      }
    }

    return {
      success: true,
      message:
        newStatus === 'Done'
          ? 'Cucian ' + orderId + ' ditandai selesai (Done) & notifikasi dikirim ke pelanggan.'
          : 'Status cucian ' + orderId + ' diperbarui ke ' + newStatus + '.'
    };
  } finally {
    lock.releaseLock();
  }
}
