import "server-only";
import { getAnthropic, OCR_MODEL } from "@/lib/anthropic";
import { preprocessCheque } from "../preprocess";
import { chequeOcrSchema, type ChequeOcr } from "../schemas/cheque";
import { CHEQUE_HALVES_NOTE, CHEQUE_SYSTEM_PROMPT, CHEQUE_USER_PROMPT } from "../prompts/cheque";

function extractJson(raw: string): string {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fenced && fenced[1]) return fenced[1].trim();
  const m = raw.match(/\{[\s\S]*\}/);
  if (m) return m[0];
  return raw.trim();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function readOnce(content: any[]): Promise<{ raw: Record<string, unknown>; parsed: ChequeOcr }> {
  const response = await getAnthropic().messages.create(
    {
      model: OCR_MODEL,
      max_tokens: 1536,
      system: CHEQUE_SYSTEM_PROMPT,
      messages: [{ role: "user", content: [...content, { type: "text", text: CHEQUE_USER_PROMPT }] }],
    },
    { timeout: 30_000 }
  );
  const rawText = response.content
    .filter((c) => c.type === "text")
    .map((c) => (c as { type: "text"; text: string }).text)
    .join("\n");
  let raw: unknown;
  try {
    raw = JSON.parse(extractJson(rawText));
  } catch {
    throw new Error(`Claude returned non-JSON output: ${rawText.slice(0, 200)}`);
  }
  return { raw: raw as Record<string, unknown>, parsed: chequeOcrSchema.parse(raw) };
}

/**
 * Çek İKİ KEZ okunur (cheque-check.ts neden olduğunu anlatır): bir kez bütün
 * hali, bir kez büyütülmüş sol + sağ parçaları. İkisi aynı anda gider, toplam
 * süre tek okumanınki kadardır. `second` yoksa (PDF, ikinci okuma hata
 * verdi) çağıran tutarı kesinleşmemiş sayar.
 *
 * Ham çıktı ilk okumanın alanları + `second_read`. Önbellekten gelen ham
 * çıktıda `second_read` yoksa (22.12.2026 öncesi, yan okunmuş çekler) önbellek
 * KULLANILMAZ — o okumalar hatanın kendisiydi.
 */
export async function parseCheque(opts: {
  buffer: Buffer;
  mimeType: string;
  cachedRaw?: unknown;
}): Promise<{ raw: unknown; parsed: ChequeOcr; second: ChequeOcr | null }> {
  const cached = opts.cachedRaw as (Record<string, unknown> & { second_read?: unknown }) | undefined;
  if (cached && cached.second_read) {
    return {
      raw: cached,
      parsed: chequeOcrSchema.parse(cached),
      second: chequeOcrSchema.parse(cached.second_read),
    };
  }
  const img = (b: Buffer) =>
    ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: b.toString("base64") } }) as const;

  if (opts.mimeType === "application/pdf") {
    const first = await readOnce([
      { type: "document", source: { type: "base64", media_type: "application/pdf", data: opts.buffer.toString("base64") } },
    ]);
    return { raw: first.raw, parsed: first.parsed, second: null };
  }

  const pre = await preprocessCheque(opts.buffer, opts.mimeType);
  const [first, second] = await Promise.all([
    readOnce([img(pre.whole)]),
    readOnce([{ type: "text", text: CHEQUE_HALVES_NOTE }, img(pre.halves[0]), img(pre.halves[1])]).catch((e) => {
      console.warn("[OCR] cheque second read failed", e);
      return null;
    }),
  ]);
  const raw = {
    ...first.raw,
    second_read: second?.raw ?? null,
    preprocess: { rotation: pre.rotation, cropped: pre.crop != null },
  };
  return { raw, parsed: first.parsed, second: second?.parsed ?? null };
}
