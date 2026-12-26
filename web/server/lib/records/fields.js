'use strict';

const geo = require('../geo');
const phones = require('./phones');

const GROUPS = ['education', 'results', 'personal', 'registered', 'current', 'father', 'mother', 'guardian', 'other'];
const EDITS = ['R', 'D', 'S', 'C'];

const ADDRESS = (prefix, edit, { houseCode = false } = {}) => [
  { key: `${prefix}.country`, edit, type: 'select:country', fill: 'country', name: { en: 'Country', th: 'ประเทศ' } },
  ...(houseCode ? [{ key: `${prefix}.houseCode`, edit, type: 'text', max: 11, pattern: /^\d{11}$/, name: { en: 'House registration number', th: 'เลขรหัสประจำบ้าน' } }] : []),
  { key: `${prefix}.number`, edit, type: 'text', max: 30, name: { en: 'House number', th: 'บ้านเลขที่' } },
  { key: `${prefix}.building`, edit, type: 'text', max: 120, name: { en: 'Building / village', th: 'อาคาร/หมู่บ้าน' } },
  { key: `${prefix}.moo`, edit, type: 'text', max: 10, name: { en: 'Moo', th: 'หมู่' } },
  { key: `${prefix}.soi`, edit, type: 'text', max: 120, name: { en: 'Soi', th: 'ซอย' } },
  { key: `${prefix}.road`, edit, type: 'text', max: 120, name: { en: 'Road', th: 'ถนน' } },
  { key: `${prefix}.line1`, edit, type: 'text', max: 120, fill: 'address-line1', name: { en: 'Address line 1', th: 'ที่อยู่ บรรทัดที่ 1' } },
  { key: `${prefix}.line2`, edit, type: 'text', max: 120, fill: 'address-line2', name: { en: 'Address line 2', th: 'ที่อยู่ บรรทัดที่ 2' } },
  { key: `${prefix}.city`, edit, type: 'text', max: 120, fill: 'address-level2', name: { en: 'City', th: 'เมือง' } },
  { key: `${prefix}.region`, edit, type: 'text', max: 120, fill: 'address-level1', name: { en: 'State / region', th: 'รัฐ/แคว้น/ภูมิภาค' } },
  { key: `${prefix}.subdistrict`, edit, type: 'subdistrict', name: { en: 'Subdistrict', th: 'แขวง/ตำบล' } },
  { key: `${prefix}.district`, edit, type: 'district', name: { en: 'District', th: 'เขต/อำเภอ' } },
  { key: `${prefix}.province`, edit, type: 'province', name: { en: 'Province', th: 'จังหวัด' } },
  { key: `${prefix}.postcode`, edit, type: 'postcode', fill: 'postal-code', name: { en: 'Postcode', th: 'รหัสไปรษณีย์' } },
  { key: `${prefix}.phone`, edit: 'S', type: 'phone', name: { en: 'Home phone', th: 'เบอร์โทรศัพท์บ้าน' } },
];

const PARENT = (who, th, en) => [
  { key: `${who}.name`, edit: 'D', type: 'text2', max: 160, name: { en: `${en}'s name`, th: `ชื่อ${th}` } },
  { key: `${who}.status`, edit: 'S', type: 'select:parentStatus', name: { en: `${en}'s status`, th: `สถานภาพ${th}` } },
  { key: `${who}.income`, edit: 'S', type: 'select:income', income: true, name: { en: `${en}'s income`, th: `ข้อมูลรายได้${th}` } },
  { key: `${who}.occupation`, edit: 'S', type: 'select:occupation', name: { en: `${en}'s occupation`, th: `ข้อมูลอาชีพ${th}` } },
];

