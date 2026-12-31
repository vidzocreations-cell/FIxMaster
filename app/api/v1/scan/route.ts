import { NextRequest, NextResponse } from 'next/server';
import { scanImageDirectlyWithGemini } from '@/lib/geminiScan';

export const maxDuration = 60;

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { imageBase64, mimeType, scanType, apiKey: bodyApiKey } = body || {};

    if (!imageBase64 || typeof imageBase64 !== 'string') {
      return NextResponse.json(
        { error: 'MISSING_IMAGE', message: 'No image data received.' },
        { status: 400 }
      );
    }

    const mode: 'jobs' | 'inventory' = scanType === 'inventory' ? 'inventory' : 'jobs';
    const headerKey = req.headers.get('x-gemini-api-key')?.trim();
    const apiKey =
      (typeof bodyApiKey === 'string' && bodyApiKey.trim()) ||
      headerKey ||
      process.env.GEMINI_API_KEY?.trim() ||
      '';

    if (!apiKey) {
      return NextResponse.json(
        {
          error: 'GEMINI_KEY_MISSING',
          message:
            'Free Gemini API key is not configured yet. Get one free (no card needed) at aistudio.google.com/apikey and paste it in Setup AI Key.',
        },
        { status: 400 }
      );
    }

    const safeMimeType = typeof mimeType === 'string' && mimeType.startsWith('image/') ? mimeType : 'image/jpeg';
    const result = await scanImageDirectlyWithGemini(imageBase64, safeMimeType, mode, apiKey);

    return NextResponse.json({
      success: true,
      scanType: mode,
      modelUsed: result.modelUsed,
      notes: result.notes,
      items: result.items,
    });
  } catch (err: any) {
    console.error('Handwritten scan API error:', err);
    if (err?.code === 'INVALID_API_KEY') {
      return NextResponse.json(
        { error: 'INVALID_API_KEY', message: err.message },
        { status: 401 }
      );
    }
    return NextResponse.json(
      {
        error: 'SCAN_FAILED',
        message: err?.message || 'Unexpected error while scanning image.',
      },
      { status: 502 }
    );
  }
}
