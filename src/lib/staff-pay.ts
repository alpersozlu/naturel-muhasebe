/** Kasadan ödenen yeni kişinin ünvanı — bordrodaki mevcut ünvanlarla aynı yazım. */
export const STAFF_PAY_POSITIONS = ["Satış Asistanı", "Kasiyer", "Depo"] as const;

/** Brüt asgari ÷ 26 — yeni kişinin gün ücreti (rules.ts MIN_WAGE.gross ile aynı). */
export const STARTER_DAY_RATE = Math.round((70893 / 26) * 100) / 100;