const RAW = [
  ['education', [
    { key: 'studentId', edit: 'R', type: 'text', source: 'account', name: { en: 'Student ID', th: 'รหัสนักศึกษา' } },
    { key: 'name.th', edit: 'D', type: 'text', max: 120, fill: 'name', name: { en: 'Full name (Thai)', th: 'ชื่อ-นามสกุล (ไทย)' } },
    { key: 'name.en', edit: 'D', type: 'text', max: 120, fill: 'name', name: { en: 'Full name (English)', th: 'ชื่อ-นามสกุล (อังกฤษ)' } },
    { key: 'facultyId', edit: 'R', type: 'text', source: 'org', name: { en: 'Faculty', th: 'คณะ' } },
    { key: 'campusId', edit: 'R', type: 'text', source: 'org', name: { en: 'Campus / centre', th: 'วิทยาเขต / ศูนย์' } },
    { key: 'curriculumId', edit: 'R', type: 'curriculum', name: { en: 'Curriculum', th: 'หลักสูตร' } },
    { key: 'majorId', edit: 'R', type: 'text', max: 60, name: { en: 'Major / track', th: 'วิชาเอก/กลุ่มวิชา/แขนงวิชา' } },
    { key: 'level', edit: 'R', type: 'select:level', name: { en: 'Level of study', th: 'ระดับการศึกษา' } },
    { key: 'degree', edit: 'R', type: 'text2', source: 'curriculum', name: { en: 'Degree', th: 'ชื่อปริญญา' } },
    { key: 'admission.year', edit: 'R', type: 'number', min: 1950, max: 2100, year: true, integer: true, name: { en: 'Year of admission', th: 'ปีการศึกษาที่เข้า' } },
    { key: 'admission.date', edit: 'R', type: 'date', name: { en: 'Date of admission', th: 'วันที่เข้าศึกษา' } },
    { key: 'status', edit: 'R', type: 'select:studentStatus', name: { en: 'Student status', th: 'สถานภาพนักศึกษา' } },
    { key: 'admission.method', edit: 'R', type: 'select:admissionMethod', name: { en: 'Admission method', th: 'วิธีรับเข้า' } },
    { key: 'previous.qualification', edit: 'R', type: 'select:qualification', name: { en: 'Previous qualification', th: 'วุฒิก่อนเข้ารับการศึกษา' } },
    { key: 'previous.institution', edit: 'R', type: 'text2', max: 200, name: { en: 'Previous institution', th: 'สถานศึกษาที่จบก่อนเข้ารับการศึกษา' } },
    { key: 'advisorId', edit: 'R', type: 'text', source: 'account', name: { en: 'Advisor', th: 'อาจารย์ที่ปรึกษา' } },
    { key: 'programType', edit: 'R', type: 'select:programType', name: { en: 'Programme type', th: 'ประเภทโครงการ' } },
    { key: 'cohortGroup', edit: 'R', type: 'text', max: 20, name: { en: 'Group', th: 'กลุ่ม' } },
  ]],
  ['results', [
    { key: 'creditsCounted', edit: 'C', type: 'number', min: 0, max: 999, name: { en: 'Credits counted', th: 'หน่วยกิตคำนวณ' } },
    { key: 'creditsEarned', edit: 'C', type: 'number', min: 0, max: 999, name: { en: 'Credits earned', th: 'หน่วยกิตที่ผ่าน' } },
    { key: 'gpax', edit: 'C', type: 'number', min: 0, max: 4, name: { en: 'Cumulative GPA', th: 'คะแนนเฉลี่ยสะสม (GPAX)' } },
  ]],
  ['personal', [
    { key: 'birth.date', edit: 'D', type: 'date', past: true, fill: 'bday', name: { en: 'Date of birth', th: 'วันเดือนปีเกิด' } },
    { key: 'birth.province', edit: 'D', type: 'province', name: { en: 'Province of birth', th: 'จังหวัดที่เกิด' } },
    { key: 'nationality', edit: 'D', type: 'select:nationality', name: { en: 'Nationality', th: 'สัญชาติ' } },
    { key: 'religion', edit: 'S', type: 'select:religion', sensitive: true, name: { en: 'Religion', th: 'ศาสนา' } },
    { key: 'bloodGroup', edit: 'S', type: 'select:bloodGroup', sensitive: true, name: { en: 'Blood group', th: 'หมู่โลหิต' } },
    { key: 'mobile', edit: 'S', type: 'phone', fill: 'tel', name: { en: 'Mobile phone', th: 'เบอร์โทรศัพท์มือถือ' } },
    { key: 'email.personal', edit: 'S', type: 'email', fill: 'email', name: { en: 'Personal email', th: 'อีเมลส่วนตัว' } },
    { key: 'email.google', edit: 'R', type: 'email', name: { en: 'Institutional Google email', th: 'อีเมล Google ของสถาบัน' } },
    { key: 'email.microsoft', edit: 'R', type: 'email', name: { en: 'Institutional Microsoft email', th: 'อีเมล Microsoft ของสถาบัน' } },
  ]],
  ['registered', ADDRESS('registered', 'D', { houseCode: true })],
  ['current', ADDRESS('current', 'S')],
  ['father', PARENT('father', 'บิดา', 'Father')],
  ['mother', PARENT('mother', 'มารดา', 'Mother')],
  ['guardian', [
    { key: 'guardian.name', edit: 'S', type: 'text2', max: 160, name: { en: 'Guardian\'s name', th: 'ชื่อผู้ปกครอง' } },
    { key: 'guardian.income', edit: 'S', type: 'select:income', income: true, name: { en: 'Guardian\'s income', th: 'ข้อมูลรายได้ผู้ปกครอง' } },
    { key: 'guardian.occupation', edit: 'S', type: 'select:occupation', name: { en: 'Guardian\'s occupation', th: 'ข้อมูลอาชีพผู้ปกครอง' } },
    { key: 'guardian.relationship', edit: 'S', type: 'select:relationship', name: { en: 'Relationship to student', th: 'ความเกี่ยวข้องผู้ปกครอง' } },
    { key: 'guardian.phone', edit: 'S', type: 'phone', name: { en: 'Guardian\'s phone', th: 'เบอร์โทรศัพท์ผู้ปกครอง' } },
  ]],
  ['other', [
    { key: 'other.parentsStatus', edit: 'S', type: 'select:parentsMarital', name: { en: 'Parents\' marital status', th: 'ข้อมูลสถานภาพบิดามารดา' } },
    { key: 'other.disability', edit: 'D', type: 'select:disability', sensitive: true, name: { en: 'Disability', th: 'ข้อมูลความพิการ' } },
    { key: 'other.interests', edit: 'S', type: 'text', max: 1000, name: { en: 'Skills and interests', th: 'ความถนัด/ความสนใจพิเศษ' } },
    { key: 'other.firstGeneration', edit: 'S', type: 'yesno', name: { en: 'First in family to study for a bachelor\'s degree', th: 'การเป็นคนแรกของครอบครัวที่ได้เข้าเรียนในระดับปริญญาตรี' } },
  ]],
];

