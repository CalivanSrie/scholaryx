// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { paragraph, list, sections, numbered } = require('./blocks');

const SECTIONS = numbered([
  ['About these terms', 'ข้อกำหนดนี้'],
  ['Accounts', 'บัญชีผู้ใช้'],
  ['Keeping your account secure', 'การรักษาความปลอดภัยของบัญชี'],
  ['Acceptable use', 'การใช้งานที่ยอมรับได้'],
  ['Content you submit', 'ข้อมูลและเนื้อหาที่ท่านส่ง'],
  ['Electronic documents and records', 'เอกสารและธุรกรรมทางอิเล็กทรอนิกส์'],
  ['Intellectual property', 'ทรัพย์สินทางปัญญา'],
  ['Availability and changes to the service', 'ความพร้อมให้บริการและการเปลี่ยนแปลงบริการ'],
  ['Suspension and termination', 'การระงับและการยุติการใช้งาน'],
  ['Limitation of liability', 'ข้อจำกัดความรับผิด'],
  ['Personal data and cookies', 'ข้อมูลส่วนบุคคลและคุกกี้'],
  ['Changes to these terms', 'การเปลี่ยนแปลงข้อกำหนดนี้'],
  ['Governing law and disputes', 'กฎหมายที่ใช้บังคับและการระงับข้อพิพาท'],
  ['Contact us', 'ช่องทางติดต่อ'],
]);

const section = sections(SECTIONS);

