import { describe, expect, it } from "vitest";
import { decide } from "@/server/services/authenticity/assess";
import { REGION_AND_SCOPE, type VisionCheck } from "@/server/services/authenticity/vision-check";
import type { FileForensics } from "@/server/services/authenticity/file-forensics";

/**
 * 17.12.2026 — Mavi Lefkoşa could not lock 16.12: a customer's Novabank
 * transfer receipt was flagged because the checker took a Northern Cyprus
 * bank and a "CT" account for inventions. The picture itself was an honest
 * photo of a phone.
 */
const file: FileForensics = {
  format: "jpeg",
  width: 899,
  height: 1599,
  has_exif: false,
  camera_make: null,
  generator_dimensions: false,
  ai_provenance_markers: [],
};

const vision = (over: Partial<VisionCheck>): VisionCheck => ({
  observations: "",
  capture_type: "photo_of_screen",
  synthetic_likelihood: "low",
  label_anomalies: [],
  reasons: [],
  merchant_header: "",
  document_date_text: "",
  ...over,
});

describe("belge denetimi — KKTC bağlamı", () => {
  it("denetçiye KKTC bankaları ve CT'li hesaplar anlatılır", () => {
    expect(REGION_AND_SCOPE).toContain("KKTC");
    expect(REGION_AND_SCOPE).toContain("Novabank");
    expect(REGION_AND_SCOPE).toContain('"CT"');
    expect(REGION_AND_SCOPE).toContain("KANIT DEĞİLDİR");
  });

  it("telefon ekranından çekilmiş, izi olmayan dekont günü tutmaz", () => {
    const r = decide({ type: "bank_receipt", file, vision: vision({}), context: null });
    expect(r.level).toBe("ok");
    expect(r.reasons).toEqual([]);
  });

  it("görüntüde somut iz bulunan dekont yine yönetici incelemesine düşer", () => {
    const r = decide({
      type: "bank_receipt",
      file,
      vision: vision({ synthetic_likelihood: "high", reasons: ["Tutar satırının yazı tipi belgenin geri kalanına uymuyor"] }),
      context: null,
    });
    expect(r.level).toBe("suspicious");
  });

  it("üretilmiş kâğıt görüntüsü olan POS fişi yine reddedilir", () => {
    const r = decide({
      type: "pos_slip",
      file,
      vision: vision({
        capture_type: "computer_generated_picture_of_paper",
        synthetic_likelihood: "high",
        label_anomalies: ["GÜNSONU ÜZET"],
      }),
      context: null,
    });
    expect(r.level).toBe("synthetic");
  });
});