const FAMILY_GROUPS = new Set(['father', 'mother', 'guardian']);
const ADVISOR_KEYS = new Set(['mobile', 'email.personal', 'email.google', 'email.microsoft', 'guardian.phone']);

function classOf(f) {
  if (f.sensitive) return 'sensitive';
  if (f.income) return 'income';
  if (f.group === 'education') return 'education';
  if (f.group === 'results') return 'results';
  if (FAMILY_GROUPS.has(f.group) || f.key === 'other.parentsStatus') return 'family';
  return 'contact';
}

const FIELDS = RAW.flatMap(([group, list]) => list.map((f) => {
  const out = { ...f, group };
  out.cls = classOf(out);
  out.changeGroup = out.cls === 'sensitive' || out.cls === 'income' ? 'sensitive' : group;
  return Object.freeze(out);
}));
const BY_KEY = new Map(FIELDS.map((f) => [f.key, f]));
const KEYS = FIELDS.map((f) => f.key);
const DERIVED = new Set(FIELDS.filter((f) => f.source).map((f) => f.key));
const STORED = FIELDS.filter((f) => !f.source);
const OPEN_KEYS = new Set(STORED.filter((f) => f.group === 'education').map((f) => f.key));
const CHANGE_GROUPS = [...new Set(FIELDS.map((f) => f.changeGroup))];
const REQUIRED = ['name.th', 'name.en', 'curriculumId', 'level', 'admission.year', 'status', 'birth.date', 'nationality', 'mobile', 'registered.province'];
const CONSENT_KEYS = FIELDS.filter((f) => f.sensitive).map((f) => f.key);
const NOT_STATED = { religion: 'notStated', bloodGroup: 'unknown', 'other.disability': 'notStated' };
const isEmpty = (v) => v === null || v === undefined || v === '';
const isSensitiveField = (key) => BY_KEY.has(key) && BY_KEY.get(key).changeGroup === 'sensitive';
const needsConsent = (key, v) => CONSENT_KEYS.includes(key) && !isEmpty(v) && v !== NOT_STATED[key];
const CLASSES = ['education', 'results', 'contact', 'family', 'sensitive', 'income'];

