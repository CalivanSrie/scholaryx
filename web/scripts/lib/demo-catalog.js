// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const list = (lines) => lines.map((line) => {
  const [code, en, th, credits] = line.split('|');
  return { code, en, th, credits: Number(credits) || 3 };
});

const GENERAL = list([
  'GE101|Thai for Communication|ภาษาไทยเพื่อการสื่อสาร',
  'GE102|English in Daily Life|ภาษาอังกฤษในชีวิตประจำวัน',
  'GE103|English for Communication|ภาษาอังกฤษเพื่อการสื่อสาร',
  'GE104|Man and Society|มนุษย์กับสังคม',
  'GE105|Citizenship and Law|พลเมืองกับกฎหมาย',
  'GE106|Reasoning and Problem Solving|การคิดเชิงเหตุผลและการแก้ปัญหา',
  'GE107|Health and Exercise|สุขภาพและการออกกำลังกาย',
  'GE108|Digital Technology in Daily Life|เทคโนโลยีดิจิทัลในชีวิตประจำวัน',
  'GE109|Environment and Sustainability|สิ่งแวดล้อมกับการพัฒนาที่ยั่งยืน',
  'GE110|Personal Finance|การเงินส่วนบุคคล',
]);

const COURSES = [
  ...GENERAL,
  ...list([
    'MTH101|Calculus 1|แคลคูลัส 1',
    'MTH102|Calculus 2|แคลคูลัส 2',
    'MTH103|Mathematical Reasoning|หลักการให้เหตุผลทางคณิตศาสตร์',
    'PHY101|Physics 1|ฟิสิกส์ 1',
    'PHY102|Physics 2|ฟิสิกส์ 2',
    'CHE101|General Chemistry|เคมีทั่วไป',
    'CHE102|Chemistry Laboratory|ปฏิบัติการเคมี',
    'BIO101|General Biology|ชีววิทยาทั่วไป',
    'STA101|Principles of Statistics|หลักสถิติ',
    'STA201|Probability and Statistics for Engineers|ความน่าจะเป็นและสถิติสำหรับวิศวกร',
    'STA202|Business Statistics|สถิติธุรกิจ',
    'MTH201|Engineering Mathematics|คณิตศาสตร์วิศวกรรม',
    'MTH211|Calculus 3|แคลคูลัส 3',
    'MTH212|Linear Algebra|พีชคณิตเชิงเส้น',
    'MTH213|Differential Equations|สมการเชิงอนุพันธ์',
    'MTH221|Probability Theory|ทฤษฎีความน่าจะเป็น',
    'MTH222|Mathematical Statistics|สถิติคณิตศาสตร์',
    'MTH231|Numerical Methods|ระเบียบวิธีเชิงตัวเลข',
    'MTH241|Abstract Algebra|พีชคณิตนามธรรม',
    'MTH251|Real Analysis|การวิเคราะห์เชิงจริง',
    'MTH311|Partial Differential Equations|สมการเชิงอนุพันธ์ย่อย',
    'MTH312|Complex Variables|ตัวแปรเชิงซ้อน',
    'MTH321|Operations Research|การวิจัยดำเนินงาน',
    'MTH322|Optimization|การหาค่าเหมาะที่สุด',
    'MTH331|Mathematical Modelling|ตัวแบบเชิงคณิตศาสตร์',
    'MTH341|Regression Analysis|การวิเคราะห์การถดถอย',
    'MTH342|Time Series Analysis|การวิเคราะห์อนุกรมเวลา',
    'MTH351|Actuarial Mathematics|คณิตศาสตร์ประกันภัย',
    'MTH361|Number Theory|ทฤษฎีจำนวน',
    'MTH371|Data Analysis with Computers|การวิเคราะห์ข้อมูลด้วยคอมพิวเตอร์',
    'MTH391|Mathematics Seminar|สัมมนาคณิตศาสตร์|2',
    'MTH401|Mathematics Project 1|โครงงานคณิตศาสตร์ 1',
    'MTH402|Mathematics Project 2|โครงงานคณิตศาสตร์ 2',
    'MTH403|Professional Practice in Mathematics|การฝึกงานวิชาชีพคณิตศาสตร์',
    'CPE102|Engineering Drawing|การเขียนแบบวิศวกรรม',
    'CPE232|Electronic Circuits|วงจรอิเล็กทรอนิกส์',
    'CPE241|Microprocessors|ไมโครโพรเซสเซอร์',
    'CPE251|Signals and Systems|สัญญาณและระบบ',
    'CPE301|Embedded Systems|ระบบสมองกลฝังตัว',
    'CPE311|Software Engineering for Engineers|วิศวกรรมซอฟต์แวร์สำหรับวิศวกร',
    'CPE321|Computer Architecture|สถาปัตยกรรมคอมพิวเตอร์',
    'CPE331|Data Communication|การสื่อสารข้อมูล',
    'CPE341|Control Systems|ระบบควบคุม',
    'CPE351|Artificial Intelligence for Engineers|ปัญญาประดิษฐ์สำหรับวิศวกร',
    'CPE361|Cyber Security|ความมั่นคงปลอดภัยไซเบอร์',
    'CPE371|Digital Signal Processing|การประมวลผลสัญญาณดิจิทัล',
    'CPE381|Internet of Things|อินเทอร์เน็ตของสรรพสิ่ง',
    'CPE391|Computer Engineering Seminar|สัมมนาวิศวกรรมคอมพิวเตอร์|2',
    'CPE401|Computer Engineering Project 1|โครงงานวิศวกรรมคอมพิวเตอร์ 1',
    'CPE402|Computer Engineering Project 2|โครงงานวิศวกรรมคอมพิวเตอร์ 2',
    'CPE403|Engineering Practice|การฝึกงานวิศวกรรม',
    'IT101|Introduction to Information Technology|เทคโนโลยีสารสนเทศเบื้องต้น',
    'CS1103|Computer Fundamentals|หลักมูลคอมพิวเตอร์',
    'CS1104|Web Programming|การเขียนโปรแกรมบนเว็บ',
    'CS2301|Systems Analysis and Design|การวิเคราะห์และออกแบบระบบ',
    'CS3201|Software Engineering|วิศวกรรมซอฟต์แวร์',
    'CS3202|Human-Computer Interaction|ปฏิสัมพันธ์ระหว่างมนุษย์กับคอมพิวเตอร์',
    'CS3301|Web Application Development|การพัฒนาเว็บแอปพลิเคชัน',
    'CS3302|Mobile Application Development|การพัฒนาโปรแกรมบนอุปกรณ์เคลื่อนที่',
    'CS3401|Artificial Intelligence|ปัญญาประดิษฐ์',
    'CS3402|Machine Learning|การเรียนรู้ของเครื่อง',
    'CS3403|Data Mining|การทำเหมืองข้อมูล',
    'CS3501|Information Security|ความมั่นคงของสารสนเทศ',
    'CS3502|Cryptography|วิทยาการเข้ารหัสลับ',
    'CS3601|Cloud Computing|การประมวลผลแบบคลาวด์',
    'CS3602|Distributed Systems|ระบบแบบกระจาย',
    'CS3701|Algorithm Design|การออกแบบขั้นตอนวิธี',
    'CS3702|Theory of Computation|ทฤษฎีการคำนวณ',
    'CS3801|Computer Graphics|คอมพิวเตอร์กราฟิก',
    'CS3901|Computer Science Seminar|สัมมนาวิทยาการคอมพิวเตอร์|2',
    'CS4901|Computer Science Project 1|โครงงานวิทยาการคอมพิวเตอร์ 1',
    'CS4902|Computer Science Project 2|โครงงานวิทยาการคอมพิวเตอร์ 2',
    'CS4903|Professional Practice in Computing|การฝึกงานวิชาชีพคอมพิวเตอร์',
    'ACC102|Managerial Accounting|การบัญชีเพื่อการจัดการ',
    'ECO101|Microeconomics|เศรษฐศาสตร์จุลภาค',
    'ECO102|Macroeconomics|เศรษฐศาสตร์มหภาค',
    'MGT101|Principles of Management|หลักการจัดการ',
    'MGT102|Organisational Behaviour|พฤติกรรมองค์การ',
    'MGT201|Operations Management|การจัดการการดำเนินงาน',
    'MGT202|Entrepreneurship|การเป็นผู้ประกอบการ',
    'MKT101|Principles of Marketing|หลักการตลาด',
    'FIN101|Business Finance|การเงินธุรกิจ',
    'LAW101|Business Law|กฎหมายธุรกิจ',
    'MKT201|Consumer Behaviour|พฤติกรรมผู้บริโภค',
    'MKT202|Marketing Research|การวิจัยการตลาด',
    'MKT203|Product and Brand Management|การจัดการผลิตภัณฑ์และตราสินค้า',
    'MKT204|Pricing Strategy|กลยุทธ์ราคา',
    'MKT205|Distribution Channels|การจัดการช่องทางจัดจำหน่าย',
    'MKT206|Integrated Marketing Communication|การสื่อสารการตลาดแบบบูรณาการ',
    'MKT207|Digital Marketing|การตลาดดิจิทัล',
    'MKT208|Sales Management|การบริหารการขาย',
    'MKT209|Services Marketing|การตลาดบริการ',
    'MKT210|Retail Management|การจัดการการค้าปลีก',
    'MKT301|Strategic Marketing|การตลาดเชิงกลยุทธ์',
    'MKT302|International Marketing|การตลาดระหว่างประเทศ',
    'MKT303|Customer Relationship Management|การบริหารลูกค้าสัมพันธ์',
    'MKT304|Marketing Analytics|การวิเคราะห์ข้อมูลการตลาด',
    'MKT305|Content Marketing|การตลาดเชิงเนื้อหา',
    'MKT306|Electronic Commerce|พาณิชย์อิเล็กทรอนิกส์',
    'MKT307|Marketing Ethics|จรรยาบรรณการตลาด',
    'MKT391|Marketing Seminar|สัมมนาการตลาด|2',
    'MKT401|Marketing Plan Project|โครงงานแผนการตลาด',
    'MKT402|Case Studies in Marketing|กรณีศึกษาทางการตลาด',
    'MKT403|Professional Practice in Marketing|การฝึกงานวิชาชีพการตลาด',
  ]),
];