const DEMO = {
  title: {
    en: 'Terms of Use — Scholaryx demonstration site',
    th: 'ข้อกำหนดและเงื่อนไขการใช้งาน — เว็บไซต์สาธิต Scholaryx',
  },
  blocks: [
    section(1),
    paragraph(
      'These Terms of Use apply to this demonstration site of the Scholaryx software (the "demo site"). The demo site is run by the institution, organisation or person that installed it ("we", "us", "our"). It shows how the Scholaryx software works, using a fictional sample university. By using the demo site you agree to these terms. If you do not agree, please do not use it.',
      'ข้อกำหนดและเงื่อนไขการใช้งานฉบับนี้ใช้กับเว็บไซต์สาธิตของซอฟต์แวร์ Scholaryx แห่งนี้ ("เว็บไซต์สาธิต") ซึ่งดำเนินการโดยสถาบัน องค์กร หรือบุคคลที่ติดตั้งเว็บไซต์นี้ ("เรา") เว็บไซต์สาธิตมีไว้แสดงการทำงานของซอฟต์แวร์ Scholaryx โดยใช้มหาวิทยาลัยตัวอย่างที่สมมติขึ้น การใช้เว็บไซต์สาธิตถือว่าท่านยอมรับข้อกำหนดนี้ หากท่านไม่ยอมรับ โปรดอย่าใช้เว็บไซต์สาธิต',
    ),

    section(2),
    paragraph(
      'Visitors sign in with shared demonstration accounts of a student, a teacher, a member of staff, an approver and an administrator. The text and files that you send are replaced with sample content before they are saved. Anyone who uses the same account can see the choices, dates and short numbers that you enter, and that something was sent. Everything that visitors enter is deleted automatically every night at 03:00 Bangkok time (UTC+7), and on some demo sites also each time the service starts. Some features of a real installation are switched off on the demo site, such as sending e-mail, online applications for admission and single sign-on, and uploads are limited in size.',
      'ผู้เยี่ยมชมเข้าสู่ระบบด้วยบัญชีสาธิตที่ใช้ร่วมกัน ได้แก่ บัญชีนักศึกษา อาจารย์ บุคลากร ผู้อนุมัติ และผู้ดูแลระบบ ข้อความและไฟล์ที่ท่านส่งจะถูกแทนด้วยเนื้อหาตัวอย่างก่อนบันทึก ผู้ที่ใช้บัญชีเดียวกันจะเห็นตัวเลือก วันที่ และตัวเลขสั้นๆ ที่ท่านกรอก รวมถึงเห็นว่ามีการส่งรายการ ทุกสิ่งที่ผู้เยี่ยมชมกรอกจะถูกลบโดยอัตโนมัติทุกคืนเวลา 03:00 น. ตามเวลาประเทศไทย (UTC+7) และเว็บไซต์สาธิตบางแห่งลบทุกครั้งที่บริการเริ่มทำงานใหม่ด้วย ความสามารถบางอย่างของระบบจริงถูกปิดไว้บนเว็บไซต์สาธิต เช่น การส่งอีเมล การสมัครเข้าศึกษาออนไลน์ และการเข้าสู่ระบบแบบรวมศูนย์ และมีการจำกัดขนาดไฟล์ที่อัปโหลด',
    ),

    section(3),
    paragraph(
      'The demonstration accounts are shared, so do not change their passwords or settings in a way that stops other visitors from using them, and do not use them to store anything that you wish to keep private. Sign out when you have finished, especially on a shared device.',
      'บัญชีสาธิตเป็นบัญชีที่ใช้ร่วมกัน ท่านจึงไม่ควรเปลี่ยนรหัสผ่านหรือการตั้งค่าในลักษณะที่ทำให้ผู้เยี่ยมชมคนอื่นใช้งานไม่ได้ และไม่ควรใช้บัญชีเหล่านี้เก็บสิ่งที่ท่านต้องการเก็บเป็นความลับ โปรดออกจากระบบเมื่อใช้งานเสร็จ โดยเฉพาะบนอุปกรณ์ที่ใช้ร่วมกับผู้อื่น',
    ),

    section(4),
    paragraph(
      'When you use the demo site, you must not:',
      'ในการใช้เว็บไซต์สาธิต ท่านต้องไม่',
    ),
    list(
      [
        'enter real personal data, about yourself or anyone else, or upload real documents or photographs;',
        'use the demo site for any unlawful purpose, or in breach of the Computer-Related Crime Act B.E. 2550 (2007) and its amendments;',
        'try to gain access to parts of the demo site, or to the server behind it, that are not offered to visitors;',
        'upload malicious software, or content that is unlawful, defamatory or obscene, or that infringes the rights of others;',
        'disrupt or overload the demo site, or try to get around its security measures or limits;',
        'collect data from the demo site by automated means, except for reasonable testing of its accessibility or performance.',
      ],
      [
        'กรอกข้อมูลส่วนบุคคลจริงของท่านหรือของผู้อื่น หรืออัปโหลดเอกสารหรือรูปภาพจริง',
        'ใช้เว็บไซต์สาธิตเพื่อวัตถุประสงค์ที่ผิดกฎหมาย หรือฝ่าฝืนพระราชบัญญัติว่าด้วยการกระทำความผิดเกี่ยวกับคอมพิวเตอร์ พ.ศ. 2550 และที่แก้ไขเพิ่มเติม',
        'พยายามเข้าถึงส่วนของเว็บไซต์สาธิตหรือเครื่องแม่ข่ายเบื้องหลังที่ไม่ได้เปิดให้ผู้เยี่ยมชมใช้',
        'อัปโหลดโปรแกรมไม่พึงประสงค์ หรือเนื้อหาที่ผิดกฎหมาย หมิ่นประมาท ลามกอนาจาร หรือละเมิดสิทธิของผู้อื่น',
        'รบกวนหรือทำให้เว็บไซต์สาธิตทำงานเกินกำลัง หรือพยายามหลบเลี่ยงมาตรการความปลอดภัยหรือข้อจำกัดของเว็บไซต์',
        'เก็บข้อมูลจากเว็บไซต์สาธิตด้วยวิธีอัตโนมัติ เว้นแต่เป็นการทดสอบการเข้าถึงหรือประสิทธิภาพในขอบเขตที่สมเหตุสมผล',
      ],
    ),
    paragraph(
      'If you find a security problem, please report it to us instead of making use of it.',
      'หากท่านพบปัญหาด้านความปลอดภัย โปรดแจ้งเราแทนการใช้ประโยชน์จากปัญหานั้น',
    ),

    section(5),
    paragraph(
      'You are responsible for what you enter or upload. Use made-up names and text, and upload only files that you have the right to share. We may delete any content at any time, and all content entered by visitors is deleted at the next nightly reset.',
      'ท่านเป็นผู้รับผิดชอบต่อสิ่งที่ท่านกรอกหรืออัปโหลด โปรดใช้ชื่อและข้อความที่สมมติขึ้น และอัปโหลดเฉพาะไฟล์ที่ท่านมีสิทธิเผยแพร่ เราอาจลบเนื้อหาใดๆ ได้ทุกเมื่อ และเนื้อหาทั้งหมดที่ผู้เยี่ยมชมกรอกจะถูกลบในการล้างข้อมูลประจำคืนครั้งถัดไป',
    ),

    section(6),
    paragraph(
      'Requests, approvals, grades, transcripts, certificates, signatures and verification codes produced on the demo site are samples. They have no legal effect, do not prove anything about any person, and must not be presented as real documents.',
      'คำร้อง การอนุมัติ ผลการเรียน ใบแสดงผลการเรียน หนังสือรับรอง ลายมือชื่อ และรหัสตรวจสอบที่สร้างขึ้นบนเว็บไซต์สาธิตเป็นเพียงตัวอย่าง ไม่มีผลทางกฎหมาย ไม่ใช้เป็นหลักฐานเกี่ยวกับบุคคลใด และห้ามนำไปแสดงเป็นเอกสารจริง',
    ),

    section(7),
    paragraph(
      'The Scholaryx software is licensed under the MIT License. The sample university, its people and its content are fictional and are provided only for the demonstration. The names Scholaryx and ArkadianHaus belong to the makers of the software.',
      'ซอฟต์แวร์ Scholaryx เผยแพร่ภายใต้สัญญาอนุญาต MIT มหาวิทยาลัยตัวอย่าง บุคคล และเนื้อหาในเว็บไซต์สาธิตเป็นข้อมูลสมมติและมีไว้เพื่อการสาธิตเท่านั้น ชื่อ Scholaryx และ ArkadianHaus เป็นของผู้พัฒนาซอฟต์แวร์',
    ),

    section(8),
    paragraph(
      'The demo site is provided free of charge for evaluation. It may be unavailable at times, and we may change, limit or withdraw it, or any of its features, at any time and without notice.',
      'เว็บไซต์สาธิตให้บริการโดยไม่มีค่าใช้จ่ายเพื่อการประเมินซอฟต์แวร์ ซึ่งอาจไม่พร้อมให้บริการในบางช่วงเวลา และเราอาจเปลี่ยนแปลง จำกัด หรือยุติเว็บไซต์สาธิตหรือความสามารถใดของเว็บไซต์ได้ทุกเมื่อโดยไม่ต้องแจ้งล่วงหน้า',
    ),

    section(9),
    paragraph(
      'We may block access to the demo site from any visitor or network that breaches these terms, or where this is needed to protect the demo site or other visitors.',
      'เราอาจระงับการเข้าถึงเว็บไซต์สาธิตของผู้เยี่ยมชมหรือเครือข่ายใดที่ฝ่าฝืนข้อกำหนดนี้ หรือเมื่อจำเป็นต่อการปกป้องเว็บไซต์สาธิตหรือผู้เยี่ยมชมคนอื่น',
    ),

    section(10),
    paragraph(
      'The demo site is provided "as is", without any warranty, to the extent permitted by law. We are not liable for any loss arising from its use, from its unavailability, or from the deletion of anything entered on it. Nothing in these terms limits liability that cannot be limited under Thai law.',
      'เว็บไซต์สาธิตให้บริการตามสภาพที่เป็นอยู่ โดยไม่มีการรับประกันใดๆ เท่าที่กฎหมายอนุญาต เราไม่รับผิดต่อความเสียหายใดที่เกิดจากการใช้เว็บไซต์สาธิต การที่เว็บไซต์ไม่พร้อมให้บริการ หรือการลบสิ่งที่กรอกไว้ ทั้งนี้ ข้อกำหนดนี้ไม่จำกัดความรับผิดที่ไม่อาจจำกัดได้ตามกฎหมายไทย',
    ),

    section(11),
    paragraph(
      'How personal data is handled on the demo site is described in its Privacy Notice, and the cookies that it uses are described in its Cookie Notice. Both are linked from the sign-in page and the site map.',
      'วิธีการดูแลข้อมูลส่วนบุคคลบนเว็บไซต์สาธิตอธิบายไว้ในประกาศความเป็นส่วนตัว และคุกกี้ที่ใช้อธิบายไว้ในประกาศเกี่ยวกับคุกกี้ ซึ่งทั้งสองฉบับมีลิงก์อยู่ที่หน้าเข้าสู่ระบบและแผนผังเว็บไซต์',
    ),

    section(12),
    paragraph(
      'We may update these terms. The edition and the date at the top of this page show which text applies and from when; the numbers start again when the demo data is made anew.',
      'เราอาจปรับปรุงข้อกำหนดนี้ เลขฉบับและวันที่ด้านบนของหน้านี้แสดงว่าข้อความใดใช้บังคับและตั้งแต่เมื่อใด โดยเลขฉบับจะเริ่มนับใหม่เมื่อมีการสร้างข้อมูลสาธิตชุดใหม่',
    ),

    section(13),
    paragraph(
      'These terms are governed by the laws of Thailand. Please contact us first: most issues can be settled that way. If a dispute cannot be settled, the competent Thai courts have jurisdiction.',
      'ข้อกำหนดนี้อยู่ภายใต้บังคับของกฎหมายไทย โปรดติดต่อเราก่อน เนื่องจากเรื่องส่วนใหญ่ตกลงกันได้ หากไม่สามารถระงับข้อพิพาทได้ ให้ศาลไทยที่มีเขตอำนาจเป็นผู้พิจารณา',
    ),

    section(14),
    paragraph(
      'For any question about these terms, contact the institution, organisation or person that runs this demo site, as the Privacy Notice explains.',
      'หากท่านมีคำถามเกี่ยวกับข้อกำหนดนี้ โปรดติดต่อสถาบัน องค์กร หรือบุคคลที่ดำเนินการเว็บไซต์สาธิตนี้ ตามที่อธิบายในประกาศความเป็นส่วนตัว',
    ),
  ],
};