const L = (key, en, th) => ({ key, name: { en, th } });
const NOT_ISO = new Set('AC AN BU CP CQ CS DD DG DY EA EU EZ FX HV IC NH QO RH SU TA TP UK UN VD XA XB XK YD YU ZR ZZ'.split(' '));

function nationalities() {
  const en = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
  const th = new Intl.DisplayNames(['th'], { type: 'region', fallback: 'none' });
  const out = [];
  for (let a = 65; a < 91; a += 1) {
    for (let b = 65; b < 91; b += 1) {
      const code = String.fromCharCode(a, b);
      const name = en.of(code);
      if (!name || name === code || NOT_ISO.has(code)) continue;
      out.push(L(code, name, th.of(code) || name));
    }
  }
  return out.sort((x, y) => (x.key === 'TH' ? -1 : y.key === 'TH' ? 1 : x.name.en.localeCompare(y.name.en)));
}

const LISTS = {
  level: [L('certificate', 'Certificate', 'ประกาศนียบัตร'), L('diploma', 'Diploma', 'อนุปริญญา'), L('highVocational', 'Higher vocational certificate', 'ประกาศนียบัตรวิชาชีพชั้นสูง'), L('bachelor', 'Bachelor\'s degree', 'ปริญญาตรี'), L('graduateDiploma', 'Graduate diploma', 'ประกาศนียบัตรบัณฑิต'), L('master', 'Master\'s degree', 'ปริญญาโท'), L('doctoral', 'Doctoral degree', 'ปริญญาเอก')],
  studentStatus: [L('studying', 'Studying', 'กำลังศึกษา'), L('leave', 'On leave', 'ลาพักการศึกษา'), L('suspended', 'Suspended', 'ถูกพักการศึกษา'), L('graduated', 'Graduated', 'สำเร็จการศึกษา'), L('resigned', 'Resigned', 'ลาออก'), L('dismissed', 'No longer a student', 'พ้นสภาพ')],
  admissionMethod: [L('portfolio', 'Portfolio', 'แฟ้มสะสมผลงาน'), L('quota', 'Quota', 'โควตา'), L('admission', 'Central admission', 'รับกลางร่วมกัน'), L('direct', 'Direct admission', 'รับตรงอิสระ'), L('transfer', 'Credit transfer', 'เทียบโอน'), L('other', 'Other', 'อื่นๆ')],
  qualification: [L('highSchool', 'Upper secondary school', 'มัธยมศึกษาตอนปลาย'), L('vocational', 'Vocational certificate', 'ประกาศนียบัตรวิชาชีพ'), L('highVocational', 'Higher vocational certificate', 'ประกาศนียบัตรวิชาชีพชั้นสูง'), L('diploma', 'Diploma', 'อนุปริญญา'), L('equivalent', 'Equivalent (GED and others)', 'เทียบเท่า (GED และอื่นๆ)'), L('bachelor', 'Bachelor\'s degree', 'ปริญญาตรี'), L('master', 'Master\'s degree', 'ปริญญาโท'), L('other', 'Other', 'อื่นๆ')],
  religion: [L('buddhism', 'Buddhism', 'พุทธ'), L('islam', 'Islam', 'อิสลาม'), L('christianity', 'Christianity', 'คริสต์'), L('hinduism', 'Hinduism', 'ฮินดู'), L('sikhism', 'Sikhism', 'ซิกข์'), L('none', 'No religion', 'ไม่นับถือศาสนา'), L('other', 'Other', 'อื่นๆ'), L('notStated', 'Prefer not to say', 'ไม่ประสงค์จะระบุ')],
  bloodGroup: [
    ...['A', 'B', 'AB', 'O'].flatMap((g) => [L(`${g}+`, `${g} Rh+`, `${g} Rh+`), L(`${g}-`, `${g} Rh-`, `${g} Rh-`), L(g, `${g} (Rh not known)`, `${g} (ไม่ทราบ Rh)`)]),
    L('unknown', 'Not known', 'ไม่ทราบ'),
  ],
  parentStatus: [L('alive', 'Alive', 'มีชีวิตอยู่'), L('deceased', 'Deceased', 'ถึงแก่กรรม'), L('unknown', 'Not known', 'ไม่ทราบ')],
  income: [L('none', 'No income', 'ไม่มีรายได้'), L('lt10k', 'Under 10,000 baht a month', 'ต่ำกว่า 10,000 บาทต่อเดือน'), L('10k-30k', '10,000–30,000 baht a month', '10,000–30,000 บาทต่อเดือน'), L('30k-50k', '30,001–50,000 baht a month', '30,001–50,000 บาทต่อเดือน'), L('50k-100k', '50,001–100,000 baht a month', '50,001–100,000 บาทต่อเดือน'), L('gt100k', 'Over 100,000 baht a month', 'มากกว่า 100,000 บาทต่อเดือน'), L('unknown', 'Not known', 'ไม่ทราบ')],
  occupation: [
    L('isco1', 'Managers', 'ผู้จัดการ'), L('isco2', 'Professionals', 'ผู้ประกอบวิชาชีพ'), L('isco3', 'Technicians and associate professionals', 'ผู้ประกอบวิชาชีพด้านเทคนิคและสาขาอื่นๆ'),
    L('isco4', 'Clerical support workers', 'เสมียนและเจ้าหน้าที่สนับสนุน'), L('isco5', 'Service and sales workers', 'พนักงานบริการและพนักงานขาย'),
    L('isco6', 'Skilled agricultural, forestry and fishery workers', 'ผู้ปฏิบัติงานที่มีทักษะด้านการเกษตร ป่าไม้ และประมง'), L('isco7', 'Craft and related trades workers', 'ผู้ปฏิบัติงานด้านความสามารถทางฝีมือและธุรกิจอื่นๆ ที่เกี่ยวข้อง'),
    L('isco8', 'Plant and machine operators and assemblers', 'ผู้ปฏิบัติการโรงงานและเครื่องจักร และผู้ประกอบ'), L('isco9', 'Elementary occupations', 'อาชีพขั้นพื้นฐาน'),
    L('isco0', 'Armed forces occupations', 'อาชีพทางการทหาร'), L('notWorking', 'Not working', 'ไม่ได้ประกอบอาชีพ'), L('retired', 'Retired', 'เกษียณ'), L('other', 'Other', 'อื่นๆ'),
  ],
  relationship: [L('father', 'Father', 'บิดา'), L('mother', 'Mother', 'มารดา'), L('grandparent', 'Grandparent', 'ปู่ ย่า ตา ยาย'), L('sibling', 'Brother or sister', 'พี่น้อง'), L('relative', 'Other relative', 'ญาติ'), L('other', 'Other', 'อื่นๆ')],
  parentsMarital: [L('together', 'Living together', 'อยู่ด้วยกัน'), L('separated', 'Separated', 'แยกกันอยู่'), L('divorced', 'Divorced', 'หย่าร้าง'), L('fatherDeceased', 'Father deceased', 'บิดาถึงแก่กรรม'), L('motherDeceased', 'Mother deceased', 'มารดาถึงแก่กรรม'), L('bothDeceased', 'Both deceased', 'ถึงแก่กรรมทั้งคู่'), L('unknown', 'Not known', 'ไม่ทราบ')],
  disability: [L('none', 'None', 'ไม่มี'), L('visual', 'Seeing', 'ทางการมองเห็น'), L('hearing', 'Hearing or communication', 'ทางการได้ยินหรือสื่อความหมาย'), L('physical', 'Movement or physical', 'ทางการเคลื่อนไหวหรือทางร่างกาย'), L('mental', 'Mental or behavioural', 'ทางจิตใจหรือพฤติกรรม'), L('intellectual', 'Intellectual', 'ทางสติปัญญา'), L('learning', 'Learning', 'ทางการเรียนรู้'), L('autism', 'Autism', 'ออทิสติก'), L('other', 'Other', 'อื่นๆ'), L('notStated', 'Prefer not to say', 'ไม่ประสงค์จะระบุ')],
  yesno: [L('yes', 'Yes', 'ใช่'), L('no', 'No', 'ไม่ใช่'), L('unknown', 'Not known', 'ไม่ทราบ')],
  programType: [L('regular', 'Regular programme', 'ภาคปกติ'), L('special', 'Special programme', 'ภาคสมทบ')],
};
const RETIRED_BUILTIN = {
  occupation: [L('government', 'Civil servant', 'รับราชการ'), L('stateEnterprise', 'State enterprise employee', 'พนักงานรัฐวิสาหกิจ'), L('private', 'Private company employee', 'พนักงานบริษัทเอกชน'), L('business', 'Own business or trade', 'ค้าขาย/ธุรกิจส่วนตัว'), L('farmer', 'Farmer', 'เกษตรกร'), L('labourer', 'Hired labourer', 'รับจ้างทั่วไป'), L('unemployed', 'Not working', 'ไม่ได้ประกอบอาชีพ')],
};
let nationalityList = null;
const CUSTOM_LISTS = new Set(['level', 'studentStatus', 'admissionMethod', 'programType']);
const listOf = (name, custom = null) => {
  if (name === 'nationality' || name === 'country') return nationalityList || (nationalityList = nationalities());
  if (!Object.prototype.hasOwnProperty.call(LISTS, name)) return null;
  const added = custom && CUSTOM_LISTS.has(name) && Array.isArray(custom[name]) ? custom[name] : null;
  if (!added) return LISTS[name];
  const out = new Map(LISTS[name].map((x) => [x.key, x]));
  for (const x of added) {
    if (!x || typeof x.key !== 'string') continue;
    if (x.hidden === true) out.delete(x.key);
    else if (x.name) out.set(x.key, { key: x.key, name: { ...x.name } });
  }
  return [...out.values()];
};
const OTHER_LISTS = new Set(['qualification', 'occupation', 'relationship', 'nationality']);
const LIST_NAMES = [...Object.keys(LISTS), 'nationality', 'country'];

