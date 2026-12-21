import { describe, expect, it } from "vitest";
import { MERGE_DAYS_DEFAULT, MERGE_DAYS_MAX, maxMergeDays, mergeLimitMessage, planMergeExtension } from "@/lib/merge-limits";
import { mergeGroupAddDaySchema, mergeGroupCreateSchema } from "@/lib/zod-schemas/merge-group";

const STORE = "11111111-1111-4111-8111-111111111111";

describe("gün birleşmesi sınırı", () => {
  // Sahibi, 21.12.2026: "5 güne kadar gün ekleyebilsin" — önceki 3 (Derimod Lefkoşa 4) kalktı.
  it("her mağazada 5 gün; ad yazımı fark etmez", () => {
    for (const n of ["DERIMOD LEFKOSA", "Derimod Lefkoşa", "DERIMOD GIRNE", "DERIMOD MAGUSA", "Mavi Lefkosa", "Mavi Guzelyurt", "", null, undefined]) {
      expect(maxMergeDays(n)).toBe(5);
    }
    expect(MERGE_DAYS_DEFAULT).toBe(5);
    expect(MERGE_DAYS_MAX).toBe(5);
  });

  it("mesaj sınırı söyler", () => {
    expect(mergeLimitMessage(5)).toBe("En fazla 5 gün birleştirilebilir.");
  });

  describe("şema üst sınırı en geniş mağazanınki (mağaza kuralını sunucu uygular)", () => {
    const range = (start: string, end: string) => mergeGroupCreateSchema.safeParse({ store_id: STORE, start_date: start, end_date: end });
    it("5 günlük ardışık aralık şemadan geçer", () => {
      expect(range("2026-11-10", "2026-11-14").success).toBe(true);
    });
    it("6 gün geçmez", () => {
      const r = range("2026-11-10", "2026-11-15");
      expect(r.success).toBe(false);
      if (!r.success) expect(r.error.issues[0]!.message).toContain("en fazla 5 gün");
    });
    it("tek gün geçmez", () => {
      expect(range("2026-11-10", "2026-11-10").success).toBe(false);
    });
    it("seçili günlerde de 5'e kadar", () => {
      const ok = mergeGroupCreateSchema.safeParse({ store_id: STORE, start_date: "2026-11-10", end_date: "2026-11-15", dates: ["2026-11-10", "2026-11-12", "2026-11-13", "2026-11-14", "2026-11-15"] });
      expect(ok.success).toBe(true);
      const no = mergeGroupCreateSchema.safeParse({ store_id: STORE, start_date: "2026-11-10", end_date: "2026-11-15", dates: ["2026-11-10", "2026-11-11", "2026-11-12", "2026-11-13", "2026-11-14", "2026-11-15"] });
      expect(no.success).toBe(false);
    });
  });
});

describe("açık birleşmeye gün ekleme (planMergeExtension)", () => {
  const TODAY = "2026-12-21";

  // Derimod Mağusa, 21.12.2026: 18–19.12 birleşmesi 20 ve 21'e uzadı.
  it("sona gün eklenir: aralık uzar, özet günü değişir", () => {
    const a = planMergeExtension(["2026-12-18", "2026-12-19"], "2026-12-20", 5, TODAY);
    expect(a).toEqual({ ok: true, dates: ["2026-12-18", "2026-12-19", "2026-12-20"], start: "2026-12-18", end: "2026-12-20", lastChanged: true });
    const b = planMergeExtension(["2026-12-18", "2026-12-19", "2026-12-20"], "2026-12-21", 5, TODAY);
    expect(b.ok && b.dates).toHaveLength(4);
    expect(b.ok && b.end).toBe("2026-12-21");
  });

  it("başa ya da araya eklenen gün özet gününü değiştirmez", () => {
    const head = planMergeExtension(["2026-12-18", "2026-12-19"], "2026-12-17", 5, TODAY);
    expect(head).toMatchObject({ ok: true, start: "2026-12-17", end: "2026-12-19", lastChanged: false });
    const mid = planMergeExtension(["2026-12-16", "2026-12-19"], "2026-12-18", 5, TODAY);
    expect(mid).toMatchObject({ ok: true, dates: ["2026-12-16", "2026-12-18", "2026-12-19"], lastChanged: false });
  });

  it("beş gün dolunca altıncı eklenmez", () => {
    const five = ["2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19"];
    const r = planMergeExtension(five, "2026-12-20", 5, TODAY);
    expect(r).toEqual({ ok: false, message: "En fazla 5 gün birleştirilebilir." });
    expect(planMergeExtension(five.slice(1), "2026-12-20", 5, TODAY).ok).toBe(true);
  });

  it("zaten gruptaki gün, gelmemiş gün ve 7 günden geniş aralık reddedilir", () => {
    expect(planMergeExtension(["2026-12-18", "2026-12-19"], "2026-12-19", 5, TODAY)).toEqual({ ok: false, message: "19.12.2026 zaten bu birleşmede." });
    expect(planMergeExtension(["2026-12-20", "2026-12-21"], "2026-12-22", 5, TODAY)).toEqual({ ok: false, message: "Henüz gelmemiş bir gün birleşmeye eklenemez." });
    expect(planMergeExtension(["2026-12-18", "2026-12-19"], "2026-12-11", 5, TODAY).ok).toBe(false);
    expect(planMergeExtension(["2026-12-18", "2026-12-19"], "2026-12-13", 5, TODAY).ok).toBe(true);
  });

  it("şema: grup kimliği + tarih; özet yenileme onayı isteğe bağlı", () => {
    expect(mergeGroupAddDaySchema.safeParse({ id: STORE, date: "2026-12-20" }).success).toBe(true);
    expect(mergeGroupAddDaySchema.safeParse({ id: STORE, date: "2026-12-20", replace_summary: true }).success).toBe(true);
    expect(mergeGroupAddDaySchema.safeParse({ id: STORE, date: "20.12.2026" }).success).toBe(false);
  });
});