const REAL = {
  title: {
    en: 'Terms of Use',
    th: 'ข้อกำหนดและเงื่อนไขการใช้งาน',
  },
  blocks: [
    section(1),
    paragraph(
      'These Terms of Use govern the use of the University\'s Scholaryx system, which includes this website, the services available after signing in and the related mobile application (the "system"). "The University", "we" and "us" mean the institution that operates the system. By using the system you agree to these terms, together with the University\'s regulations, rules and announcements that apply to you. Where these terms and a regulation of the University differ, the regulation prevails.',
      'ข้อกำหนดและเงื่อนไขการใช้งานฉบับนี้ใช้กับการใช้ระบบ Scholaryx ของมหาวิทยาลัย ซึ่งประกอบด้วยเว็บไซต์นี้ บริการที่ใช้ได้หลังเข้าสู่ระบบ และแอปพลิเคชันบนอุปกรณ์เคลื่อนที่ที่เกี่ยวข้อง ("ระบบ") "มหาวิทยาลัย" หรือ "เรา" หมายถึงสถาบันที่ดำเนินการระบบนี้ การใช้ระบบถือว่าท่านยอมรับข้อกำหนดนี้ ควบคู่กับข้อบังคับ ระเบียบ และประกาศของมหาวิทยาลัยที่ใช้กับท่าน ในกรณีที่ข้อกำหนดนี้แตกต่างจากข้อบังคับหรือระเบียบของมหาวิทยาลัย ให้ใช้ข้อบังคับหรือระเบียบนั้น',
    ),

    section(2),
    paragraph(
      'The University gives accounts to its students, teachers and staff, and to other persons whom it approves. Where the University offers online admission, applicants may create an applicant account for that purpose. You must give accurate information and keep it up to date. An account is personal and may be used only by the person to whom it was given.',
      'มหาวิทยาลัยออกบัญชีผู้ใช้ให้แก่นักศึกษา อาจารย์ บุคลากร และบุคคลอื่นที่มหาวิทยาลัยอนุญาต ในกรณีที่มหาวิทยาลัยเปิดรับสมัครเข้าศึกษาออนไลน์ ผู้สมัครอาจสร้างบัญชีผู้สมัครเพื่อการนั้นได้ ท่านต้องให้ข้อมูลที่ถูกต้องและปรับปรุงให้เป็นปัจจุบัน บัญชีผู้ใช้เป็นของเฉพาะตัวและใช้ได้เฉพาะบุคคลที่ได้รับบัญชีนั้นเท่านั้น',
    ),

    section(3),
    list(
      [
        'Keep your password secret and do not share your account with anyone.',
        'Set up two-step sign-in when the system asks you to.',
        'Remove a passkey, and turn off notifications, on a device that you lose or give away. You can do both on your account page.',
        'Keep private links, such as your calendar link, to yourself: anyone who has the link can read what it holds. Stop a link that others have seen.',
        'Get the mobile application only from the University or from a place that it names, and keep it up to date.',
        'Sign out when you have finished, especially on a shared device.',
        'Tell the University at once if you think that someone else has used your account.',
        'You are responsible for what is done with your account, unless you have reported that it was misused.',
      ],
      [
        'เก็บรักษารหัสผ่านเป็นความลับ และไม่ให้ผู้อื่นใช้บัญชีของท่าน',
        'ตั้งค่าการเข้าสู่ระบบสองขั้นตอนเมื่อระบบแจ้งให้ตั้งค่า',
        'ลบพาสคีย์และปิดการแจ้งเตือนของอุปกรณ์ที่ท่านทำหายหรือให้ผู้อื่นไปแล้ว ทำได้ทั้งสองอย่างที่หน้าบัญชีของท่าน',
        'เก็บลิงก์ส่วนตัว เช่น ลิงก์ปฏิทิน ไว้กับตนเอง เนื่องจากผู้ที่มีลิงก์อ่านรายการในลิงก์ได้ และหยุดลิงก์ที่มีผู้อื่นเห็นแล้ว',
        'รับแอปพลิเคชันจากมหาวิทยาลัยหรือแหล่งที่มหาวิทยาลัยระบุเท่านั้น และอัปเดตให้เป็นรุ่นล่าสุด',
        'ออกจากระบบเมื่อใช้งานเสร็จ โดยเฉพาะบนอุปกรณ์ที่ใช้ร่วมกับผู้อื่น',
        'แจ้งมหาวิทยาลัยทันทีหากท่านเห็นว่ามีผู้อื่นใช้บัญชีของท่าน',
        'ท่านเป็นผู้รับผิดชอบต่อการกระทำที่เกิดขึ้นผ่านบัญชีของท่าน เว้นแต่ท่านได้แจ้งแล้วว่าบัญชีถูกใช้โดยมิชอบ',
      ],
    ),

    section(4),
    paragraph(
      'When you use the system, you must not:',
      'ในการใช้ระบบ ท่านต้องไม่',
    ),
    list(
      [
        'use the system for any unlawful purpose, or in breach of the Computer-Related Crime Act B.E. 2550 (2007) and its amendments;',
        'gain or try to gain access to data, accounts or parts of the system that you are not authorised to use;',
        'submit false information or forged documents, or pretend to be another person;',
        'upload malicious software, or content that is unlawful, defamatory or obscene, or that infringes the rights of others;',
        'disrupt or overload the system, or try to get around its security measures;',
        'collect data from the system by automated means without the University\'s permission;',
        'use the personal data of others that you see in the system for anything other than your studies or duties.',
      ],
      [
        'ใช้ระบบเพื่อวัตถุประสงค์ที่ผิดกฎหมาย หรือฝ่าฝืนพระราชบัญญัติว่าด้วยการกระทำความผิดเกี่ยวกับคอมพิวเตอร์ พ.ศ. 2550 และที่แก้ไขเพิ่มเติม',
        'เข้าถึงหรือพยายามเข้าถึงข้อมูล บัญชี หรือส่วนของระบบที่ท่านไม่ได้รับอนุญาต',
        'ให้ข้อมูลเท็จหรือยื่นเอกสารปลอม หรือแอบอ้างเป็นบุคคลอื่น',
        'อัปโหลดโปรแกรมไม่พึงประสงค์ หรือเนื้อหาที่ผิดกฎหมาย หมิ่นประมาท ลามกอนาจาร หรือละเมิดสิทธิของผู้อื่น',
        'รบกวนหรือทำให้ระบบทำงานเกินกำลัง หรือพยายามหลบเลี่ยงมาตรการความปลอดภัยของระบบ',
        'เก็บข้อมูลจากระบบด้วยวิธีอัตโนมัติโดยไม่ได้รับอนุญาตจากมหาวิทยาลัย',
        'ใช้ข้อมูลส่วนบุคคลของผู้อื่นที่ท่านเห็นในระบบเพื่อการอื่นนอกจากการศึกษาหรือการปฏิบัติหน้าที่ของท่าน',
      ],
    ),

    section(5),
    paragraph(
      'You are responsible for the content and accuracy of the information, documents and files that you submit. You keep the rights that you have in them, and you allow the University to store, process and use them as needed to provide the service and to carry out its duties. A request submitted through the system has the same effect as a request on paper under the University\'s rules, unless a rule requires another form.',
      'ท่านเป็นผู้รับผิดชอบต่อเนื้อหาและความถูกต้องของข้อมูล เอกสาร และไฟล์ที่ท่านส่ง ท่านยังคงมีสิทธิที่ท่านมีอยู่ในสิ่งเหล่านั้น และอนุญาตให้มหาวิทยาลัยจัดเก็บ ประมวลผล และใช้ได้เท่าที่จำเป็นต่อการให้บริการและการปฏิบัติหน้าที่ของมหาวิทยาลัย คำร้องที่ยื่นผ่านระบบมีผลเช่นเดียวกับคำร้องที่เป็นกระดาษตามระเบียบของมหาวิทยาลัย เว้นแต่ระเบียบกำหนดให้ใช้รูปแบบอื่น',
    ),

    section(6),
    paragraph(
      'Documents, approvals and signatures made through the system are electronic transactions under the Electronic Transactions Act B.E. 2544 (2001) and its amendments. Documents issued by the system may carry a verification code, which anyone who holds the document can check on the verification page.',
      'เอกสาร การอนุมัติ และลายมือชื่อที่ทำผ่านระบบเป็นธุรกรรมทางอิเล็กทรอนิกส์ตามพระราชบัญญัติว่าด้วยธุรกรรมทางอิเล็กทรอนิกส์ พ.ศ. 2544 และที่แก้ไขเพิ่มเติม เอกสารที่ออกโดยระบบอาจมีรหัสตรวจสอบ ซึ่งผู้ถือเอกสารตรวจสอบได้ที่หน้าตรวจสอบเอกสาร',
    ),

    section(7),
    paragraph(
      'Content published by the University in the system belongs to the University or to those who license it to the University. Teaching materials may be used only for your studies, unless their authors allow more. The Scholaryx software is licensed under the MIT License; that licence gives no rights over the University\'s content or data.',
      'เนื้อหาที่มหาวิทยาลัยเผยแพร่ในระบบเป็นของมหาวิทยาลัยหรือผู้ที่อนุญาตให้มหาวิทยาลัยใช้ สื่อการสอนใช้ได้เพื่อการศึกษาของท่านเท่านั้น เว้นแต่ผู้สร้างสรรค์อนุญาตมากกว่านั้น ซอฟต์แวร์ Scholaryx เผยแพร่ภายใต้สัญญาอนุญาต MIT ซึ่งไม่ได้ให้สิทธิใดในเนื้อหาหรือข้อมูลของมหาวิทยาลัย',
    ),

    section(8),
    paragraph(
      'The University aims to keep the system available but does not guarantee uninterrupted access. It may suspend parts of the system for maintenance, for security or for reasons beyond its control, and it may change, add or withdraw features. Where possible, planned maintenance is announced in advance.',
      'มหาวิทยาลัยมุ่งให้ระบบพร้อมใช้งาน แต่ไม่รับประกันว่าจะใช้งานได้โดยไม่หยุดชะงัก มหาวิทยาลัยอาจระงับบางส่วนของระบบเพื่อการบำรุงรักษา เพื่อความปลอดภัย หรือด้วยเหตุที่อยู่นอกเหนือการควบคุม และอาจเปลี่ยนแปลง เพิ่ม หรือยกเลิกความสามารถของระบบได้ ในกรณีที่ทำได้ มหาวิทยาลัยจะแจ้งการบำรุงรักษาตามแผนล่วงหน้า',
    ),

    section(9),
    paragraph(
      'The University may suspend or close an account, or limit access, if these terms or the University\'s regulations are breached, where this is needed to protect the system or other users, or when your status at the University ends. Disciplinary measures under the University\'s regulations may also apply.',
      'มหาวิทยาลัยอาจระงับหรือปิดบัญชี หรือจำกัดการเข้าถึง หากมีการฝ่าฝืนข้อกำหนดนี้หรือระเบียบของมหาวิทยาลัย เมื่อจำเป็นต่อการปกป้องระบบหรือผู้ใช้อื่น หรือเมื่อสถานภาพของท่านกับมหาวิทยาลัยสิ้นสุดลง ทั้งนี้ อาจมีการดำเนินการทางวินัยตามระเบียบของมหาวิทยาลัยด้วย',
    ),

    section(10),
    paragraph(
      'The system is provided to support the University\'s services. To the extent permitted by law, the University is not liable for loss arising from interruptions of the system, from a failure to keep an account secure, or from use of the system contrary to these terms. Nothing in these terms limits liability that cannot be limited under Thai law.',
      'ระบบจัดให้มีขึ้นเพื่อสนับสนุนการให้บริการของมหาวิทยาลัย เท่าที่กฎหมายอนุญาต มหาวิทยาลัยไม่รับผิดต่อความเสียหายที่เกิดจากการหยุดชะงักของระบบ การไม่รักษาความปลอดภัยของบัญชี หรือการใช้ระบบโดยขัดต่อข้อกำหนดนี้ ทั้งนี้ ข้อกำหนดนี้ไม่จำกัดความรับผิดที่ไม่อาจจำกัดได้ตามกฎหมายไทย',
    ),

    section(11),
    paragraph(
      'The University handles personal data in the system as described in its Privacy Notice, and the cookies that the system uses are described in its Cookie Notice. Both are linked from the sign-in page and the site map.',
      'มหาวิทยาลัยดูแลข้อมูลส่วนบุคคลในระบบตามที่อธิบายไว้ในประกาศความเป็นส่วนตัว และคุกกี้ที่ระบบใช้อธิบายไว้ในประกาศเกี่ยวกับคุกกี้ ซึ่งทั้งสองฉบับมีลิงก์อยู่ที่หน้าเข้าสู่ระบบและแผนผังเว็บไซต์',
    ),

    section(12),
    paragraph(
      'The University may update these terms. Each published edition has its own number and publication date, shown at the top of this page, and applies from that date. Continuing to use the system after that date means that you accept the new edition. Earlier editions are kept and are available on request.',
      'มหาวิทยาลัยอาจปรับปรุงข้อกำหนดนี้ ข้อกำหนดแต่ละฉบับที่เผยแพร่มีเลขฉบับและวันที่เผยแพร่ของตนเอง แสดงไว้ที่ด้านบนของหน้านี้ และมีผลตั้งแต่วันที่เผยแพร่ การใช้ระบบต่อไปหลังวันดังกล่าวถือว่าท่านยอมรับข้อกำหนดฉบับใหม่ ข้อกำหนดฉบับก่อนหน้ายังคงเก็บไว้และขอดูได้',
    ),

    section(13),
    paragraph(
      'These terms are governed by the laws of Thailand. A dispute should first be raised through the University\'s own procedures. If it cannot be settled in that way, the competent Thai courts have jurisdiction.',
      'ข้อกำหนดนี้อยู่ภายใต้บังคับของกฎหมายไทย ข้อพิพาทควรยกขึ้นผ่านกระบวนการของมหาวิทยาลัยก่อน หากไม่สามารถระงับได้ด้วยวิธีดังกล่าว ให้ศาลไทยที่มีเขตอำนาจเป็นผู้พิจารณา',
    ),

    section(14),
    paragraph(
      'For any question about these terms, contact the University through the channels published on its website. Signed-in users can also contact the office responsible for the service concerned through the system.',
      'หากท่านมีคำถามเกี่ยวกับข้อกำหนดนี้ โปรดติดต่อมหาวิทยาลัยตามช่องทางที่ประกาศไว้บนเว็บไซต์ของมหาวิทยาลัย ผู้ใช้ที่เข้าสู่ระบบติดต่อหน่วยงานที่รับผิดชอบบริการนั้นผ่านระบบได้เช่นกัน',
    ),
  ],
};

const termsOfUse = (mode) => (mode === 'demo' ? DEMO : REAL);

module.exports = { termsOfUse, SECTIONS };