const listName = (f) => (f.type.startsWith('select:') ? f.type.slice(7) : f.type === 'yesno' ? 'yesno' : '');

class FieldError extends Error {
  constructor(field, code) {
    super(code);
    this.field = field;
    this.code = code;
  }
}

const isPlain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const wellFormed = (s) => typeof s === 'string' && !LONE_SURROGATE.test(s);
const textOf = (v, max) => {
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  if (!wellFormed(String(v))) return null;
  const s = String(v).normalize('NFC').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return s.length > max ? undefined : s;
};
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,63}$/;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MIN_YEAR = 1900;
const maxYear = () => new Date().getUTCFullYear() + 1;

function cleanPhone(v) {
  const raw = textOf(v, 40);
  if (!raw) return raw === '' ? '' : null;
  return phones.parse(raw);
}

function cleanDate(v, f) {
  const s = textOf(v, 10);
  const m = s ? ISO_DATE.exec(s) : null;
  if (!m) return null;
  const d = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s || Number(m[1]) < MIN_YEAR || Number(m[1]) > maxYear()) return null;
  if (f.past && d.getTime() > Date.now()) return null;
  return s;
}

function cleanPlace(v, level) {
  if (isPlain(v)) {
    if (v.abroad !== true) return null;
    const typed = textOf(v.typed, 120);
    return typed ? { abroad: true, typed } : null;
  }
  const id = typeof v === 'number' || (typeof v === 'string' && /^\d{1,6}$/.test(v)) ? Number(v) : NaN;
  const found = level === 'province' ? geo.province(id) : level === 'district' ? geo.district(id) : geo.subdistrict(id);
  return found ? found.id : null;
}

