/**
 * Fatura fotoğrafı listesinde satırın durum rozeti.
 *
 * 24.12.2026 — Pekur Ltd. sevk irsaliyesi (IMG_5281): fatura olmadığı için
 * okuma hiç tamamlanmadı, yönetici "sayılmaz" diye tablodan çıkardı. Rozet
 * yalnız okuma durumuna bakıyordu; satır on gün boyunca dönen "Bekliyor"
 * gösterdi. Yöneticinin "çıkarıldı" kararı okuma durumundan ÖNCE gelir:
 * çıkarılmış fotoğraf için beklenen bir okuma yoktur.
 */
export type PhotoStatusKey = "company" | "store" | "duplicate" | "excluded" | "pending";

export function photoStatusKey(ocrStatus: string, classification: string): PhotoStatusKey {
  if (classification === "excluded") return "excluded";
  if (ocrStatus === "failed") return "excluded";
  if (ocrStatus !== "done") return "pending";
  return classification === "company" || classification === "store" || classification === "duplicate" ? classification : "pending";
}

/** Okuması bekleyen (yarıda kalmış) fotoğraf mı? Tablodan çıkarılmış olan beklemez. */
export function photoAwaitsReading(ocrStatus: string, classification: string): boolean {
  return ocrStatus === "pending" && classification !== "excluded";
}
