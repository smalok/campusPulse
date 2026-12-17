import type { CertificateNameLayout } from '../types/index.ts';
import {
  certificateLayoutFromGeminiBox,
  normalizeCertificateLayout,
} from '../utils/attendance.ts';

export interface EmailDraftRequest {
  purpose: 'REMINDER' | 'ABSENTEE_NOTIFICATION';
  eventName: string;
  eventType: string;
  eventDate: string;
  startTime: string;
  endTime: string;
  locationName: string;
  radiusMeters: number;
  eventDescription?: string;
  studentName?: string;
  studentEmail?: string;
  isBulkTemplate?: boolean;
  tone?: 'polite_professional' | 'formal_strict' | 'friendly_supportive';
  appUrl?: string;
  referenceCode?: string;
}

export interface EmailDraftResult {
  subject: string;
  body: string;
  modelUsed: string;
}

async function createGeminiSdkContext() {
  const apiKey = process.env['GEMINI_API_KEY']?.trim();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in the server environment. Add it to .env.');
  }

  const { GoogleGenAI, Type } = await import('@google/genai');
  const useVertex = process.env['GOOGLE_GENAI_USE_VERTEXAI']?.trim().toLowerCase() === 'true';

  const ai = useVertex ? new GoogleGenAI({ vertexai: true, apiKey }) : new GoogleGenAI({ apiKey });
  return { ai, Type };
}

const GEMINI_CANDIDATE_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.5-flash',
  'gemini-4-hydrogen',
  'gemini-2.5-flash',
];

function isRetryableGeminiError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes('503') ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('high demand') ||
    msg.includes('429') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('404') ||
    msg.includes('NOT_FOUND') ||
    msg.includes('not found')
  );
}

function throwFriendlyGeminiError(lastError: unknown, fallbackMessage: string): never {
  const rawMsg = lastError instanceof Error ? lastError.message : 'Unable to reach Gemini API.';
  if (
    rawMsg.includes('API_KEY') ||
    rawMsg.includes('API key') ||
    rawMsg.includes('INVALID_ARGUMENT') ||
    rawMsg.includes('401') ||
    rawMsg.includes('403')
  ) {
    throw new Error(
      'GEMINI_API_KEY in .env was rejected by Google AI. Ensure Generative Language / Vertex AI API is enabled for the key, or use an active Google AI Studio key from https://aistudio.google.com/apikey.',
    );
  }
  if (rawMsg.includes('503') || rawMsg.includes('UNAVAILABLE') || rawMsg.includes('high demand')) {
    throw new Error('Gemini service is temporarily busy. Please retry in a few seconds.');
  }
  throw new Error(fallbackMessage);
}

export async function generateEmailDraftWithGemini(
  input: EmailDraftRequest,
): Promise<EmailDraftResult> {
  const { ai, Type } = await createGeminiSdkContext();

  const toneDescriptions: Record<NonNullable<EmailDraftRequest['tone']>, string> = {
    polite_professional: 'polite, clear, and institutional college administration tone',
    formal_strict: 'formal, authoritative, and concise academic compliance tone',
    friendly_supportive: 'warm, supportive, and encouraging academic advisor tone',
  };
  const selectedTone = toneDescriptions[input.tone ?? 'polite_professional'];

  const appLink = input.appUrl || process.env['APP_URL'] || 'https://campuspulse.edu';

  const recipientGuidance = input.isBulkTemplate
    ? `This is a reusable personalized template for multiple students. You MUST use the exact placeholder {{student_name}} for the student's name${
        input.purpose === 'ABSENTEE_NOTIFICATION'
          ? ' and include {{reference_code}} plus {{app_link}} in the body so the student can click the web link to submit their explanation in CampusPulse'
          : ' and include {{app_link}}'
      }. Do NOT invent a specific student name.`
    : `Address the email directly to "${input.studentName || 'Student'}"${
        input.referenceCode ? ` and include reference code "${input.referenceCode}"` : ''
      }.`;

  const purposeGuidance =
    input.purpose === 'REMINDER'
      ? `Write an event reminder email sent before the event starts. Include the event name, description, date, start/end time, physical venue (${input.locationName}), a clear reminder that attendance must be marked physically within ${input.radiusMeters} meters of the venue using the CampusPulse web app, and the application link (${input.isBulkTemplate ? '{{app_link}}' : appLink}).`
      : `Write an absentee notification email sent after attendance has closed. Politely inform the student that college attendance records indicate they were marked ABSENT for this event, and instruct them to submit their absence explanation directly through the CampusPulse web portal link (${input.isBulkTemplate ? '{{app_link}}' : appLink}) after signing in (do NOT ask them to reply to the email). Note that their response helps the administration maintain accurate records without promising automatic attendance reversal.`;

  const prompt = [
    `Draft a college administration email with a ${selectedTone}.`,
    `Purpose: ${input.purpose}`,
    `Event Name: ${input.eventName}`,
    `Event Type: ${input.eventType}`,
    `Event Date: ${input.eventDate}`,
    `Schedule: ${input.startTime} to ${input.endTime}`,
    `Location: ${input.locationName} (Permitted geofence radius: ${input.radiusMeters} meters)`,
    input.eventDescription ? `Description: ${input.eventDescription}` : '',
    recipientGuidance,
    purposeGuidance,
    'Return clean plain text email body with proper paragraph breaks and a signature from "College Administration". Do not include markdown bolding or code fences.',
  ]
    .filter(Boolean)
    .join('\n');

  let lastError: unknown = null;

  for (const model of GEMINI_CANDIDATE_MODELS) {
    try {
      const response = await ai.models.generateContent({
        model,
        contents: prompt,
        config: {
          systemInstruction:
            'You are an institutional academic communications assistant for a college attendance monitoring system. Produce concise, well-structured, accurate emails under 180 words.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              subject: {
                type: Type.STRING,
                description: 'Clear, professional email subject line.',
              },
              body: {
                type: Type.STRING,
                description: 'Complete plain-text email body with greeting and signature.',
              },
            },
            required: ['subject', 'body'],
          },
        },
      });

      const rawText = (response.text ?? '').trim();
      if (!rawText) {
        throw new Error('Gemini returned an empty response while drafting the email.');
      }

      let parsed: { subject?: string; body?: string };
      try {
        parsed = JSON.parse(rawText) as { subject?: string; body?: string };
      } catch {
        throw new Error('Gemini returned an unexpected format while drafting the email.');
      }

      if (!parsed.subject || !parsed.body) {
        throw new Error('Generated email draft was missing subject or body.');
      }

      return {
        subject: parsed.subject.trim(),
        body: parsed.body.trim(),
        modelUsed: model,
      };
    } catch (err) {
      lastError = err;
      if (!isRetryableGeminiError(err)) {
        break;
      }
    }
  }

  throwFriendlyGeminiError(
    lastError,
    'Unable to generate email draft via Gemini right now. Please try again.',
  );
}

