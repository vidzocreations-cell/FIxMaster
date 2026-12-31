import { EQUIPMENT_CATEGORIES } from '@/lib/types';

const CATEGORIES_LIST = EQUIPMENT_CATEGORIES.join(', ');
const MODEL_CACHE_KEY = 'fixmaster_gemini_cached_model';

export type ScanMode = 'jobs' | 'inventory';

export interface ScanResult {
  notes: string;
  items: any[];
  modelUsed: string;
}

export function buildScanPrompt(scanType: ScanMode): string {
  if (scanType === 'jobs') {
    return `You are an expert OCR assistant for a hardware and power-tool repair workshop in Sri Lanka (FixMaster).
Carefully read the attached photo of a handwritten job sheet, notebook page, receipt, or repair log.
Text may be printed or handwritten in English, Singlish, or Sinhala (keep names/faults accurate; preserve Sinhala clearly as written).

Extract EVERY repair job entry you see on the page and return ONLY valid JSON in this exact format:
{
  "notes": "brief summary of what was detected or any unclear handwriting",
  "items": [
    {
      "customer_name": "string (empty if unreadable)",
      "phone_number": "string (digits only if possible, e.g. 0771234567)",
      "machine_category": "one of: ${CATEGORIES_LIST}",
      "brand_model": "string (e.g. Stihl MS180, Honda GX160)",
      "serial_number": "string (optional)",
      "reported_fault": "string (issue/repair done)",
      "status": "Pending | In Progress | Completed",
      "labor_charge": 0,
      "advance_deposit": 0,
      "assigned_technician_name": "string (optional)",
      "parts": [
        {
          "part_name": "string",
          "quantity": 1,
          "unit_price": 0,
          "is_external": false
        }
      ]
    }
  ]
}

Rules:
- Numbers like 1500, 1,500, 1500/=, Rs.1500, 2,250.00 should be parsed as plain numbers (e.g. 1500, 2250).
- If a line lists a total or labor charge without parts, put it in "labor_charge" and leave "parts" as [].
- Do NOT invent entries that are not in the image. If something is unclear, make your best reading and mention it in "notes".
- Return ONLY the raw JSON object, no markdown fences, no extra prose.`;
  }

  return `You are an expert OCR assistant for a hardware and power-tool spare parts inventory in Sri Lanka (FixMaster).
Carefully read the attached photo of a handwritten stock list, printed receipt, supplier bill, or inventory notebook page.
Text may be printed or handwritten in English, Singlish, or Sinhala.

Extract EVERY spare part / inventory item row you see on the page and return ONLY valid JSON in this exact format:
{
  "notes": "brief summary of what was detected or any unclear text",
  "items": [
    {
      "part_name": "string (name/description of the spare part)",
      "category": "one of: ${CATEGORIES_LIST}",
      "vendor_name": "string (supplier/shop name if visible at top of receipt, else empty)",
      "cost_price": 0,
      "margin_percent": 30,
      "retail_price": 0,
      "stock_quantity": 1,
      "min_stock_alert": 2
    }
  ]
}

Rules:
- Numbers like 450, 450/=, Rs.450, 1,200, 2,250.00 should be parsed as plain numbers (e.g. 450, 1200, 2250).
- If only one price is written on a stock/supplier bill, put it in "cost_price" and calculate "retail_price" as round(cost_price * 1.3) with "margin_percent": 30.
- If both cost and selling/retail prices are written, use those exact numbers and compute the matching margin_percent.
- If quantity is written (e.g. "x5", "5 pcs", "1.000 X", "qty 3"), put it in "stock_quantity". Default to 1 if missing.
- Do NOT invent items that are not in the image. If something is unclear, make your best reading and mention it in "notes".
- Return ONLY the raw JSON object, no markdown fences, no extra prose.`;
}

export function cleanAndParseScanJson(text: string): { notes: string; items: any[] } {
  let cleaned = text.trim();
  if (cleaned.startsWith('```')) {
    cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  }
  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    cleaned = cleaned.slice(firstBrace, lastBrace + 1);
  }
  const parsed = JSON.parse(cleaned);
  if (Array.isArray(parsed)) {
    return { notes: '', items: parsed };
  }
  return {
    notes: typeof parsed.notes === 'string' ? parsed.notes : '',
    items: Array.isArray(parsed.items) ? parsed.items : [],
  };
}

function parseGeminiErrorMessage(raw: string): string {
  try {
    const parsed = JSON.parse(raw);
    return parsed?.error?.message || raw;
  } catch {
    return raw;
  }
}

