import PDFDocument from 'pdfkit';
import type { Response } from 'express';
import type { CentreMetrics } from './metrics.ts';

function fmtDate(iso: string): string {
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

export function streamMonthlyReportPdf(res: Response, m: CentreMetrics, manualHours = 3): void {
  const safeCode = m.centreCode.replace(/[^a-zA-Z0-9_-]/g, '');
  const filename = `SevaAngan-Report-${safeCode}-${m.periodEnd}.pdf`;

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);

  const doc = new PDFDocument({ size: 'A4', margin: 48 });
  doc.pipe(res);

  // Header band
  doc.rect(0, 0, doc.page.width, 86).fill('#0e7a6e');
  doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(22).text('SevaAngan — Monthly Report', 48, 24);
  doc
    .font('Helvetica')
    .fontSize(11)
    .text(`${m.centreNameEn} (${m.centreCode})  |  ${fmtDate(m.periodStart)} to ${fmtDate(m.periodEnd)}`, 48, 54);

  doc.fillColor('#12302d').moveDown(2.5);

  const savedHours = Math.max(0, manualHours - 2 / 60).toFixed(1);

  // Summary Metrics Table
  doc.font('Helvetica-Bold').fontSize(14).text('Key Summary (Last 30 Days)', 48, 112);
  doc.moveTo(48, 132).lineTo(doc.page.width - 48, 132).strokeColor('#d3e0dd').stroke();

  const rows: Array<[string, string]> = [
    ['Registered children', String(m.registered)],
    ['Days with attendance recorded', String(m.attendanceDays)],
    ['Average attendance', `${m.avgAttendancePct}%`],
    ['Children weighed (last 30 days)', `${m.weighedCount} / ${m.registered} (${m.coveragePct}% coverage)`],
    ['Underweight (-2SD)', String(m.underweight)],
    ['Severely underweight (-3SD)', String(m.severe)],
    ['Weight drop >= 0.3 kg (under watch)', String(m.watch)],
    ['Home visits recorded', String(m.homeVisits)],
    ['Pending urgent home visits', String(m.pendingVisits)],
    ['Days with activities held', String(m.activityDays)],
    ['Estimated time saved vs manual register', `${savedHours} hours / month (est.)`],
  ];

  let y = 144;
  rows.forEach(([label, value], i) => {
    if (i % 2 === 0) {
      doc.rect(48, y - 4, doc.page.width - 96, 22).fill('#f2f7f6');
    }
    doc.fillColor('#12302d').font('Helvetica').fontSize(11).text(label, 58, y);
    doc.font('Helvetica-Bold').text(value, 330, y, { width: 200, align: 'right' });
    y += 24;
  });

  // Children at Risk table
  y += 20;
  doc.fillColor('#12302d').font('Helvetica-Bold').fontSize(14).text('Children Requiring Attention', 48, y);
  y += 22;
  doc.moveTo(48, y).lineTo(doc.page.width - 48, y).strokeColor('#d3e0dd').stroke();
  y += 8;

  if (m.risk.length === 0) {
    doc.font('Helvetica').fontSize(11).fillColor('#566d6a').text('No children are currently flagged at risk.', 48, y);
    y += 24;
  } else {
    doc.font('Helvetica-Bold').fontSize(10).fillColor('#566d6a');
    doc.text('Child', 52, y);
    doc.text('Age (mo)', 170, y);
    doc.text('Weight', 235, y);
    doc.text('Status', 300, y);
    doc.text('Absent (last 5)', 390, y);
    doc.text('Visit (7d)', 485, y);
    y += 18;

    doc.font('Helvetica').fontSize(10).fillColor('#12302d');
    const statusMap: Record<string, string> = {
      severe: 'Severe (-3SD)',
      under: 'Underweight (-2SD)',
      watch: 'Weight dropped',
      ok: 'Normal',
      none: 'Not weighed',
    };
    for (const r of m.risk) {
      if (y > doc.page.height - 100) {
        doc.addPage();
        y = 48;
      }
      doc.text(r.nameEn, 52, y, { width: 110 });
      doc.text(String(r.ageMonths), 170, y);
      doc.text(r.lastWeightKg !== null ? `${r.lastWeightKg.toFixed(1)} kg` : '—', 235, y);
      doc.fillColor(r.status === 'severe' ? '#a3231b' : r.status === 'ok' ? '#1f6e46' : '#8f5400')
        .text(statusMap[r.status] || r.status, 300, y, { width: 85 });
      doc.fillColor('#12302d').text(String(r.absentLast5), 410, y);
      doc.fillColor(r.visitedLast7 ? '#1f6e46' : '#a3231b')
        .text(r.visitedLast7 ? 'Done' : 'Pending', 485, y);
      doc.fillColor('#12302d');
      y += 20;
      doc.moveTo(48, y - 4).lineTo(doc.page.width - 48, y - 4).strokeColor('#eef3f2').stroke();
    }
  }

  // Footer disclaimer
  y = Math.max(y + 28, doc.page.height - 100);
  doc.rect(48, y, doc.page.width - 96, 52).fill('#fdecd6');
  doc
    .fillColor('#8f5400')
    .font('Helvetica-Bold')
    .fontSize(9)
    .text('WHO Growth Standard & Privacy Notice', 58, y + 10);
  doc
    .fillColor('#566d6a')
    .font('Helvetica')
    .fontSize(8.5)
    .text(
      `${m.whoNote} This PDF uses English labels because built-in PDF Helvetica omits Devanagari shaping; copy the Hindi text from the app or install NotoSansDevanagari.ttf for Devanagari PDF export. Handle children's records under India's DPDP Act.`,
      58,
      y + 24,
      { width: doc.page.width - 116 }
    );

  doc.end();
}
