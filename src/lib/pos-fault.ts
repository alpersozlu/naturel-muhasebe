/** POS arıza türleri — mağaza önce türü seçer, sonra kendi cümlesiyle açıklar. */
export const POS_FAULT_ISSUES = [
  { key: "no_power", label: "Cihaz açılmıyor" },
  { key: "no_connection", label: "Bağlantı yok / işlem gitmiyor" },
  { key: "card_reader", label: "Kart okumuyor" },
  { key: "printer", label: "Fiş yazmıyor" },
  { key: "screen_keys", label: "Ekran / tuş arızası" },
  { key: "end_of_day", label: "Gün sonu alınamıyor" },
  { key: "other", label: "Diğer" },
] as const;

export function posFaultIssueLabel(key: string): string {
  return POS_FAULT_ISSUES.find((i) => i.key === key)?.label ?? key;
}