const CATEGORIES = [
  { key: 'general', name: { en: 'General education', th: 'หมวดวิชาศึกษาทั่วไป' }, minCredits: 30 },
  { key: 'core', name: { en: 'Core courses', th: 'กลุ่มวิชาแกน' }, minCredits: 30 },
  { key: 'major', name: { en: 'Major courses', th: 'กลุ่มวิชาเฉพาะด้าน' }, minCredits: 68 },
];

const words = (text) => text.trim().split(/\s+/);

const PROGRAMS = {
  eng: {
    code: 'CPE-BENG-2565',
    name: { en: 'Bachelor of Engineering Program in Computer Engineering', th: 'หลักสูตรวิศวกรรมศาสตรบัณฑิต สาขาวิชาวิศวกรรมคอมพิวเตอร์' },
    degree: { en: 'Bachelor of Engineering (Computer Engineering)', th: 'วิศวกรรมศาสตรบัณฑิต (วิศวกรรมคอมพิวเตอร์)' },
    core: words('CPE101 CS1101 MTH101 PHY101 CS1102 MTH102 PHY102 EE201 STA201 MTH201'),
    major: words('CPE231 CS2101 CPE102 CS2202 CPE232 CS2102 CPE241 CS2201 CPE251 CS3101 CPE301 CS3102 CPE311 CPE321 CPE331 CPE341 CPE351 CPE361 CPE391 CPE381 CPE401 CPE402 CPE403'),
  },
  it: {
    code: 'CS-BSC-2565',
    name: { en: 'Bachelor of Science Program in Computer Science', th: 'หลักสูตรวิทยาศาสตรบัณฑิต สาขาวิชาวิทยาการคอมพิวเตอร์' },
    degree: { en: 'Bachelor of Science (Computer Science)', th: 'วิทยาศาสตรบัณฑิต (วิทยาการคอมพิวเตอร์)' },
    core: words('IT101 CS1101 CS1103 MTH101 CS1102 CS1104 MTH102 CS2101 CS2102 STA101'),
    major: words('CS2202 CS2201 CS2301 CS3101 CS3102 CS3201 CS3202 CS3301 CS3302 CS3401 CS3402 CS3403 CS3501 CS3502 CS3601 CS3602 CS3701 CS3702 CS3801 CS3901 CS4901 CS4902 CS4903'),
  },
  business: {
    code: 'BBA-MKT-2565',
    name: { en: 'Bachelor of Business Administration Program in Marketing', th: 'หลักสูตรบริหารธุรกิจบัณฑิต สาขาวิชาการตลาด' },
    degree: { en: 'Bachelor of Business Administration (Marketing)', th: 'บริหารธุรกิจบัณฑิต (การตลาด)' },
    core: words('MGT101 ACC101 ECO101 MKT101 ACC102 ECO102 FIN101 STA202 LAW101 MGT102'),
    major: words('MKT201 MKT202 MKT203 MKT204 MKT205 MKT206 MKT207 MKT208 MGT201 MKT209 MKT210 MGT202 MKT301 MKT302 MKT303 MKT304 MKT305 MKT306 MKT391 MKT307 MKT401 MKT402 MKT403'),
  },
  sci: {
    code: 'AM-BSC-2565',
    name: { en: 'Bachelor of Science Program in Applied Mathematics', th: 'หลักสูตรวิทยาศาสตรบัณฑิต สาขาวิชาคณิตศาสตร์ประยุกต์' },
    degree: { en: 'Bachelor of Science (Applied Mathematics)', th: 'วิทยาศาสตรบัณฑิต (คณิตศาสตร์ประยุกต์)' },
    core: words('MTH101 MTH103 PHY101 CHE101 STA101 MTH102 PHY102 CHE102 BIO101 CS1101'),
    major: words('MTH211 MTH212 CS1102 MTH213 MTH221 MTH222 MTH231 MTH241 MTH251 MTH311 MTH312 MTH321 MTH322 MTH331 MTH341 MTH342 MTH351 MTH361 MTH391 MTH371 MTH401 MTH402 MTH403'),
  },
};

const RENAMED = {
  CPE101: { en: 'Introduction to Computer Engineering', th: 'วิศวกรรมคอมพิวเตอร์เบื้องต้น' },
  CPE231: { en: 'Digital Systems and Logic Design', th: 'ระบบดิจิทัลและการออกแบบวงจรตรรกะ' },
};

function planOf(faculty) {
  const program = PROGRAMS[faculty];
  const general = GENERAL.map((c) => c.code);
  const start = [];
  for (let i = 0; i < general.length; i += 1) start.push(general[i], program.core[i]);
  return [...start, ...program.major];
}

function curriculumOf(faculty) {
  const program = PROGRAMS[faculty];
  const rows = [['general', GENERAL.map((c) => c.code)], ['core', program.core], ['major', program.major]];
  return {
    code: program.code, name: program.name, degree: program.degree, year: 2565, totalCredits: 128, categories: CATEGORIES,
    courses: rows.flatMap(([categoryKey, codes]) => codes.map((courseCode) => ({ courseCode, categoryKey, required: true }))),
  };
}

module.exports = { COURSES, GENERAL, PROGRAMS, RENAMED, planOf, curriculumOf };