export async function detectCertificateNameSlotWithGemini(input: {
  base64Data: string;
  mimeType: 'image/png' | 'image/jpeg';
}): Promise<{ layout: CertificateNameLayout; modelUsed: string }> {
  const { ai, Type } = await createGeminiSdkContext();
  let lastError: unknown = null;

  const instruction =
    'Locate the exact bounding box of the blank line or placeholder text (such as "[ Participant Name ]" or blank line after "Awarded to" / "This is to certify that") where the participant full name belongs on this certificate. Return standard 0-1000 normalized bounding box coordinates: ymin, xmin, ymax, xmax (integers 0-1000), plus ideal fontSize (32-56 at 1000px width), colorHex (#RRGGBB matching certificate ink), and align ("center", "left", or "right").';

  for (const model of GEMINI_CANDIDATE_MODELS) {
    try {
      const response = await ai.models.generateContent({
        model,
        contents: [
          {
            role: 'user',
            parts: [
              {
                inlineData: {
                  mimeType: input.mimeType,
                  data: input.base64Data,
                },
              },
              { text: instruction },
            ],
          },
        ],
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              ymin: { type: Type.NUMBER },
              xmin: { type: Type.NUMBER },
              ymax: { type: Type.NUMBER },
              xmax: { type: Type.NUMBER },
              fontSize: { type: Type.NUMBER },
              colorHex: { type: Type.STRING },
              align: { type: Type.STRING },
            },
            required: ['ymin', 'xmin', 'ymax', 'xmax', 'fontSize', 'colorHex', 'align'],
          },
        },
      });

      const rawText = (response.text ?? '').trim();
      if (!rawText) {
        throw new Error('Gemini returned an empty response while analyzing certificate template.');
      }

      const parsed = JSON.parse(rawText) as {
        ymin?: number;
        xmin?: number;
        ymax?: number;
        xmax?: number;
        xPct?: number;
        yPct?: number;
        widthPct?: number;
        heightPct?: number;
        fontSize?: number;
        colorHex?: string;
        align?: string;
      };
      const layout =
        parsed.ymin !== undefined &&
        parsed.xmin !== undefined &&
        parsed.ymax !== undefined &&
        parsed.xmax !== undefined
          ? certificateLayoutFromGeminiBox({
              ymin: Number(parsed.ymin),
              xmin: Number(parsed.xmin),
              ymax: Number(parsed.ymax),
              xmax: Number(parsed.xmax),
              fontSize: parsed.fontSize,
              colorHex: parsed.colorHex,
              align: parsed.align,
            })
          : normalizeCertificateLayout({
              xPct: parsed.xPct,
              yPct: parsed.yPct,
              widthPct: parsed.widthPct,
              heightPct: parsed.heightPct,
              fontSize: parsed.fontSize,
              colorHex: parsed.colorHex,
              align: parsed.align === 'left' || parsed.align === 'right' ? parsed.align : 'center',
              detectedBy: 'gemini',
            });
      return { layout, modelUsed: model };
    } catch (err) {
      lastError = err;
      if (!isRetryableGeminiError(err)) {
        break;
      }
    }
  }

  throwFriendlyGeminiError(
    lastError,
    'Unable to detect certificate name field via Gemini. You can drag or adjust the placement box manually.',
  );
}