function cleanSelect(v, f, custom) {
  const name = listName(f);
  const list = listOf(name, custom);
  if (OTHER_LISTS.has(name) && isPlain(v)) {
    const other = textOf(v.other, 120);
    return other ? { other } : null;
  }
  if (typeof v !== 'string') return null;
  const hit = list.find((x) => x.key === v);
  return hit ? hit.key : null;
}

function cleanValue(f, v, custom = null) {
  if (v === null || v === undefined || v === '') return null;
  let out;
  if (f.type === 'text') {
    out = textOf(v, f.max || 200);
    if (out && f.pattern && !f.pattern.test(out)) out = null;
  } else if (f.type === 'text2') {
    if (!isPlain(v)) throw new FieldError(f.key, 'invalid');
    const th = textOf(v.th === undefined ? '' : v.th, f.max || 200);
    const en = textOf(v.en === undefined ? '' : v.en, f.max || 200);
    if (th === undefined || en === undefined || th === null || en === null) throw new FieldError(f.key, 'too_long');
    out = th || en ? { th, en } : '';
  } else if (f.type === 'date') out = cleanDate(v, f);
  else if (f.type === 'phone') out = cleanPhone(v);
  else if (f.type === 'email') {
    const s = textOf(v, 254);
    out = s && EMAIL.test(s) ? s.toLowerCase() : null;
  } else if (f.type === 'province' || f.type === 'district' || f.type === 'subdistrict') out = cleanPlace(v, f.type);
  else if (f.type === 'postcode') {
    const s = textOf(v, 16);
    out = s && /^[A-Za-z0-9](?:[A-Za-z0-9 -]{0,14}[A-Za-z0-9])?$/.test(s) ? s : null;
  } else if (f.type === 'number') {
    const n = typeof v === 'number' ? v : typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : NaN;
    const top = f.year ? maxYear() : f.max;
    out = Number.isFinite(n) && n >= f.min && n <= top && (!f.integer || Number.isInteger(n)) ? Math.round(n * 100) / 100 : null;
  } else if (f.type === 'curriculum') out = textOf(v, 80) || null;
  else out = cleanSelect(v, f, custom);
  if (out === undefined) throw new FieldError(f.key, 'too_long');
  if (out === null) throw new FieldError(f.key, 'invalid');
  return out === '' ? null : out;
}

