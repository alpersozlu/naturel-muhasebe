import { describe, expect, it } from "vitest";
import { photoAwaitsReading, photoStatusKey } from "@/lib/masraf/photo-status";

/**
 * 24.12.2026 — Pekur Ltd. sevk irsaliyesi: yönetici tablodan çıkarmıştı ama
 * okuma tamamlanmadığı için satır "Bekliyor" (dönen simge) gösteriyordu.
 */
describe("fatura fotoğrafı durum rozeti", () => {
  it("yöneticinin çıkardığı fotoğraf okuma bitmemiş olsa da 'Çıkarıldı' görünür", () => {
    expect(photoStatusKey("pending", "excluded")).toBe("excluded");
    expect(photoAwaitsReading("pending", "excluded")).toBe(false);
  });
  it("gerçekten yarıda kalmış yükleme 'Bekliyor' görünür ve yeniden okunabilir", () => {
    expect(photoStatusKey("pending", "pending")).toBe("pending");
    expect(photoAwaitsReading("pending", "pending")).toBe(true);
  });
  it("okunmuş fotoğraf sınıfını gösterir", () => {
    expect(photoStatusKey("done", "company")).toBe("company");
    expect(photoStatusKey("done", "store")).toBe("store");
    expect(photoStatusKey("done", "duplicate")).toBe("duplicate");
    expect(photoStatusKey("done", "excluded")).toBe("excluded");
    expect(photoStatusKey("done", "pending")).toBe("pending");
  });
  it("okunamayan fotoğraf eskisi gibi", () => {
    expect(photoStatusKey("failed", "pending")).toBe("excluded");
    expect(photoAwaitsReading("failed", "pending")).toBe(false);
  });
});
