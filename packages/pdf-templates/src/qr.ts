import QRCode from 'qrcode';

/**
 * Generates an ISO/IEC 18004 compliant SVG QR code using the standard `qrcode` library
 * (Versions 1–40, ECC Level M, automatic 8-mask penalty evaluation, and mandatory 4-module quiet zone).
 */
export function renderQrCodeSvg(text: string, pixelSize = 72, color = '#111111'): string {
  const qr = QRCode.create(text, { errorCorrectionLevel: 'M' });
  const size = qr.modules.size;
  const quiet = 4; // Mandatory ISO/IEC 18004 4-module quiet zone
  const viewSize = size + quiet * 2;
  const rects: string[] = [];

  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (qr.modules.get(r, c)) {
        rects.push(`<rect x="${c + quiet}" y="${r + quiet}" width="1" height="1" />`);
      }
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${pixelSize}" height="${pixelSize}" viewBox="0 0 ${viewSize} ${viewSize}" shape-rendering="crispEdges" role="img" aria-label="QR Code"><rect width="${viewSize}" height="${viewSize}" fill="#ffffff" /><g fill="${color}">${rects.join('')}</g></svg>`;
}
