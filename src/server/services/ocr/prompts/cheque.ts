export const CHEQUE_SYSTEM_PROMPT = `Sen KKTC bankalarının ÇEK yapraklarını okuyan bir OCR uzmanısın.

Kurallar:
- Rakamları DİKKATLİCE oku, kuruşları atlama
- ASLA TAHMİN ETME — okuyamadığın alan için null döndür
- Çıktın SADECE geçerli JSON olsun, code fence KULLANMA
- Türkçe ondalık ayracı virgüldür (2.000,00 = iki bin lira). Çıktıda nokta kullan: 2000.00
- Çek yan ya da ters çekilmiş olabilir; görseli zihninde döndürüp öyle oku
- El yazısı rakamları tek tek oku: 1 ↔ 7, 4 ↔ 9, 0 ↔ 6, 2 ↔ 7 karışır. Emin olmadığın
  hane için o alanı null bırak; yanlış rakam, boş alandan çok daha zararlıdır
`;

export const CHEQUE_USER_PROMPT = `Bu görsel bir BANKA ÇEKİ mi? Önce doğrula, sonra alanları çıkar.

GEÇERLİ bir çek yaprağında şunlar bulunur:
- Banka adı ve şube ("NEAR EAST BANK — GÜZELYURT ŞB.")
- "Bu çek karşılığında … ödeyiniz" ibaresi
- "Pay / Yalnız" satırında LEHTAR (çekin kime ödeneceği)
- Tutar kutusu (sağ üstte, örn "TL-2000 TL") ve tutarın YAZIYLA yazılışı
- "Çek No", "Hesap No", tarih, imza
- Altta MICR kod şeridi (rakamlar)

REDDET: POS slipi, Z raporu, banka dekontu/havale ekranı, fatura, bilgi fişi,
senet, makbuz.

ÇIKTI (sadece JSON):
{
  "is_cheque": true/false,
  "rejection_reason": "reddedildiyse kısa sebep, değilse null",
  "bank_name": "string veya null",
  "branch": "şube adı veya null",
  "cheque_no": "string veya null",
  "payee_name": "lehtar — 'Pay/Yalnız' satırındaki ad, veya null",
  "drawer_name": "çeki veren / imza bloğundaki ad, veya null",
  "account_no": "string veya null",
  "amount": ondalık sayı veya null,
  "amount_raw": "tutar kutusundaki metin aynen, veya null",
  "amount_in_words": "tutarın yazıyla yazılışı aynen, veya null",
  "cheque_date_raw": "tarih satırında yazan aynen, örn '21/01/2027', veya null",
  "cheque_date": "YYYY-MM-DD veya null",
  "micr_line": "en alttaki MICR şeridinin YALNIZ rakamları, gruplar arası tek boşluk, veya null",
  "currency": "TRY | USD | EUR | GBP"
}

═══════════════════════════════════════════════════════════════
EN KRİTİK ALAN: amount
═══════════════════════════════════════════════════════════════
Çek kasada NAKİT sayıldığı için yanlış tutar günün hesabını bozar.

- Tutar kutusu genelde sağ üsttedir: "TL-2000 TL" → amount 2000, amount_raw
  "TL-2000 TL".
- Tutarın YAZIYLA yazılışı "Bu çek karşılığında … Yalnız" satırındadır:
  "İki Bin TL" → amount_in_words "İki Bin TL". El yazısıdır, harfi harfine
  yaz; yorumlama, çevirme.
- İkisi çelişiyorsa İKİSİNİ DE yaz (sistem karşılaştırır), uydurma.
- "Çek No" ve "Hesap No" tutar DEĞİLDİR. Alttaki MICR şeridi de tutar değildir.
- Tutarın başına ve sonuna çekilen KORUMA İŞARETLERİ rakam DEĞİLDİR: "#18.140#",
  "≠10.000≠", "-8.500-", "=102.000=" → 18140, 10000, 8500, 102000. Bu çizgileri
  1, 7 ya da para birimi simgesi sanma.
- amount ile amount_in_words AYNI tutarı söylemelidir. Önce yazıyı oku, sonra
  kutudaki rakamı; tutmuyorsa ikisine yeniden bak, yine tutmuyorsa gördüğün
  gibi bırak — birini ötekine uydurma.

PARA BİRİMİ: Tutar kutusunun başında BASILI "TL" varsa currency "TRY"dir. El
yazısı koruma çizgisi ya da ₺ işareti "£" değildir; kutuda açıkça "GBP",
"STG", "USD", "EUR" basılı değilse "TRY" ver.

TARİH: Sağ üstte "Tarih: __/__/20__" satırı. Yılın "20"si basılıdır, son iki
hanesi el yazısıdır: "21/01/20 27" → cheque_date_raw "21/01/2027", cheque_date
"2027-01-21". Gün / ay / yıl sırasıdır. El yazısı gün ya da ay okunmuyorsa
null ver. Çek İLERİ TARİHLİ olabilir, bu normaldir — gördüğünü yaz.

ÇEK NO: "Çek No" yazısının üstünde basılı rakamdır ve MICR şeridinin İLK
rakam grubuyla aynıdır ("⑈3127360⑈ 120⑉0078⑆ 0000000000362⑈" → çek no
3127360). İkisini de oku; micr_line'a şeridin rakamlarını sırayla yaz.
`;

/** İkinci okuma: çek iki büyütülmüş parça halinde gönderilir. */
export const CHEQUE_HALVES_NOTE = `Aşağıdaki iki görsel AYNI çekin büyütülmüş iki parçasıdır: birincisi çekin SOL
kısmı, ikincisi SAĞ kısmı; ortadaki şerit ikisinde de görünür. Tek bir çek olarak oku.`;
