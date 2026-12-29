import { describe, expect, it } from "vitest";
import { soundPrefOn } from "@/components/nebim-sales/sale-sound";

/**
 * Canlı satış ekranında kasa sesi varsayılan olarak AÇIKTIR (sahibi,
 * 29.12.2026); yalnız elle kapatılan cihazda kapalı kalır.
 */
describe("canlı satış sesi — saklı tercih", () => {
  it("hiç dokunulmamış cihazda ses açıktır", () => {
    expect(soundPrefOn(null)).toBe(true);
  });
  it("elle kapatılan cihazda kapalı kalır", () => {
    expect(soundPrefOn("0")).toBe(false);
  });
  it("önceden açılmış cihazda açıktır", () => {
    expect(soundPrefOn("1")).toBe(true);
  });
});