export async function discoverGeminiFlashModels(apiKey: string): Promise<string[]> {
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`,
      { method: 'GET' }
    );
    if (!res.ok) return [];
    const data = await res.json();
    const models: any[] = Array.isArray(data?.models) ? data.models : [];

    const candidates = models
      .filter((m) => {
        const name = String(m?.name || '');
        const methods: string[] = Array.isArray(m?.supportedGenerationMethods)
          ? m.supportedGenerationMethods
          : [];
        if (!methods.includes('generateContent')) return false;
        const lower = name.toLowerCase();
        if (
          lower.includes('embedding') ||
          lower.includes('tts') ||
          lower.includes('imagen') ||
          lower.includes('veo') ||
          lower.includes('audio') ||
          lower.includes('robotics') ||
          lower.includes('computer-use') ||
          lower.includes('deep-research')
        ) {
          return false;
        }
        return lower.includes('gemini');
      })
      .map((m) => String(m.name).replace(/^models\//, ''));

    candidates.sort((a, b) => {
      const aFlash = a.toLowerCase().includes('flash') ? 0 : 1;
      const bFlash = b.toLowerCase().includes('flash') ? 0 : 1;
      if (aFlash !== bFlash) return aFlash - bFlash;
      const aLite = a.toLowerCase().includes('lite') ? 1 : 0;
      const bLite = b.toLowerCase().includes('lite') ? 1 : 0;
      if (aLite !== bLite) return aLite - bLite;
      return b.localeCompare(a);
    });

    return candidates;
  } catch {
    return [];
  }
}

async function tryGenerateWithModel(
  model: string,
  apiKey: string,
  prompt: string,
  pureBase64: string,
  safeMimeType: string
): Promise<{ ok: true; data: { notes: string; items: any[] } } | { ok: false; status: number; message: string; invalidKey?: boolean }> {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            { text: prompt },
            {
              inline_data: {
                mime_type: safeMimeType,
                data: pureBase64,
              },
            },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.1,
      },
    }),
  });

  if (!response.ok) {
    const rawErr = await response.text();
    const message = parseGeminiErrorMessage(rawErr);
    const invalidKey =
      rawErr.includes('API_KEY_INVALID') ||
      response.status === 401 ||
      (response.status === 403 && rawErr.toLowerCase().includes('api key'));
    return { ok: false, status: response.status, message, invalidKey };
  }

  const json = await response.json();
  const rawText = json?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!rawText) {
    return { ok: false, status: 200, message: 'No text returned by AI model.' };
  }

  try {
    return { ok: true, data: cleanAndParseScanJson(rawText) };
  } catch {
    return { ok: false, status: 200, message: 'AI response was not valid JSON.' };
  }
}

/**
 * Direct Browser -> Google Gemini API call (ZERO Vercel serverless timeout, 3x faster!)
 * Caches the working free Flash model in localStorage for instant future scans.
 */
export async function scanImageDirectlyWithGemini(
  imageBase64: string,
  mimeType: string,
  scanType: ScanMode,
  apiKey: string
): Promise<ScanResult> {
  const pureBase64 = imageBase64.includes(',') ? imageBase64.split(',')[1] : imageBase64;
  const safeMimeType = mimeType && mimeType.startsWith('image/') ? mimeType : 'image/jpeg';
  const prompt = buildScanPrompt(scanType);
  const errors: { model: string; status: number; message: string }[] = [];

  // 1. Try cached model first for instant 1-2s scans
  const cachedModel = typeof window !== 'undefined' ? localStorage.getItem(MODEL_CACHE_KEY) : null;
  if (cachedModel) {
    const res = await tryGenerateWithModel(cachedModel, apiKey, prompt, pureBase64, safeMimeType);
    if (res.ok) {
      return { ...res.data, modelUsed: cachedModel };
    }
    if (res.invalidKey) {
      const err: any = new Error('Invalid Gemini API key. Please check your key in Settings.');
      err.code = 'INVALID_API_KEY';
      throw err;
    }
    errors.push({ model: cachedModel, status: res.status, message: res.message });
    if (typeof window !== 'undefined' && res.status === 404) {
      localStorage.removeItem(MODEL_CACHE_KEY);
    }
  }

  // 2. Try fast preferred defaults, then dynamically discover live models
  const discovered = await discoverGeminiFlashModels(apiKey);
  const preferred = ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash'];
  const modelsToTry = Array.from(new Set([...discovered, ...preferred])).filter((m) => m !== cachedModel).slice(0, 6);

  for (const model of modelsToTry) {
    const res = await tryGenerateWithModel(model, apiKey, prompt, pureBase64, safeMimeType);
    if (res.ok) {
      if (typeof window !== 'undefined') {
        localStorage.setItem(MODEL_CACHE_KEY, model);
      }
      return { ...res.data, modelUsed: model };
    }
    if (res.invalidKey) {
      const err: any = new Error('Invalid Gemini API key. Please check your key in Settings.');
      err.code = 'INVALID_API_KEY';
      throw err;
    }
    errors.push({ model, status: res.status, message: res.message });
  }

  const non404 = errors.find((e) => e.status !== 404);
  const chosen = non404 || errors[0];
  const msg =
    chosen?.status === 429
      ? 'Free Gemini minute/daily limit reached. Please wait 1 minute and try again.'
      : chosen?.message || 'Could not read text from image. Please try a clearer, brighter photo.';
  throw new Error(msg);
}
