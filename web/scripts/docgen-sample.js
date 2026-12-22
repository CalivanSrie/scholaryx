'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { loadFonts, qrMatrix } = require('../server/lib/docgen');
const { DEFAULT_TEMPLATES, resolveBlocks } = require('../server/lib/docgen/templates');
const { layoutDocument } = require('../server/lib/docgen/layout');
const { writePdf } = require('../server/lib/docgen/pdf');
const { pageSvg } = require('../server/lib/docgen/svg');
const { layoutPng } = require('./lib/docgen-render');

const MARKS_TEXT = [
  'น้ำ ทำ ค่ำ ปล้ำ น้ำใจ กำลัง',
  'ป่า ปี่ ปั้น ฝ้าย ฝั่ง ฟ้า ฟื้น ฟิ์ ฬ่',
  'ญาติ ญู ฐาน ฐุ ฎีกา ฏุ กุ้ง ปู่ ฤๅษี',
  'กั้น ที่ นี้ ชื่อ สั่ง ฉุ่ย จิ๋ว ก๊ก ศักดิ์ ปิ่น พี่ น้อง',
  'Student status certificate (fi) ),\\,<,> {{x}}',
];

const SAMPLE = {
  th: { 'subject.name': 'นางสาวตัวอย่าง ใจดี', 'subject.faculty': 'คณะวิศวกรรมศาสตร์', 'institution.name': 'มหาวิทยาลัยตัวอย่าง', 'issue.date': '22 พฤศจิกายน 2569', 'field.purpose': 'ขอทุนการศึกษา' },
  en: { 'subject.name': 'Sample Student', 'subject.faculty': 'Faculty of Engineering', 'institution.name': 'Example University', 'issue.date': '22 November 2026', 'field.purpose': 'Scholarship' },
};

async function render(name, blocks, page, outDir, fonts, verifyUrl) {
  const qr = verifyUrl ? { matrix: await qrMatrix(verifyUrl) } : null;
  const layout = layoutDocument({ page, blocks, fonts, qr });
  fs.writeFileSync(path.join(outDir, `${name}.pdf`), writePdf(layout, { fonts, info: { title: name, date: '2026-11-22T00:00:00Z', id: name } }));
  fs.writeFileSync(path.join(outDir, `${name}.svg`), pageSvg(layout, 0, fonts));
  fs.writeFileSync(path.join(outDir, `${name}.png`), layoutPng(layout, fonts, { scale: 1.6, marks: true }));
  return layout;
}

async function main() {
  const outDir = path.resolve(process.argv[2] || '');
  if (!process.argv[2] || !fs.existsSync(outDir)) throw new Error('Usage: node scripts/docgen-sample.js <existing output folder>');
  const fonts = loadFonts();
  const template = DEFAULT_TEMPLATES[0];
  const code = 'ABCD-EFGH-JKMN';
  const verifyUrl = `https://docs.example.edu/verify?code=${code}`;
  for (const lang of ['th', 'en']) {
    const values = { ...SAMPLE[lang], 'subject.studentId': '6900000001', 'issue.code': code, 'issue.verifyUrl': verifyUrl };
    await render(`student_status-${lang}`, resolveBlocks(template.body[lang], values), template.page, outDir, fonts, verifyUrl);
  }
  const blocks = MARKS_TEXT.map((text) => ({ type: 'paragraph', text, align: 'left' }));
  await render('thai-marks', [{ type: 'heading', text: 'ตรวจตำแหน่งสระและวรรณยุกต์', level: 1, align: 'left' }, ...blocks], { margins: { top: 15, right: 15, bottom: 15, left: 15 } }, outDir, fonts, '');
  console.log(`Wrote student_status-th/en and thai-marks (.pdf .svg .png) to ${outDir}`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