function cleanValues(values, allowed, custom = null) {
  if (!isPlain(values)) throw new FieldError('values', 'invalid');
  const keys = Object.keys(values);
  if (!keys.length || keys.length > FIELDS.length) throw new FieldError('values', 'required');
  const out = {};
  for (const key of keys) {
    const f = BY_KEY.get(key);
    if (!f || f.source || !allowed(f)) throw new FieldError(key, 'not_allowed');
    out[key] = cleanValue(f, values[key], custom);
  }
  return out;
}

const PLACE_LEVELS = ['province', 'district', 'subdistrict'];
const THAI_TEXT = ['houseCode', 'number', 'building', 'moo', 'soi', 'road'];
const INTL_TEXT = ['line1', 'line2', 'city', 'region'];

function foreignAddress(values, prefix) {
  const country = values[`${prefix}.country`];
  if (typeof country === 'string' && country) return country !== 'TH';
  return PLACE_LEVELS.some((level) => isPlain(values[`${prefix}.${level}`]));
}

function checkAddresses(merged) {
  for (const prefix of ['registered', 'current']) {
    const get = (k) => merged[`${prefix}.${k}`];
    const country = typeof get('country') === 'string' && get('country') ? get('country') : null;
    const foreign = Boolean(country && country !== 'TH');
    const legacy = PLACE_LEVELS.some((level) => isPlain(get(level)));
    if (foreign || legacy) {
      if (country === 'TH') throw new FieldError(`${prefix}.province`, 'mixed_abroad');
      for (const level of PLACE_LEVELS) {
        const v = get(level);
        if (foreign ? !isEmpty(v) : v !== null && v !== undefined && !isPlain(v)) throw new FieldError(`${prefix}.${level}`, 'mixed_abroad');
      }
      if (foreign) for (const k of THAI_TEXT) if (!isEmpty(get(k))) throw new FieldError(`${prefix}.${k}`, 'mixed_abroad');
      continue;
    }
    for (const k of INTL_TEXT) if (!isEmpty(get(k))) throw new FieldError(`${prefix}.${country ? k : 'country'}`, country ? 'mixed_abroad' : 'required');
    const p = get('province');
    const d = get('district');
    const s = get('subdistrict');
    if (d && p && (geo.district(d) || {}).provinceId !== p) throw new FieldError(`${prefix}.district`, 'not_in_province');
    if (s && d && (geo.subdistrict(s) || {}).districtId !== d) throw new FieldError(`${prefix}.subdistrict`, 'not_in_district');
    if (!isEmpty(get('postcode')) && !/^\d{5}$/.test(get('postcode'))) throw new FieldError(`${prefix}.postcode`, 'invalid');
  }
}

