import crypto from 'node:crypto';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import type { CertificateNameLayout } from '../types/index.ts';
import { normalizeCertificateLayout } from '../utils/attendance.ts';

export const MAX_CERTIFICATE_TEMPLATE_BYTES = 3 * 1024 * 1024; // 3 MB

export interface ParsedCertificateImage {
  mime: 'image/png' | 'image/jpeg';
  base64: string;
  buffer: Buffer;
}

export function parseCertificateTemplateDataUrl(dataUrl: string): ParsedCertificateImage {
  const trimmed = dataUrl.trim();
  const match = trimmed.match(/^data:(image\/(?:png|jpeg|jpg));base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!match) {
    throw new Error('Certificate template must be a valid PNG or JPG image upload.');
  }

  const normalizedMime =
    match[1].toLowerCase() === 'image/png' ? 'image/png' : ('image/jpeg' as const);
  const cleanBase64 = match[2].replace(/\s+/g, '');
  const buffer = Buffer.from(cleanBase64, 'base64');

  if (buffer.length < 32) {
    throw new Error('Uploaded certificate image appears empty.');
  }
  if (buffer.length > MAX_CERTIFICATE_TEMPLATE_BYTES) {
    throw new Error('Certificate template image must be 3 MB or smaller.');
  }

  // Verify magic bytes (PNG or JPEG)
  const isPng =
    buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
  const isJpg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  if ((normalizedMime === 'image/png' && !isPng) || (normalizedMime === 'image/jpeg' && !isJpg)) {
    throw new Error('Uploaded certificate file signature does not match PNG or JPG.');
  }

  return {
    mime: normalizedMime,
    base64: cleanBase64,
    buffer,
  };
}

function hexToPdfRgb(hex: string) {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  return rgb(
    Number.isFinite(r) ? r : 0.06,
    Number.isFinite(g) ? g : 0.09,
    Number.isFinite(b) ? b : 0.16,
  );
}

export function sanitizeCertificateText(raw: string): string {
  return String(raw || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildCertificateNumber(eventId: number, eligibleStudentId: number): string {
  const hash = crypto
    .createHash('sha256')
    .update(`cert:${eventId}:${eligibleStudentId}`)
    .digest('hex')
    .slice(0, 6)
    .toUpperCase();
  return `CP-E${eventId}-S${eligibleStudentId}-${hash}`;
}

export async function generateCertificatePdfBuffer(input: {
  templateDataUrl: string;
  recipientName: string;
  certificateNumber: string;
  layout?: Partial<CertificateNameLayout> | null;
}): Promise<Buffer> {
  const parsed = parseCertificateTemplateDataUrl(input.templateDataUrl);
  const layout = normalizeCertificateLayout(input.layout);

  const pdfDoc = await PDFDocument.create();
  const embeddedImage =
    parsed.mime === 'image/png'
      ? await pdfDoc.embedPng(parsed.buffer)
      : await pdfDoc.embedJpg(parsed.buffer);

  const imgWidth = embeddedImage.width;
  const imgHeight = embeddedImage.height;
  const page = pdfDoc.addPage([imgWidth, imgHeight]);

  page.drawImage(embeddedImage, {
    x: 0,
    y: 0,
    width: imgWidth,
    height: imgHeight,
  });

  const boldFont = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const regularFont = await pdfDoc.embedFont(StandardFonts.Helvetica);

  const nameText = sanitizeCertificateText(input.recipientName) || 'Participant';
  const boxLeft = (layout.xPct / 100) * imgWidth;
  const boxWidth = Math.max(40, (layout.widthPct / 100) * imgWidth);
  const boxCenterFromTop = ((layout.yPct + layout.heightPct / 2) / 100) * imgHeight;

  let fontSize = Math.max(12, layout.fontSize * (imgWidth / 1000));
  const rawWidth = boldFont.widthOfTextAtSize(nameText, fontSize);
  if (rawWidth > boxWidth) {
    fontSize = Math.max(10, fontSize * (boxWidth / rawWidth));
  }

  const finalWidth = boldFont.widthOfTextAtSize(nameText, fontSize);
  let drawX = boxLeft;
  if (layout.align === 'center') {
    drawX = boxLeft + (boxWidth - finalWidth) / 2;
  } else if (layout.align === 'right') {
    drawX = boxLeft + boxWidth - finalWidth;
  }

  drawX = Math.max(12, Math.min(imgWidth - finalWidth - 12, drawX));
  const drawY = Math.max(12, imgHeight - boxCenterFromTop - fontSize * 0.35);

  page.drawText(nameText, {
    x: drawX,
    y: drawY,
    size: fontSize,
    font: boldFont,
    color: hexToPdfRgb(layout.colorHex),
  });

  // Subtle verification serial at bottom-right margin
  const serialFontSize = Math.max(8, Math.round(9 * (imgWidth / 1000)));
  const serialText = `Certificate ID: ${sanitizeCertificateText(input.certificateNumber)}`;
  const serialWidth = regularFont.widthOfTextAtSize(serialText, serialFontSize);
  page.drawText(serialText, {
    x: Math.max(12, imgWidth - serialWidth - 18),
    y: 12,
    size: serialFontSize,
    font: regularFont,
    color: rgb(0.39, 0.45, 0.55),
  });

  const pdfBytes = await pdfDoc.save();
  return Buffer.from(pdfBytes);
}