function canonical(v) {
  if (Array.isArray(v)) return v.map(canonical);
  if (isPlain(v)) return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])]));
  return v === undefined ? null : v;
}

const same = (a, b) => JSON.stringify(canonical(a === undefined ? null : a)) === JSON.stringify(canonical(b === undefined ? null : b));

function retiredOf(name, custom) {
  const out = new Map();
  const shown = new Set(listOf(name, custom).map((x) => x.key));
  for (const x of RETIRED_BUILTIN[name] || []) if (!shown.has(x.key)) out.set(x.key, x);
  const saved = custom && CUSTOM_LISTS.has(name) && Array.isArray(custom[name]) ? custom[name] : [];
  const builtIn = new Map((LISTS[name] || []).map((x) => [x.key, x]));
  for (const x of saved) {
    if (!x || !x.hidden || typeof x.key !== 'string') continue;
    const base = builtIn.get(x.key);
    out.set(x.key, x.name && x.name.en ? { key: x.key, name: x.name } : base || { key: x.key, name: { en: x.key, th: x.key } });
  }
  return [...out.values()].map((x) => ({ key: x.key, name: { ...x.name } }));
}

function listsView(custom = null) {
  const out = {};
  const retired = {};
  for (const name of LIST_NAMES) {
    out[name] = listOf(name, custom).map((x) => ({ key: x.key, name: { ...x.name } }));
    const gone = retiredOf(name, custom);
    if (gone.length) retired[name] = gone;
  }
  return { lists: out, retired, otherAllowed: [...OTHER_LISTS] };
}

const BE_OFFSET = 543;
const yearShown = (year, era) => (year === null || year === undefined || year === '' || !Number.isFinite(Number(year)) ? '' : String(Number(year) + (era === 'BE' ? BE_OFFSET : 0)));

function registryView() {
  return FIELDS.map((f) => ({
    key: f.key, group: f.group, edit: f.edit, type: f.type, name: { ...f.name }, cls: f.cls, changeGroup: f.changeGroup,
    ...(f.sensitive ? { sensitive: true } : {}), ...(f.income ? { income: true } : {}), ...(f.year ? { year: true } : {}), ...(f.source ? { source: f.source } : {}), ...(f.max ? { max: f.max } : {}), ...(f.fill ? { fill: f.fill } : {}),
  }));
}

module.exports = {
  REQUIRED, CONSENT_KEYS, CUSTOM_LISTS, isEmpty, isSensitiveField, needsConsent,
  FIELDS, BY_KEY, KEYS, GROUPS, EDITS, CLASSES, DERIVED, STORED, OPEN_KEYS, CHANGE_GROUPS, ADVISOR_KEYS, OTHER_LISTS, LIST_NAMES,
  foreignAddress, THAI_TEXT, INTL_TEXT, wellFormed, listOf, listName, cleanValue, cleanValues, checkAddresses, canonical, same, listsView, registryView, FieldError, isPlain, BE_OFFSET, yearShown,
};
