// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { paragraph, list, sections, numbered } = require('./blocks');

const SECTIONS = numbered([
  ['Who we are', 'เราคือใคร'],
  ['Personal data we collect', 'ข้อมูลส่วนบุคคลที่เราเก็บรวบรวม'],
  ['Where the data comes from', 'แหล่งที่มาของข้อมูล'],
  ['How we use personal data and our legal bases', 'วัตถุประสงค์และฐานทางกฎหมายในการใช้ข้อมูลส่วนบุคคล'],
  ['Cookies and similar technologies', 'คุกกี้และเทคโนโลยีที่คล้ายกัน'],
  ['E-mail', 'อีเมล'],
  ['Who we share personal data with', 'การเปิดเผยข้อมูลส่วนบุคคล'],
  ['Transfers outside Thailand', 'การส่งข้อมูลไปต่างประเทศ'],
  ['How long we keep personal data', 'ระยะเวลาการเก็บรักษาข้อมูล'],
  ['Your rights and complaints', 'สิทธิของท่านและการร้องเรียน'],
  ['Security', 'การรักษาความมั่นคงปลอดภัย'],
  ['Children', 'ผู้เยาว์'],
  ['Changes to this notice', 'การเปลี่ยนแปลงประกาศนี้'],
  ['Contact us', 'ช่องทางติดต่อ'],
]);

const section = sections(SECTIONS);

const DEMO = {
  title: {
    en: 'Privacy Notice — Scholaryx demonstration site',
    th: 'ประกาศความเป็นส่วนตัว — เว็บไซต์สาธิต Scholaryx',
  },
  blocks: [
    section(1),
    paragraph(
      'This Privacy Notice explains how personal data is handled on this demonstration site of the Scholaryx software (the "demo site"). The demo site is run by the institution, organisation or person that installed it ("we", "us", "our"). We are the data controller for the demo site under Thailand\'s Personal Data Protection Act B.E. 2562 (2019) (the "PDPA"). The makers of the Scholaryx software do not run this site and receive no data from it, unless they are named here as the ones who run it.',
      'ประกาศความเป็นส่วนตัวฉบับนี้อธิบายวิธีที่เราดูแลข้อมูลส่วนบุคคลบนเว็บไซต์สาธิตของซอฟต์แวร์ Scholaryx แห่งนี้ ("เว็บไซต์สาธิต") เว็บไซต์สาธิตดำเนินการโดยสถาบัน องค์กร หรือบุคคลที่ติดตั้งเว็บไซต์นี้ ("เรา") เราเป็นผู้ควบคุมข้อมูลส่วนบุคคลของเว็บไซต์สาธิตตามพระราชบัญญัติคุ้มครองข้อมูลส่วนบุคคล พ.ศ. 2562 ("กฎหมายคุ้มครองข้อมูลส่วนบุคคล") ผู้พัฒนาซอฟต์แวร์ Scholaryx ไม่ได้ดำเนินการเว็บไซต์นี้และไม่ได้รับข้อมูลจากเว็บไซต์นี้ เว้นแต่มีการระบุไว้ที่นี่ว่าเป็นผู้ดำเนินการ',
    ),
    paragraph(
      'The demo site shows how the Scholaryx software works, using a fictional sample university. All students, staff, teachers, courses, grades and records shown on it are made up. Visitors sign in with shared demonstration accounts. The text, names, e-mail addresses, phone numbers and links that you type, and the files that you upload, are replaced with sample content before anything is saved, so other visitors do not see them. The choices, dates and short numbers that you enter are saved as they are, and other visitors who use the same accounts can see them, as well as the fact that something was sent. Every night at 03:00 Bangkok time (UTC+7) the demo site automatically deletes everything that visitors have entered and returns to its starting copy. Some demo sites also do so each time the service starts.',
      'เว็บไซต์สาธิตมีไว้แสดงการทำงานของซอฟต์แวร์ Scholaryx โดยใช้มหาวิทยาลัยตัวอย่างที่สมมติขึ้น นักศึกษา บุคลากร อาจารย์ รายวิชา ผลการเรียน และระเบียนทั้งหมดที่ปรากฏในเว็บไซต์เป็นข้อมูลสมมติ ผู้เยี่ยมชมเข้าสู่ระบบด้วยบัญชีสาธิตที่ใช้ร่วมกัน ข้อความ ชื่อ อีเมล หมายเลขโทรศัพท์ และลิงก์ที่ท่านพิมพ์ รวมถึงไฟล์ที่ท่านอัปโหลด จะถูกแทนด้วยเนื้อหาตัวอย่างก่อนบันทึก ผู้เยี่ยมชมคนอื่นจึงไม่เห็นสิ่งเหล่านั้น ส่วนตัวเลือก วันที่ และตัวเลขสั้นๆ ที่ท่านกรอกจะถูกบันทึกตามจริง ผู้เยี่ยมชมคนอื่นที่ใช้บัญชีเดียวกันอาจเห็นได้ รวมถึงเห็นว่ามีการส่งรายการ ทุกคืนเวลา 03:00 น. ตามเวลาประเทศไทย (UTC+7) เว็บไซต์สาธิตจะลบทุกสิ่งที่ผู้เยี่ยมชมกรอกไว้โดยอัตโนมัติและกลับสู่ข้อมูลตั้งต้น เว็บไซต์สาธิตบางแห่งลบข้อมูลทุกครั้งที่บริการเริ่มทำงานใหม่ด้วย',
    ),
    paragraph(
      'Please do not enter real personal data on the demo site, whether about yourself or about anyone else. Use made-up names, e-mail addresses, phone numbers and text, and do not upload real documents or photos. In particular, do not enter sensitive data such as health, disability, religion or blood group.',
      'โปรดอย่ากรอกข้อมูลส่วนบุคคลจริงของท่านหรือของบุคคลอื่นลงในเว็บไซต์สาธิต ให้ใช้ชื่อ อีเมล หมายเลขโทรศัพท์ และข้อความที่สมมติขึ้น และอย่าอัปโหลดเอกสารหรือรูปภาพจริง โดยเฉพาะอย่างยิ่ง โปรดอย่ากรอกข้อมูลอ่อนไหว เช่น ข้อมูลสุขภาพ ความพิการ ศาสนา หรือหมู่โลหิต',
    ),
    paragraph(
      'This notice covers the demo site only. An institution that installs Scholaryx for its own use is the data controller for its own installation and is responsible for its own privacy notice.',
      'ประกาศนี้ใช้กับเว็บไซต์สาธิตเท่านั้น สถาบันที่ติดตั้ง Scholaryx เพื่อใช้งานเองเป็นผู้ควบคุมข้อมูลส่วนบุคคลของระบบของตน และรับผิดชอบประกาศความเป็นส่วนตัวของตนเอง',
    ),

    section(2),
    paragraph(
      'We collect only the data that the demo site needs in order to work and to stay secure. Depending on how you use it, this may include:',
      'เราเก็บรวบรวมเฉพาะข้อมูลที่จำเป็นต่อการทำงานและความปลอดภัยของเว็บไซต์สาธิต ขึ้นอยู่กับวิธีที่ท่านใช้งาน ข้อมูลดังกล่าวอาจรวมถึง',
    ),
    list(
      [
        'Messages sent from the public Contact us, Questions and answers, and Feedback pages: the name, e-mail address, phone number, subject, category and message text that you type. Contact us asks for a name, e-mail address, subject and message; Questions and answers asks for a first name, last name, e-mail address, phone number and category; Feedback can be sent without a name or e-mail address. The server receives what you type and saves sample content in its place; only the category is saved as you chose it.',
        'What you enter or upload while signed in with a demonstration account, for example requests, coursework, files (up to 2 MB each on the demo site), consent choices and privacy requests. The server receives and checks it, then saves sample content in place of the text and files, and saves only the choices, dates and short numbers as you entered them.',
        'Sign-in and session data: which demonstration account is signed in and when, and a short label of your browser and operating system (for example "Chrome · Windows") taken from your browser\'s user agent.',
        'Network data: your IP address, which the server uses to limit repeated requests and sign-in attempts. For messages sent from the public pages, the IP address itself is not stored; only a keyed hash (HMAC) of it is kept, which is enough to recognise a flood of messages from one address. For sign-in protection, the server remembers the addresses from which each account last signed in with a typed password (IPv6 addresses shortened to their /64 network), up to 10 per account. On the demo site, IP addresses are not written to the sign-in history or to the activity log.',
        'Passkeys: with a student account you can try signing in with a fingerprint, your face or the screen lock of your device. Your fingerprint and face never leave your device. The server receives only a public key, its reference number and type, and when it was made and last used. The passkey on your own device stays there until you remove it, although it stops working when the demo site deletes its copy.',
        'Class check-in: if you use the QR-code check-in, a random identifier is kept in a cookie on your device, and a hash of it is stored with the check-in so that one device cannot check in several people.',
        'Cookies, as described in section 5, and e-mails that you send to us, as described in section 6.',
      ],
      [
        'ข้อความที่ส่งจากหน้าสาธารณะ "ติดต่อเรา" "ถาม-ตอบ" และ "ข้อเสนอแนะ" ได้แก่ ชื่อ อีเมล หมายเลขโทรศัพท์ หัวเรื่อง หมวดหมู่ และข้อความที่ท่านพิมพ์ หน้าติดต่อเราขอชื่อ อีเมล หัวเรื่อง และข้อความ หน้าถาม-ตอบขอชื่อ นามสกุล อีเมล หมายเลขโทรศัพท์ และหมวดหมู่ ส่วนหน้าข้อเสนอแนะส่งได้โดยไม่ต้องระบุชื่อหรืออีเมล เซิร์ฟเวอร์ได้รับสิ่งที่ท่านพิมพ์แล้วบันทึกเนื้อหาตัวอย่างแทน มีเพียงหมวดหมู่ที่บันทึกตามที่ท่านเลือก',
        'ข้อมูลที่ท่านกรอกหรืออัปโหลดขณะเข้าสู่ระบบด้วยบัญชีสาธิต เช่น คำร้อง งานในรายวิชา ไฟล์ (ไม่เกินไฟล์ละ 2 MB บนเว็บไซต์สาธิต) การให้หรือถอนความยินยอม และคำขอเกี่ยวกับข้อมูลส่วนบุคคล เซิร์ฟเวอร์ได้รับและตรวจข้อมูลนั้น แล้วบันทึกเนื้อหาตัวอย่างแทนข้อความและไฟล์ โดยบันทึกตามจริงเฉพาะตัวเลือก วันที่ และตัวเลขสั้นๆ',
        'ข้อมูลการเข้าสู่ระบบและเซสชัน ได้แก่ บัญชีสาธิตที่เข้าสู่ระบบและเวลาที่เข้าสู่ระบบ และป้ายชื่อสั้นๆ ของเบราว์เซอร์และระบบปฏิบัติการ (เช่น "Chrome · Windows") ซึ่งได้จาก user agent ของเบราว์เซอร์',
        'ข้อมูลเครือข่าย ได้แก่ หมายเลข IP ของท่าน ซึ่งเซิร์ฟเวอร์ใช้จำกัดการส่งคำขอและการพยายามเข้าสู่ระบบซ้ำๆ สำหรับข้อความที่ส่งจากหน้าสาธารณะ เราไม่เก็บหมายเลข IP โดยตรง แต่เก็บเพียงค่าแฮชแบบมีกุญแจ (HMAC) ซึ่งเพียงพอต่อการสังเกตการส่งข้อความจำนวนมากจากที่อยู่เดียวกัน สำหรับการป้องกันการเข้าสู่ระบบ เซิร์ฟเวอร์จะจำที่อยู่ล่าสุดที่แต่ละบัญชีใช้เข้าสู่ระบบด้วยการพิมพ์รหัสผ่าน (ที่อยู่ IPv6 ย่อเหลือเครือข่าย /64) ไม่เกิน 10 ที่อยู่ต่อบัญชี บนเว็บไซต์สาธิต เราไม่บันทึกหมายเลข IP ลงในประวัติการเข้าสู่ระบบหรือบันทึกการใช้งานระบบ',
        'พาสคีย์ (passkey) บัญชีนักศึกษาตัวอย่างให้ท่านทดลองเข้าสู่ระบบด้วยลายนิ้วมือ ใบหน้า หรือการล็อกหน้าจอของอุปกรณ์ ลายนิ้วมือและใบหน้าของท่านไม่ออกจากอุปกรณ์ เซิร์ฟเวอร์ได้รับเพียงกุญแจสาธารณะ เลขอ้างอิงและชนิดของกุญแจ และเวลาที่สร้างและใช้ครั้งล่าสุด พาสคีย์บนอุปกรณ์ของท่านจะยังอยู่จนกว่าท่านจะลบออก แม้จะใช้ไม่ได้แล้วเมื่อเว็บไซต์สาธิตลบส่วนของตน',
        'การเช็กชื่อเข้าเรียน หากท่านใช้การเช็กชื่อด้วย QR code ระบบจะเก็บรหัสสุ่มไว้ในคุกกี้บนอุปกรณ์ของท่าน และเก็บค่าแฮชของรหัสนั้นไว้กับการเช็กชื่อ เพื่อไม่ให้อุปกรณ์เครื่องเดียวเช็กชื่อแทนหลายคน',
        'คุกกี้ตามที่อธิบายในข้อ 5 และอีเมลที่ท่านส่งถึงเราตามที่อธิบายในข้อ 6',
      ],
    ),
    paragraph(
      'We do not use advertising or analytics trackers, and we do not build profiles of visitors.',
      'เราไม่ใช้เครื่องมือติดตามเพื่อการโฆษณาหรือการวิเคราะห์สถิติ และไม่สร้างโปรไฟล์ของผู้เยี่ยมชม',
    ),

    section(3),
    paragraph(
      'We collect personal data directly from you when you use the demo site or write to us, and automatically from your browser and device when they connect to the demo site (for example your IP address and the type of your browser). The sample people, records and documents that come with the demo site are fictional and do not come from any real person.',
      'เราเก็บรวบรวมข้อมูลส่วนบุคคลจากท่านโดยตรงเมื่อท่านใช้เว็บไซต์สาธิตหรือติดต่อเรา และเก็บโดยอัตโนมัติจากเบราว์เซอร์และอุปกรณ์ของท่านเมื่อเชื่อมต่อกับเว็บไซต์สาธิต (เช่น หมายเลข IP และประเภทเบราว์เซอร์) บุคคล ระเบียน และเอกสารตัวอย่างที่มากับเว็บไซต์สาธิตเป็นข้อมูลสมมติ และไม่ได้มาจากบุคคลจริง',
    ),

    section(4),
    paragraph(
      'We use personal data only for the following purposes, on the following legal bases under the PDPA:',
      'เราใช้ข้อมูลส่วนบุคคลเฉพาะเพื่อวัตถุประสงค์ต่อไปนี้ โดยอาศัยฐานทางกฎหมายตามกฎหมายคุ้มครองข้อมูลส่วนบุคคล ดังนี้',
    ),
    list(
      [
        'To run the demo site and let you try its features, including signing you in and keeping you signed in: our legitimate interest in showing how Scholaryx works.',
        'To keep the demo site secure and available, for example by limiting repeated requests and sign-in attempts and by detecting abuse: our legitimate interest in protecting the site and its visitors.',
        'To read and answer e-mails that you send to us: steps taken at your request, and our legitimate interest in replying to enquiries about Scholaryx.',
        'To comply with Thai law where it applies to us: legal obligation.',
      ],
      [
        'เพื่อให้บริการเว็บไซต์สาธิตและให้ท่านทดลองใช้ความสามารถต่างๆ รวมถึงการเข้าสู่ระบบและการคงสถานะการเข้าสู่ระบบ โดยอาศัยฐานประโยชน์โดยชอบด้วยกฎหมายของเราในการแสดงการทำงานของ Scholaryx',
        'เพื่อรักษาความปลอดภัยและความพร้อมใช้งานของเว็บไซต์สาธิต เช่น การจำกัดการส่งคำขอและการพยายามเข้าสู่ระบบซ้ำๆ และการตรวจจับการใช้งานในทางที่ผิด โดยอาศัยฐานประโยชน์โดยชอบด้วยกฎหมายของเราในการปกป้องเว็บไซต์และผู้เยี่ยมชม',
        'เพื่ออ่านและตอบอีเมลที่ท่านส่งถึงเรา โดยอาศัยฐานการดำเนินการตามคำขอของท่าน และฐานประโยชน์โดยชอบด้วยกฎหมายของเราในการตอบคำถามเกี่ยวกับ Scholaryx',
        'เพื่อปฏิบัติตามกฎหมายไทยในส่วนที่ใช้บังคับกับเรา โดยอาศัยฐานการปฏิบัติตามกฎหมาย',
      ],
    ),
    paragraph(
      'The consent choices shown inside the demo site are part of the demonstration only; we do not rely on them as consent. We do not sell personal data, and we do not use it for marketing or to make automated decisions about you.',
      'ตัวเลือกการให้ความยินยอมที่แสดงในเว็บไซต์สาธิตเป็นเพียงส่วนหนึ่งของการสาธิต เราไม่ได้ใช้ตัวเลือกเหล่านั้นเป็นฐานความยินยอม เราไม่ขายข้อมูลส่วนบุคคล และไม่ใช้ข้อมูลส่วนบุคคลเพื่อการตลาดหรือเพื่อการตัดสินใจโดยอัตโนมัติเกี่ยวกับท่าน',
    ),
    paragraph(
      'We do not intend to collect sensitive personal data. The sample student records include fields such as religion, blood group and disability to show how the software protects such data; the values in them are fictional. If real sensitive data is entered despite our request, we will delete it as soon as we become aware of it, and in any case it is deleted at the next nightly reset.',
      'เราไม่มีความประสงค์จะเก็บรวบรวมข้อมูลส่วนบุคคลที่มีความอ่อนไหว ระเบียนนักศึกษาตัวอย่างมีช่องข้อมูล เช่น ศาสนา หมู่โลหิต และความพิการ เพื่อแสดงวิธีที่ซอฟต์แวร์คุ้มครองข้อมูลประเภทนี้ ค่าในช่องเหล่านั้นเป็นข้อมูลสมมติ หากมีการกรอกข้อมูลอ่อนไหวจริงแม้เราจะขอไว้แล้ว เราจะลบข้อมูลนั้นทันทีที่ทราบ และไม่ว่ากรณีใดข้อมูลนั้นจะถูกลบในการล้างข้อมูลประจำคืนครั้งถัดไป',
    ),

    section(5),
    paragraph(
      'The demo site uses only the cookies it needs in order to work. It does not use advertising or analytics cookies and does not use your browser\'s local storage. In session storage it keeps only the reference numbers of the items that you closed in the pop-up window for items to read and, in the mobile app, the menu of the last page, until you close the tab or the app, as the Cookie Notice explains. On an HTTPS connection, the names of the sign-in cookies may begin with "__Host-".',
      'เว็บไซต์สาธิตใช้เฉพาะคุกกี้ที่จำเป็นต่อการทำงาน ไม่ใช้คุกกี้เพื่อการโฆษณาหรือการวิเคราะห์สถิติ และไม่ใช้ local storage ของเบราว์เซอร์ ส่วน session storage ใช้เก็บเฉพาะเลขอ้างอิงของเรื่องที่ท่านปิดในหน้าต่างป๊อปอัปสำหรับเรื่องที่ต้องอ่าน และในแอปมือถือ ใช้เก็บเมนูของหน้าล่าสุด จนกว่าท่านจะปิดแท็บหรือปิดแอป ตามที่อธิบายในประกาศเกี่ยวกับคุกกี้ เมื่อเชื่อมต่อผ่าน HTTPS ชื่อคุกกี้สำหรับการเข้าสู่ระบบอาจขึ้นต้นด้วย "__Host-"',
    ),
    list(
      [
        'scx_demo_sid: keeps you signed in; expires after 8 hours or when you sign out. Strictly necessary.',
        'scx_demo_2fa: holds a two-step sign-in that is in progress; expires after 5 minutes. Strictly necessary.',
        'scx_demo_att: a random device identifier used only by the class check-in, so that one device cannot check in several people; kept for 180 days. Necessary for that feature.',
        'scx_lang: remembers the language you chose; set only when you choose a language, and kept for 1 year. It holds only a language code. Functional.',
      ],
      [
        'scx_demo_sid ใช้คงสถานะการเข้าสู่ระบบ หมดอายุเมื่อครบ 8 ชั่วโมงหรือเมื่อท่านออกจากระบบ เป็นคุกกี้ที่จำเป็นอย่างยิ่ง',
        'scx_demo_2fa ใช้ระหว่างการเข้าสู่ระบบสองขั้นตอนที่ยังไม่เสร็จ หมดอายุใน 5 นาที เป็นคุกกี้ที่จำเป็นอย่างยิ่ง',
        'scx_demo_att รหัสอุปกรณ์แบบสุ่มที่ใช้เฉพาะการเช็กชื่อเข้าเรียน เพื่อไม่ให้อุปกรณ์เครื่องเดียวเช็กชื่อแทนหลายคน เก็บไว้ 180 วัน จำเป็นสำหรับความสามารถนั้น',
        'scx_lang ใช้จำภาษาที่ท่านเลือก ตั้งค่าเฉพาะเมื่อท่านเลือกภาษา และเก็บไว้ 1 ปี มีเพียงรหัสภาษา เป็นคุกกี้เพื่อการใช้งาน',
      ],
    ),
    paragraph(
      'These cookies are set by the demo site itself and are not shared with anyone else. You can delete them in your browser at any time; you may then need to sign in or choose your language again. The Cookie Notice of the demo site describes each of them in more detail.',
      'คุกกี้เหล่านี้ตั้งค่าโดยเว็บไซต์สาธิตเอง และไม่ได้เปิดเผยให้ผู้อื่น ท่านลบคุกกี้เหล่านี้ในเบราว์เซอร์ได้ทุกเมื่อ แต่อาจต้องเข้าสู่ระบบหรือเลือกภาษาใหม่ รายละเอียดของคุกกี้แต่ละรายการอยู่ในประกาศเกี่ยวกับคุกกี้ของเว็บไซต์สาธิต',
    ),

    section(6),
    paragraph(
      'The demo site sends no e-mail, except to addresses of our own domain if we have set it up that way. Features that send e-mail to other people in a real installation, such as password reset and online applications for admission, are switched off. Messages sent through the forms of the demo site are not answered.',
      'เว็บไซต์สาธิตไม่ส่งอีเมล เว้นแต่ถึงที่อยู่ในโดเมนของเราเองหากเราตั้งค่าไว้เช่นนั้น ความสามารถที่ส่งอีเมลถึงผู้อื่นในระบบจริง เช่น การตั้งรหัสผ่านใหม่และการสมัครเข้าศึกษาออนไลน์ ถูกปิดไว้ ข้อความที่ส่งผ่านแบบฟอร์มของเว็บไซต์สาธิตจะไม่ได้รับการตอบกลับ',
    ),
    paragraph(
      'If you write to us by e-mail, we receive your e-mail address, your name if you include it, and the content of your message. We use them only to reply to you and to deal with your request. We do not add you to any mailing list.',
      'หากท่านส่งอีเมลถึงเรา เราจะได้รับที่อยู่อีเมลของท่าน ชื่อของท่านหากท่านระบุไว้ และเนื้อหาข้อความ เราใช้ข้อมูลเหล่านี้เพื่อตอบกลับและดำเนินการตามคำขอของท่านเท่านั้น และจะไม่เพิ่มท่านเข้าในรายชื่อผู้รับข่าวสารใดๆ',
    ),

    section(7),
    paragraph(
      'We do not sell or rent personal data. Personal data is disclosed to others only as follows:',
      'เราไม่ขายหรือให้เช่าข้อมูลส่วนบุคคล และเปิดเผยข้อมูลส่วนบุคคลให้ผู้อื่นเฉพาะในกรณีต่อไปนี้',
    ),
    list(
      [
        'Service providers that host the demo server or carry its network traffic, such as a hosting provider and a network and security provider. Where we use them, these providers process your IP address and the content of your requests. They do so only on our behalf, to deliver and protect the site, and not for their own purposes.',
        'E-mail: e-mails that you send to us are held by the provider of our mailbox on our behalf.',
        'Authorities: where the law requires us to disclose personal data, for example under a court order, we disclose only what is required.',
      ],
      [
        'ผู้ให้บริการที่ให้บริการเครื่องแม่ข่ายของเว็บไซต์สาธิตหรือส่งผ่านข้อมูลทางเครือข่าย เช่น ผู้ให้บริการโฮสติ้ง และผู้ให้บริการเครือข่ายและความปลอดภัย ในกรณีที่เราใช้บริการดังกล่าว ผู้ให้บริการเหล่านี้ประมวลผลหมายเลข IP และเนื้อหาคำขอของท่าน โดยดำเนินการในนามของเราเท่านั้น เพื่อส่งมอบและปกป้องเว็บไซต์ และไม่นำไปใช้เพื่อวัตถุประสงค์ของตนเอง',
        'อีเมล: อีเมลที่ท่านส่งถึงเราจัดเก็บโดยผู้ให้บริการกล่องจดหมายของเราในนามของเรา',
        'หน่วยงานของรัฐ: ในกรณีที่กฎหมายกำหนดให้เราต้องเปิดเผยข้อมูลส่วนบุคคล เช่น ตามคำสั่งศาล เราจะเปิดเผยเท่าที่กฎหมายกำหนดเท่านั้น',
      ],
    ),
    paragraph(
      'Apart from these, the demo site sends no personal data to any other service: the features that would reach outside services are switched off.',
      'นอกจากกรณีข้างต้น เว็บไซต์สาธิตไม่ส่งข้อมูลส่วนบุคคลไปยังบริการอื่นใด เนื่องจากปิดความสามารถที่ต้องติดต่อบริการภายนอกไว้',
    ),

    section(8),
    paragraph(
      'The service providers described in section 7 may store or process personal data, such as your IP address and your requests, on servers located outside Thailand. Where personal data is sent or transferred to another country, we do so only as permitted by sections 28 and 29 of the PDPA: to a destination whose personal data protection standards are adequate, or with appropriate safeguards, such as the data protection terms in our agreements with those providers, or where another exception provided by the PDPA applies.',
      'ผู้ให้บริการตามข้อ 7 อาจจัดเก็บหรือประมวลผลข้อมูลส่วนบุคคล เช่น หมายเลข IP และคำขอของท่าน บนเครื่องแม่ข่ายที่ตั้งอยู่นอกประเทศไทย ในกรณีที่มีการส่งหรือโอนข้อมูลส่วนบุคคลไปยังต่างประเทศ เราจะดำเนินการเฉพาะเท่าที่มาตรา 28 และมาตรา 29 แห่งกฎหมายคุ้มครองข้อมูลส่วนบุคคลอนุญาต ได้แก่ การส่งไปยังปลายทางที่มีมาตรฐานการคุ้มครองข้อมูลส่วนบุคคลที่เพียงพอ หรือมีมาตรการคุ้มครองที่เหมาะสม เช่น ข้อกำหนดด้านการคุ้มครองข้อมูลในข้อตกลงระหว่างเรากับผู้ให้บริการเหล่านั้น หรือในกรณีที่เข้าข้อยกเว้นอื่นตามกฎหมายคุ้มครองข้อมูลส่วนบุคคล',
    ),

    section(9),
    list(
      [
        'Everything entered on the demo site, including messages from the public pages, uploaded files, requests, sign-in records, sessions, the activity log and the sign-in protection list: deleted automatically at the next nightly reset at 03:00 Bangkok time, or earlier if the demo site is reset sooner. In practice, this means at most about one day.',
        'Cookies: for the periods listed in section 5, unless you delete them earlier.',
        'E-mails that you send to us: kept for no longer than 12 months after the last message in the conversation, and then deleted, unless we need to keep them longer to establish, exercise or defend a legal claim.',
        'Requests about your personal data and our answers: kept for at least two years, as the rules under the PDPA require.',
        'Data handled by our service providers on our behalf: only for as long as they need it to deliver and protect the site, under their terms with us.',
      ],
      [
        'ทุกสิ่งที่กรอกในเว็บไซต์สาธิต รวมถึงข้อความจากหน้าสาธารณะ ไฟล์ที่อัปโหลด คำร้อง บันทึกการเข้าสู่ระบบ เซสชัน บันทึกการใช้งานระบบ และรายการป้องกันการเข้าสู่ระบบ จะถูกลบโดยอัตโนมัติในการล้างข้อมูลประจำคืนครั้งถัดไปเวลา 03:00 น. ตามเวลาประเทศไทย หรือเร็วกว่านั้นหากมีการล้างข้อมูลก่อน ในทางปฏิบัติคือไม่เกินประมาณหนึ่งวัน',
        'คุกกี้: ตามระยะเวลาที่ระบุในข้อ 5 เว้นแต่ท่านจะลบก่อน',
        'อีเมลที่ท่านส่งถึงเรา: เก็บไว้ไม่เกิน 12 เดือนนับแต่ข้อความล่าสุดในการติดต่อนั้น แล้วจึงลบ เว้นแต่จำเป็นต้องเก็บไว้นานกว่านั้นเพื่อการก่อตั้งสิทธิเรียกร้อง การใช้ หรือการยกขึ้นต่อสู้สิทธิเรียกร้องตามกฎหมาย',
        'คำขอเกี่ยวกับข้อมูลส่วนบุคคลของท่านและคำตอบของเรา: เก็บไว้ไม่น้อยกว่าสองปีตามหลักเกณฑ์ของกฎหมายคุ้มครองข้อมูลส่วนบุคคล',
        'ข้อมูลที่ผู้ให้บริการดูแลในนามของเรา: เก็บไว้เท่าที่จำเป็นต่อการส่งมอบและปกป้องเว็บไซต์ ตามข้อตกลงระหว่างเรากับผู้ให้บริการเหล่านั้น',
      ],
    ),
    paragraph(
      'Because data on the demo site is deleted every night, we usually cannot find or provide a copy of it afterwards.',
      'เนื่องจากข้อมูลบนเว็บไซต์สาธิตถูกลบทุกคืน หลังจากนั้นเราจึงมักไม่สามารถค้นหาหรือจัดทำสำเนาข้อมูลดังกล่าวได้',
    ),

    section(10),
    paragraph(
      'Under the PDPA, and subject to the conditions and exceptions that it sets, you have the right to:',
      'ภายใต้เงื่อนไขและข้อยกเว้นตามกฎหมายคุ้มครองข้อมูลส่วนบุคคล ท่านมีสิทธิดังต่อไปนี้',
    ),
    list(
      [
        'be informed of how your personal data is handled, as in this notice;',
        'request access to, and a copy of, your personal data, and ask how it was obtained;',
        'receive your personal data in a commonly used, machine-readable format, or have it sent to another controller where this is technically possible;',
        'object to the collection, use or disclosure of your personal data;',
        'request that your personal data be deleted, destroyed or made non-identifiable;',
        'request that the use of your personal data be restricted;',
        'request that inaccurate, incomplete or misleading personal data be corrected;',
        'withdraw your consent at any time where we rely on consent, without affecting what was done before the withdrawal;',
        'complain to the Personal Data Protection Committee (PDPC) of Thailand.',
      ],
      [
        'สิทธิได้รับแจ้งวิธีการดูแลข้อมูลส่วนบุคคลของท่าน ดังที่ระบุในประกาศนี้',
        'สิทธิขอเข้าถึงและขอรับสำเนาข้อมูลส่วนบุคคลของท่าน รวมถึงขอให้เปิดเผยการได้มาซึ่งข้อมูล',
        'สิทธิขอรับข้อมูลส่วนบุคคลในรูปแบบที่ใช้กันทั่วไปและอ่านได้ด้วยเครื่องมืออัตโนมัติ หรือขอให้ส่งไปยังผู้ควบคุมข้อมูลรายอื่นเมื่อทำได้ทางเทคนิค',
        'สิทธิคัดค้านการเก็บรวบรวม ใช้ หรือเปิดเผยข้อมูลส่วนบุคคลของท่าน',
        'สิทธิขอให้ลบ ทำลาย หรือทำให้ข้อมูลส่วนบุคคลเป็นข้อมูลที่ไม่สามารถระบุตัวบุคคลได้',
        'สิทธิขอให้ระงับการใช้ข้อมูลส่วนบุคคล',
        'สิทธิขอให้แก้ไขข้อมูลส่วนบุคคลที่ไม่ถูกต้อง ไม่สมบูรณ์ หรืออาจก่อให้เกิดความเข้าใจผิด',
        'สิทธิถอนความยินยอมได้ทุกเมื่อในกรณีที่เราอาศัยความยินยอม โดยไม่กระทบสิ่งที่ได้ดำเนินการไปแล้วก่อนการถอนความยินยอม',
        'สิทธิร้องเรียนต่อคณะกรรมการคุ้มครองข้อมูลส่วนบุคคล (PDPC) ของประเทศไทย',
      ],
    ),
    paragraph(
      'To exercise these rights, contact us as described in section 14. We may ask for information that helps us find the data concerned or confirm that the request comes from you. We will respond without delay and within 30 days of receiving your request; if we need more time, we will tell you why and take no more than another 30 days. If we cannot do what you ask, we will tell you why. Because visitors use shared accounts and the demo data is deleted every night, data entered on the demo site often cannot be linked to you, or will already have been deleted.',
      'ท่านใช้สิทธิเหล่านี้ได้โดยติดต่อเราตามข้อ 14 เราอาจขอข้อมูลเพิ่มเติมเพื่อค้นหาข้อมูลที่เกี่ยวข้องหรือยืนยันว่าคำขอมาจากท่าน เราจะตอบกลับโดยไม่ชักช้าและภายใน 30 วันนับแต่วันที่ได้รับคำขอ หากจำเป็นต้องใช้เวลามากกว่านั้น เราจะแจ้งเหตุผลและใช้เวลาเพิ่มอีกไม่เกิน 30 วัน และหากเราไม่สามารถดำเนินการตามคำขอได้ เราจะแจ้งเหตุผลให้ท่านทราบ เนื่องจากผู้เยี่ยมชมใช้บัญชีร่วมกันและข้อมูลสาธิตถูกลบทุกคืน ข้อมูลที่กรอกในเว็บไซต์สาธิตจึงมักไม่สามารถเชื่อมโยงกับตัวท่านได้ หรืออาจถูกลบไปแล้ว',
    ),
    paragraph(
      'The privacy page inside the demo site, where a signed-in account can read notices, give or withdraw consent and send privacy requests, is part of the demonstration. Requests sent there are not handled as real requests, can be seen by other visitors who use the same shared accounts, and are deleted at the next reset. To exercise your real rights, please contact us as described in section 14.',
      'หน้าความเป็นส่วนตัวภายในเว็บไซต์สาธิต ซึ่งบัญชีที่เข้าสู่ระบบใช้อ่านประกาศ ให้หรือถอนความยินยอม และส่งคำขอเกี่ยวกับข้อมูลส่วนบุคคลได้ เป็นส่วนหนึ่งของการสาธิต คำขอที่ส่งผ่านหน้านั้นจะไม่ได้รับการดำเนินการเป็นคำขอจริง ผู้เยี่ยมชมคนอื่นที่ใช้บัญชีเดียวกันอาจเห็นได้ และจะถูกลบในการล้างข้อมูลครั้งถัดไป หากท่านต้องการใช้สิทธิจริง โปรดติดต่อเราตามข้อ 14',
    ),
    paragraph(
      'If you believe that your personal data has been handled in breach of the PDPA, you may lodge a complaint with the Office of the Personal Data Protection Committee (PDPC). We would appreciate the chance to address your concern first, so please contact us before you do so if you can.',
      'หากท่านเห็นว่าข้อมูลส่วนบุคคลของท่านได้รับการดูแลโดยไม่เป็นไปตามกฎหมายคุ้มครองข้อมูลส่วนบุคคล ท่านมีสิทธิร้องเรียนต่อสำนักงานคณะกรรมการคุ้มครองข้อมูลส่วนบุคคล (PDPC) ได้ เราขอโอกาสแก้ไขข้อกังวลของท่านก่อน จึงขอให้ติดต่อเราก่อนหากทำได้',
    ),

    section(11),
    paragraph(
      'We use technical and organisational measures appropriate to the risk to protect personal data against loss, misuse and unauthorised access, change or disclosure. They include:',
      'เราใช้มาตรการเชิงเทคนิคและเชิงบริหารจัดการที่เหมาะสมกับความเสี่ยง เพื่อปกป้องข้อมูลส่วนบุคคลจากการสูญหาย การใช้ในทางที่ผิด และการเข้าถึง เปลี่ยนแปลง หรือเปิดเผยโดยไม่ได้รับอนุญาต ได้แก่',
    ),
    list(
      [
        'encrypted connections (HTTPS) between your browser and the demo site;',
        'passwords stored only as salted hashes (scrypt), never in readable form;',
        'encryption (AES-256-GCM) of protected data, such as privacy requests and protected fields of student records;',
        'two-step sign-in required for staff, teacher and administrator accounts (on the demo site, the shared accounts use a demonstration button instead of a personal authenticator);',
        'limits on repeated requests and sign-in attempts, and temporary locks on accounts that are under attack;',
        'security headers, including a Content Security Policy, that restrict what the pages may load;',
        'the features that would reach outside services switched off;',
        'sample content saved in place of the text and files that visitors send;',
        'the nightly deletion of everything that visitors enter.',
      ],
      [
        'การเชื่อมต่อที่เข้ารหัส (HTTPS) ระหว่างเบราว์เซอร์ของท่านกับเว็บไซต์สาธิต',
        'การเก็บรหัสผ่านเฉพาะในรูปค่าแฮชแบบใส่ salt (scrypt) ไม่เก็บในรูปที่อ่านได้',
        'การเข้ารหัส (AES-256-GCM) ข้อมูลที่ต้องคุ้มครอง เช่น คำขอเกี่ยวกับข้อมูลส่วนบุคคล และช่องข้อมูลที่ต้องคุ้มครองในระเบียนนักศึกษา',
        'การบังคับเข้าสู่ระบบสองขั้นตอนสำหรับบัญชีบุคลากร อาจารย์ และผู้ดูแลระบบ (บนเว็บไซต์สาธิต บัญชีที่ใช้ร่วมกันใช้ปุ่มสาธิตแทนแอปยืนยันตัวตนส่วนบุคคล)',
        'การจำกัดการส่งคำขอและการพยายามเข้าสู่ระบบซ้ำๆ และการล็อกบัญชีชั่วคราวเมื่อบัญชีถูกโจมตี',
        'ส่วนหัวด้านความปลอดภัย รวมถึง Content Security Policy ที่จำกัดสิ่งที่หน้าเว็บโหลดได้',
        'การปิดความสามารถที่ต้องติดต่อบริการภายนอก',
        'การบันทึกเนื้อหาตัวอย่างแทนข้อความและไฟล์ที่ผู้เยี่ยมชมส่ง',
        'การลบทุกสิ่งที่ผู้เยี่ยมชมกรอกไว้ทุกคืน',
      ],
    ),
    paragraph(
      'No method of transmission or storage is completely secure. If a personal data breach occurs, we will notify the PDPC within 72 hours of becoming aware of it where the law requires, and we will inform the people affected without delay where the breach is likely to result in a high risk to their rights and freedoms.',
      'ไม่มีวิธีการส่งหรือจัดเก็บข้อมูลใดที่ปลอดภัยอย่างสมบูรณ์ หากเกิดเหตุละเมิดข้อมูลส่วนบุคคล เราจะแจ้งต่อ PDPC ภายใน 72 ชั่วโมงนับแต่ทราบเหตุในกรณีที่กฎหมายกำหนด และจะแจ้งผู้ที่ได้รับผลกระทบโดยไม่ชักช้าในกรณีที่เหตุละเมิดมีความเสี่ยงสูงที่จะกระทบต่อสิทธิและเสรีภาพของบุคคลนั้น',
    ),

    section(12),
    paragraph(
      'The demo site is intended for adults who want to evaluate the Scholaryx software. It is not directed at children, and we do not knowingly collect personal data from children. The sample students on the demo site are fictional. If you are under 20 years of age, please do not enter any personal data on the demo site, and ask a parent or guardian before you contact us. If we learn that a child\'s personal data has been entered, we will delete it.',
      'เว็บไซต์สาธิตจัดทำขึ้นสำหรับผู้ใหญ่ที่ต้องการประเมินซอฟต์แวร์ Scholaryx ไม่ได้มุ่งเป้าไปที่ผู้เยาว์ และเราไม่มีเจตนาเก็บรวบรวมข้อมูลส่วนบุคคลของผู้เยาว์ นักศึกษาตัวอย่างในเว็บไซต์สาธิตเป็นบุคคลสมมติ หากท่านมีอายุต่ำกว่า 20 ปี โปรดอย่ากรอกข้อมูลส่วนบุคคลใดๆ ในเว็บไซต์สาธิต และโปรดขอคำแนะนำจากผู้ปกครองก่อนติดต่อเรา หากเราทราบว่ามีการกรอกข้อมูลส่วนบุคคลของผู้เยาว์ เราจะลบข้อมูลนั้น',
    ),

    section(13),
    paragraph(
      'We may update this notice when the demo site, the law or our practices change. The edition and the date at the top of this page show which text applies and when it was put here; the numbers start again when the demo data is made anew. Signed-in accounts are asked to read a new edition when it is published.',
      'เราอาจปรับปรุงประกาศนี้เมื่อเว็บไซต์สาธิต กฎหมาย หรือแนวปฏิบัติของเราเปลี่ยนแปลง เลขฉบับและวันที่ด้านบนของหน้านี้แสดงว่าข้อความใดใช้บังคับและเผยแพร่เมื่อใด โดยเลขฉบับจะเริ่มนับใหม่เมื่อมีการสร้างข้อมูลสาธิตชุดใหม่ บัญชีที่เข้าสู่ระบบจะได้รับแจ้งให้อ่านประกาศฉบับใหม่เมื่อมีการเผยแพร่',
    ),

    section(14),
    paragraph(
      'For any question about this notice or about your personal data, contact the institution, organisation or person that runs this demo site. Their contact details are shown below if they have entered them, and otherwise on the page or in the message that gave you the address of this site.',
      'หากท่านมีคำถามเกี่ยวกับประกาศนี้หรือข้อมูลส่วนบุคคลของท่าน โปรดติดต่อสถาบัน องค์กร หรือบุคคลที่ดำเนินการเว็บไซต์สาธิตนี้ ช่องทางติดต่อแสดงไว้ด้านล่างหากมีการกรอกไว้ มิฉะนั้นโปรดดูจากหน้าเว็บหรือข้อความที่ให้ที่อยู่ของเว็บไซต์นี้แก่ท่าน',
    ),
    paragraph(
      'Supervisory authority: the Office of the Personal Data Protection Committee (PDPC), Thailand.',
      'หน่วยงานกำกับดูแล: สำนักงานคณะกรรมการคุ้มครองข้อมูลส่วนบุคคล (PDPC) ประเทศไทย',
    ),
  ],
};

const REAL = {
  title: {
    en: 'Privacy Notice',
    th: 'ประกาศความเป็นส่วนตัว',
  },
  blocks: [
    section(1),
    paragraph(
      'This Privacy Notice explains how the University handles personal data in its Scholaryx system, which includes this website, the services for students and staff that are available after signing in, and the related mobile application (together, the "system"). In this notice, "the University", "we", "us" and "our" mean the institution that operates the system, whose name and contact details are given in the Contact section of this page. The University is the data controller for the personal data described in this notice under Thailand\'s Personal Data Protection Act B.E. 2562 (2019) (the "PDPA").',
      'ประกาศความเป็นส่วนตัวฉบับนี้อธิบายวิธีที่มหาวิทยาลัยดูแลข้อมูลส่วนบุคคลในระบบ Scholaryx ของมหาวิทยาลัย ซึ่งประกอบด้วยเว็บไซต์นี้ บริการสำหรับนักศึกษาและบุคลากรที่ใช้ได้หลังเข้าสู่ระบบ และแอปพลิเคชันบนอุปกรณ์เคลื่อนที่ที่เกี่ยวข้อง (รวมเรียกว่า "ระบบ") ในประกาศนี้ "มหาวิทยาลัย" หรือ "เรา" หมายถึงสถาบันที่ดำเนินการระบบนี้ ซึ่งมีชื่อและช่องทางติดต่อตามที่ระบุไว้ในส่วนช่องทางติดต่อของหน้านี้ มหาวิทยาลัยเป็นผู้ควบคุมข้อมูลส่วนบุคคลตามพระราชบัญญัติคุ้มครองข้อมูลส่วนบุคคล พ.ศ. 2562 ("กฎหมายคุ้มครองข้อมูลส่วนบุคคล") สำหรับข้อมูลส่วนบุคคลที่อธิบายไว้ในประกาศนี้',
    ),
    paragraph(
      'This notice applies to students, applicants, teachers, staff, alumni and visitors whose personal data is processed through the system. A faculty, office or service may give you an additional notice for a particular purpose; that notice applies together with this one. Where the PDPA requires it, the University has appointed a data protection officer, whose contact details are also given in the Contact section.',
      'ประกาศนี้ใช้กับนักศึกษา ผู้สมัคร อาจารย์ บุคลากร ศิษย์เก่า และผู้เยี่ยมชมที่มีการประมวลผลข้อมูลส่วนบุคคลผ่านระบบ คณะ หน่วยงาน หรือบริการใดอาจแจ้งประกาศเพิ่มเติมสำหรับวัตถุประสงค์เฉพาะ ซึ่งใช้บังคับควบคู่กับประกาศนี้ ในกรณีที่กฎหมายคุ้มครองข้อมูลส่วนบุคคลกำหนด มหาวิทยาลัยได้แต่งตั้งเจ้าหน้าที่คุ้มครองข้อมูลส่วนบุคคล ซึ่งมีช่องทางติดต่อระบุไว้ในส่วนช่องทางติดต่อเช่นกัน',
    ),

    section(2),
    paragraph(
      'We collect only the personal data that we need for the purposes described in section 4. Depending on your relationship with the University and the services you use, this may include:',
      'เราเก็บรวบรวมเฉพาะข้อมูลส่วนบุคคลที่จำเป็นต่อวัตถุประสงค์ตามข้อ 4 ขึ้นอยู่กับความสัมพันธ์ของท่านกับมหาวิทยาลัยและบริการที่ท่านใช้ ข้อมูลดังกล่าวอาจรวมถึง',
    ),
    list(
      [
        'Identity and contact data: names in Thai and English, title, student or staff number, date of birth, photograph, e-mail address, phone number and postal address, and the number of an identification document where it is needed for registration or for an official document.',
        'Study data: programme, faculty, admission, registration and enrolment, courses and timetables, attendance, assignments and submissions, examinations, grades, academic standing, graduation, transcripts and certificates.',
        'Requests and documents: forms, petitions, letters and files that you submit, and the comments, approvals and decisions made on them.',
        'Financial data: tuition and fee records, payments and payment slips, scholarships and other financial support.',
        'Service records: advising, leave and absence, special assistance, activities, internships and their evaluations, bookings, problem reports with their photos, feedback and messages.',
        'Applicant data: the details and documents entered in an online application for admission, where the University uses that service.',
        'Account and security data: user name, password (kept only as a salted hash), two-step sign-in settings, sign-in history, IP address, a short label of your browser and operating system, and records of who opened protected records.',
        'Passkeys, if you sign in with a fingerprint, your face or the screen lock of your device: a public key, the name that you gave it, and when it was made and last used. Your fingerprint and face never leave your device.',
        'Private calendar links, if you make one: its name, what it holds and when it was last read.',
        'Consent and privacy records: consents given or withdrawn, acknowledgements of this notice, and requests about personal data.',
        'Messages sent from the public Contact us, Questions and answers and Feedback pages.',
        'Cookies and similar data kept in your browser, as described in the Cookie Notice.',
      ],
      [
        'ข้อมูลระบุตัวตนและข้อมูลติดต่อ ได้แก่ ชื่อภาษาไทยและภาษาอังกฤษ คำนำหน้า รหัสนักศึกษาหรือรหัสบุคลากร วันเกิด รูปถ่าย อีเมล หมายเลขโทรศัพท์ และที่อยู่ไปรษณีย์ รวมถึงเลขเอกสารแสดงตนในกรณีที่จำเป็นต่อการลงทะเบียนหรือการออกเอกสารทางราชการ',
        'ข้อมูลการศึกษา ได้แก่ หลักสูตร คณะ การรับเข้าศึกษา การลงทะเบียน รายวิชาและตารางเรียน การเข้าเรียน งานที่มอบหมายและการส่งงาน การสอบ ผลการเรียน สถานภาพทางการศึกษา การสำเร็จการศึกษา ใบแสดงผลการเรียน และหนังสือรับรอง',
        'คำร้องและเอกสาร ได้แก่ แบบฟอร์ม คำร้อง หนังสือ และไฟล์ที่ท่านยื่น รวมถึงความเห็น การอนุมัติ และผลการพิจารณา',
        'ข้อมูลการเงิน ได้แก่ ข้อมูลค่าธรรมเนียมการศึกษา การชำระเงินและหลักฐานการโอนเงิน ทุนการศึกษา และการสนับสนุนทางการเงินอื่น',
        'ข้อมูลการรับบริการ ได้แก่ การให้คำปรึกษา การลาและการขาดเรียน การขอความช่วยเหลือพิเศษ กิจกรรม การฝึกงานและผลการประเมิน การจองบริการ การแจ้งปัญหาพร้อมรูปภาพ ข้อเสนอแนะ และข้อความ',
        'ข้อมูลผู้สมัคร ได้แก่ รายละเอียดและเอกสารที่กรอกในการสมัครเข้าศึกษาออนไลน์ ในกรณีที่มหาวิทยาลัยใช้บริการนั้น',
        'ข้อมูลบัญชีและความปลอดภัย ได้แก่ ชื่อผู้ใช้ รหัสผ่าน (เก็บเฉพาะในรูปค่าแฮชแบบใส่ salt) การตั้งค่าการเข้าสู่ระบบสองขั้นตอน ประวัติการเข้าสู่ระบบ หมายเลข IP ป้ายชื่อสั้นๆ ของเบราว์เซอร์และระบบปฏิบัติการ และบันทึกว่าผู้ใดเปิดดูระเบียนที่ต้องคุ้มครอง',
        'พาสคีย์ (passkey) หากท่านเข้าสู่ระบบด้วยลายนิ้วมือ ใบหน้า หรือการล็อกหน้าจอของอุปกรณ์ ได้แก่ กุญแจสาธารณะ ชื่อที่ท่านตั้ง และเวลาที่สร้างและใช้ครั้งล่าสุด ลายนิ้วมือและใบหน้าของท่านไม่ออกจากอุปกรณ์ของท่าน',
        'ลิงก์ปฏิทินส่วนตัว หากท่านสร้างไว้ ได้แก่ ชื่อลิงก์ รายการที่ลิงก์แสดง และเวลาที่มีการอ่านครั้งล่าสุด',
        'ข้อมูลความยินยอมและความเป็นส่วนตัว ได้แก่ การให้หรือถอนความยินยอม การยืนยันการอ่านประกาศนี้ และคำขอเกี่ยวกับข้อมูลส่วนบุคคล',
        'ข้อความที่ส่งจากหน้าสาธารณะ "ติดต่อเรา" "ถาม-ตอบ" และ "ข้อเสนอแนะ"',
        'คุกกี้และข้อมูลที่เก็บไว้ในเบราว์เซอร์ของท่าน ตามที่อธิบายไว้ในประกาศเกี่ยวกับคุกกี้',
      ],
    ),
    paragraph(
      'The student record may hold sensitive personal data under section 26 of the PDPA, such as religion, blood group, health or disability. A request may hold it too, for example a medical certificate sent with a leave request or a request for special assistance. We collect such data only with your explicit consent, or where another exception in section 26 applies, for example to protect a person\'s life or health or where the law requires it. Sensitive fields are encrypted and are shown only to staff whose duties require them.',
      'ระเบียนนักศึกษาอาจมีข้อมูลส่วนบุคคลที่มีความอ่อนไหวตามมาตรา 26 แห่งกฎหมายคุ้มครองข้อมูลส่วนบุคคล เช่น ศาสนา หมู่โลหิต ข้อมูลสุขภาพ หรือความพิการ คำร้องบางประเภทอาจมีข้อมูลดังกล่าวเช่นกัน เช่น ใบรับรองแพทย์ที่แนบกับใบลาหรือคำขอความช่วยเหลือพิเศษ เราเก็บรวบรวมข้อมูลดังกล่าวเฉพาะเมื่อได้รับความยินยอมโดยชัดแจ้งจากท่าน หรือเมื่อเข้าข้อยกเว้นอื่นตามมาตรา 26 เช่น เพื่อป้องกันอันตรายต่อชีวิตหรือสุขภาพของบุคคล หรือเมื่อกฎหมายกำหนด ข้อมูลอ่อนไหวจะถูกเข้ารหัสและแสดงเฉพาะแก่บุคลากรที่มีหน้าที่ต้องใช้ข้อมูลนั้น',
    ),

    section(3),
    paragraph(
      'We collect personal data directly from you when you apply, register, use the system or contact the University. We also receive it from the University\'s own faculties and offices; from schools, previous institutions and admission systems; from sponsors of scholarships and hosts of internships; from public authorities where the law provides for it; and automatically from your browser and device when they connect to the system (for example your IP address and the type of your browser).',
      'เราเก็บรวบรวมข้อมูลส่วนบุคคลจากท่านโดยตรงเมื่อท่านสมัคร ลงทะเบียน ใช้ระบบ หรือติดต่อมหาวิทยาลัย และได้รับข้อมูลจากคณะและหน่วยงานของมหาวิทยาลัย จากโรงเรียน สถาบันการศึกษาเดิม และระบบรับเข้าศึกษา จากผู้ให้ทุนการศึกษาและสถานที่ฝึกงาน จากหน่วยงานของรัฐในกรณีที่กฎหมายกำหนด และเก็บโดยอัตโนมัติจากเบราว์เซอร์และอุปกรณ์ของท่านเมื่อเชื่อมต่อกับระบบ (เช่น หมายเลข IP และประเภทเบราว์เซอร์)',
    ),

    section(4),
    paragraph(
      'We use personal data for the following purposes, on the following legal bases under the PDPA:',
      'เราใช้ข้อมูลส่วนบุคคลเพื่อวัตถุประสงค์ต่อไปนี้ โดยอาศัยฐานทางกฎหมายตามกฎหมายคุ้มครองข้อมูลส่วนบุคคล ดังนี้',
    ),
    list(
      [
        'Admission, registration, teaching, assessment, graduation and the issue of transcripts and certificates: performance of the contract between you and the University (section 24(3)) and, for a public university, the performance of its public task (section 24(4)).',
        'Student services, such as advising, scholarships, fees, activities, internships and bookings: contract, public task or the University\'s legitimate interests (section 24(5)).',
        'The work of teachers and staff in the system: their employment contract and the University\'s legal obligations.',
        'Keeping the system secure, preventing misuse and keeping audit records: the University\'s legitimate interests and legal obligations (section 24(6)), including those under the Computer-Related Crime Act B.E. 2550 (2007) and its amendments.',
        'Complying with the law, with orders of courts and public authorities, and with reporting duties for quality assurance: legal obligation.',
        'Statistics and planning in a form that does not identify you: legitimate interests or public task.',
        'Purposes that rely on your consent, such as invitations to research surveys or news for alumni, which are listed on the Privacy page of the system: consent (section 19). You can withdraw such consent on that page at any time.',
        'Protecting a person\'s life, body or health in an emergency: vital interests (section 24(2)).',
      ],
      [
        'การรับเข้าศึกษา การลงทะเบียน การจัดการเรียนการสอน การวัดและประเมินผล การสำเร็จการศึกษา และการออกใบแสดงผลการเรียนและหนังสือรับรอง โดยอาศัยฐานการปฏิบัติตามสัญญาระหว่างท่านกับมหาวิทยาลัย (มาตรา 24(3)) และสำหรับมหาวิทยาลัยของรัฐ ฐานการปฏิบัติหน้าที่ในการดำเนินภารกิจเพื่อประโยชน์สาธารณะ (มาตรา 24(4))',
        'บริการนักศึกษา เช่น การให้คำปรึกษา ทุนการศึกษา ค่าธรรมเนียม กิจกรรม การฝึกงาน และการจองบริการ โดยอาศัยฐานสัญญา ฐานภารกิจสาธารณะ หรือฐานประโยชน์โดยชอบด้วยกฎหมายของมหาวิทยาลัย (มาตรา 24(5))',
        'การปฏิบัติงานของอาจารย์และบุคลากรในระบบ โดยอาศัยฐานสัญญาจ้างและหน้าที่ตามกฎหมายของมหาวิทยาลัย',
        'การรักษาความปลอดภัยของระบบ การป้องกันการใช้งานในทางที่ผิด และการเก็บบันทึกเพื่อการตรวจสอบ โดยอาศัยฐานประโยชน์โดยชอบด้วยกฎหมายและฐานการปฏิบัติตามกฎหมาย (มาตรา 24(6)) รวมถึงพระราชบัญญัติว่าด้วยการกระทำความผิดเกี่ยวกับคอมพิวเตอร์ พ.ศ. 2550 และที่แก้ไขเพิ่มเติม',
        'การปฏิบัติตามกฎหมาย คำสั่งศาลและหน่วยงานของรัฐ และหน้าที่รายงานเพื่อการประกันคุณภาพการศึกษา โดยอาศัยฐานการปฏิบัติตามกฎหมาย',
        'การจัดทำสถิติและการวางแผนในรูปแบบที่ไม่สามารถระบุตัวท่านได้ โดยอาศัยฐานประโยชน์โดยชอบด้วยกฎหมายหรือฐานภารกิจสาธารณะ',
        'วัตถุประสงค์ที่อาศัยความยินยอมของท่าน เช่น การเชิญตอบแบบสำรวจวิจัยหรือข่าวสารศิษย์เก่า ซึ่งแสดงไว้ในหน้าความเป็นส่วนตัวของระบบ โดยอาศัยฐานความยินยอม (มาตรา 19) ท่านถอนความยินยอมดังกล่าวได้ที่หน้านั้นทุกเมื่อ',
        'การป้องกันหรือระงับอันตรายต่อชีวิต ร่างกาย หรือสุขภาพของบุคคลในกรณีฉุกเฉิน โดยอาศัยฐานประโยชน์สำคัญต่อชีวิต (มาตรา 24(2))',
      ],
    ),
    paragraph(
      'If you do not provide personal data that a contract or the law requires, the University may be unable to provide the related service. We do not sell personal data and do not use it for advertising. Where the system applies the University\'s rules automatically, for example to calculate a grade point average, the result follows the University\'s published regulations, and you may ask for it to be reviewed by a person.',
      'หากท่านไม่ให้ข้อมูลส่วนบุคคลที่จำเป็นตามสัญญาหรือตามกฎหมาย มหาวิทยาลัยอาจไม่สามารถให้บริการที่เกี่ยวข้องได้ เราไม่ขายข้อมูลส่วนบุคคลและไม่ใช้ข้อมูลส่วนบุคคลเพื่อการโฆษณา ในกรณีที่ระบบใช้ระเบียบของมหาวิทยาลัยโดยอัตโนมัติ เช่น การคำนวณคะแนนเฉลี่ยสะสม ผลลัพธ์จะเป็นไปตามระเบียบที่มหาวิทยาลัยประกาศไว้ และท่านขอให้บุคลากรทบทวนผลนั้นได้',
    ),

    section(5),
    paragraph(
      'The system uses only the cookies and browser storage that it needs in order to work. It does not use advertising or analytics cookies, and it does not let other companies place cookies through its pages. The only exception is the check that a visitor is a person: if the University turns it on for its public forms, it comes from another company, as the Cookie Notice explains. Each cookie, with its purpose and how long it is kept, is listed in the Cookie Notice, which is linked from the sign-in page and the site map.',
      'ระบบใช้เฉพาะคุกกี้และพื้นที่จัดเก็บในเบราว์เซอร์ที่จำเป็นต่อการทำงาน ไม่ใช้คุกกี้เพื่อการโฆษณาหรือการวิเคราะห์สถิติ และไม่อนุญาตให้บริษัทอื่นวางคุกกี้ผ่านหน้าเว็บของระบบ ข้อยกเว้นเดียวคือการตรวจว่าผู้เยี่ยมชมเป็นคน ซึ่งหากมหาวิทยาลัยเปิดใช้กับแบบฟอร์มสาธารณะ จะมาจากบริษัทอื่นตามที่อธิบายในประกาศเกี่ยวกับคุกกี้ คุกกี้แต่ละรายการพร้อมวัตถุประสงค์และระยะเวลาการเก็บระบุไว้ในประกาศเกี่ยวกับคุกกี้ ซึ่งมีลิงก์อยู่ที่หน้าเข้าสู่ระบบและแผนผังเว็บไซต์',
    ),

    section(6),
    paragraph(
      'The system may send e-mail to the address in your account, for example about your requests, to reset your password, or with announcements that concern you. These e-mails are sent through an e-mail service that the University uses on its behalf. If you write to the University, we use your e-mail address, your name and the content of your message only to reply to you and to deal with your matter.',
      'ระบบอาจส่งอีเมลถึงที่อยู่อีเมลในบัญชีของท่าน เช่น แจ้งเรื่องคำร้องของท่าน การตั้งรหัสผ่านใหม่ หรือประกาศที่เกี่ยวข้องกับท่าน อีเมลเหล่านี้ส่งผ่านบริการอีเมลที่มหาวิทยาลัยใช้ในนามของมหาวิทยาลัย หากท่านติดต่อมหาวิทยาลัยทางอีเมล เราใช้ที่อยู่อีเมล ชื่อ และเนื้อหาข้อความของท่านเพื่อตอบกลับและดำเนินการเรื่องของท่านเท่านั้น',
    ),

    section(7),
    paragraph(
      'We do not sell or rent personal data. Personal data is disclosed only as follows:',
      'เราไม่ขายหรือให้เช่าข้อมูลส่วนบุคคล และเปิดเผยข้อมูลส่วนบุคคลเฉพาะในกรณีต่อไปนี้',
    ),
    list(
      [
        'Within the University, to teachers and staff whose duties require it. Access in the system is limited by role, and opening a protected record is logged.',
        'To service providers that process personal data on the University\'s behalf and only on its instructions, under agreements that protect the data: providers of hosting and computing infrastructure, network and security services, e-mail delivery, backup storage and, where the University uses it, single sign-on.',
        'To public authorities that supervise higher education, and to courts and other authorities, where the law requires it.',
        'To scholarship sponsors, internship hosts and partner institutions, where this is needed for a service that you take part in.',
        'To anyone who holds a document issued by the system and enters its verification code on the verification page, which shows only the details needed to confirm that the document is genuine.',
        'To other systems of the University that are connected to this one: only the data that each connection was set up for.',
        'To the company that provides the check that a visitor is a person, if the University turns it on for its public forms and for password reset: your IP address and data about your browser, to tell people from robots.',
        'To a calendar service that you choose yourself, if you give it your private calendar link: it then reads the entries that you put in the link. You can stop a link at any time.',
      ],
      [
        'ภายในมหาวิทยาลัย แก่อาจารย์และบุคลากรที่มีหน้าที่ต้องใช้ข้อมูล โดยระบบจำกัดสิทธิ์การเข้าถึงตามบทบาท และบันทึกการเปิดดูระเบียนที่ต้องคุ้มครอง',
        'ผู้ให้บริการที่ประมวลผลข้อมูลส่วนบุคคลในนามของมหาวิทยาลัยและตามคำสั่งของมหาวิทยาลัยเท่านั้น ภายใต้ข้อตกลงที่คุ้มครองข้อมูล ได้แก่ ผู้ให้บริการโครงสร้างพื้นฐานและเครื่องแม่ข่าย บริการเครือข่ายและความปลอดภัย การส่งอีเมล พื้นที่สำรองข้อมูล และบริการเข้าสู่ระบบแบบรวมศูนย์ในกรณีที่มหาวิทยาลัยใช้',
        'หน่วยงานของรัฐที่กำกับดูแลการอุดมศึกษา ศาล และหน่วยงานอื่น ในกรณีที่กฎหมายกำหนด',
        'ผู้ให้ทุนการศึกษา สถานที่ฝึกงาน และสถาบันคู่ความร่วมมือ ในกรณีที่จำเป็นต่อบริการที่ท่านเข้าร่วม',
        'ผู้ที่ถือเอกสารซึ่งออกโดยระบบและกรอกรหัสตรวจสอบในหน้าตรวจสอบเอกสาร ซึ่งแสดงเฉพาะรายละเอียดที่จำเป็นต่อการยืนยันว่าเอกสารเป็นของจริง',
        'ระบบอื่นของมหาวิทยาลัยที่เชื่อมต่อกับระบบนี้ เฉพาะข้อมูลที่กำหนดไว้สำหรับการเชื่อมต่อแต่ละรายการ',
        'บริษัทที่ให้บริการตรวจว่าผู้เยี่ยมชมเป็นคน หากมหาวิทยาลัยเปิดใช้กับแบบฟอร์มสาธารณะและการตั้งรหัสผ่านใหม่ ได้แก่ หมายเลข IP และข้อมูลเกี่ยวกับเบราว์เซอร์ของท่าน เพื่อแยกคนออกจากโปรแกรมอัตโนมัติ',
        'บริการปฏิทินที่ท่านเลือกเอง หากท่านให้ลิงก์ปฏิทินส่วนตัวแก่บริการนั้น บริการดังกล่าวจะอ่านรายการที่ท่านใส่ไว้ในลิงก์ ท่านหยุดลิงก์ได้ทุกเมื่อ',
      ],
    ),

    section(8),
    paragraph(
      'Some of the service providers described in section 7 may store or process personal data on servers located outside Thailand. Where personal data is sent or transferred to another country, the University does so only as permitted by sections 28 and 29 of the PDPA: to a destination whose personal data protection standards are adequate, or with appropriate safeguards, such as data protection terms in its agreements with those providers, or where another exception provided by the PDPA applies. You may ask the University which safeguards apply.',
      'ผู้ให้บริการบางรายตามข้อ 7 อาจจัดเก็บหรือประมวลผลข้อมูลส่วนบุคคลบนเครื่องแม่ข่ายที่ตั้งอยู่นอกประเทศไทย ในกรณีที่มีการส่งหรือโอนข้อมูลส่วนบุคคลไปยังต่างประเทศ มหาวิทยาลัยจะดำเนินการเฉพาะเท่าที่มาตรา 28 และมาตรา 29 แห่งกฎหมายคุ้มครองข้อมูลส่วนบุคคลอนุญาต ได้แก่ การส่งไปยังปลายทางที่มีมาตรฐานการคุ้มครองข้อมูลส่วนบุคคลที่เพียงพอ หรือมีมาตรการคุ้มครองที่เหมาะสม เช่น ข้อกำหนดด้านการคุ้มครองข้อมูลในข้อตกลงกับผู้ให้บริการเหล่านั้น หรือในกรณีที่เข้าข้อยกเว้นอื่นตามกฎหมายคุ้มครองข้อมูลส่วนบุคคล ท่านสอบถามมหาวิทยาลัยได้ว่าใช้มาตรการคุ้มครองใด',
    ),

    section(9),
    list(
      [
        'Records that prove your studies and qualifications, such as registration, grades, graduation and transcripts: kept permanently, or for the period set by the University\'s regulations and the law, because you may need them throughout your life.',
        'Other student and staff records: for as long as you study or work at the University, and afterwards for the period set by the University\'s regulations, by the law, or by the limitation period for legal claims.',
        'Requests, documents and their files: for the period set by the University\'s rules on records.',
        'Sign-in history and computer traffic data: for not less than 90 days where the Computer-Related Crime Act B.E. 2550 (2007) and its amendments require it, and otherwise for the period set in the system\'s retention rules.',
        'Messages from the public pages and e-mails sent to the University: for as long as needed to reply, and no longer than 12 months unless they become part of a record.',
        'Requests about personal data and the answers to them: for at least two years, as the rules under the PDPA require, and otherwise for the period set in the system\'s retention rules.',
        'Passkeys: until you remove them or your account ends. Private calendar links: until you stop them, or until they have not been read for the time set by the University.',
        'Copies in backups: until the backup that holds them is replaced under the University\'s backup schedule.',
        'Notifications on a phone, if you turn them on in the mobile application: a key that lets that phone read your new notifications (kept only as a hash), a short label of the phone and the time of its last check, until you turn them off, sign out on that phone or change your password, or after 30 days without a check. The phone asks the University\'s own server; no other company\'s message service is used.',
        'Cookies: for the periods listed in the Cookie Notice.',
      ],
      [
        'ระเบียนที่ใช้พิสูจน์การศึกษาและคุณวุฒิของท่าน เช่น การลงทะเบียน ผลการเรียน การสำเร็จการศึกษา และใบแสดงผลการเรียน เก็บไว้ถาวรหรือตามระยะเวลาที่ระเบียบของมหาวิทยาลัยและกฎหมายกำหนด เนื่องจากท่านอาจต้องใช้ตลอดชีวิต',
        'ระเบียนอื่นของนักศึกษาและบุคลากร เก็บไว้ตลอดระยะเวลาที่ท่านศึกษาหรือปฏิบัติงานกับมหาวิทยาลัย และหลังจากนั้นตามระยะเวลาที่ระเบียบของมหาวิทยาลัยหรือกฎหมายกำหนด หรือตามอายุความของสิทธิเรียกร้องตามกฎหมาย',
        'คำร้อง เอกสาร และไฟล์แนบ เก็บไว้ตามระยะเวลาที่ระเบียบงานสารบรรณหรือการจัดการเอกสารของมหาวิทยาลัยกำหนด',
        'ประวัติการเข้าสู่ระบบและข้อมูลจราจรทางคอมพิวเตอร์ เก็บไว้ไม่น้อยกว่า 90 วันในกรณีที่พระราชบัญญัติว่าด้วยการกระทำความผิดเกี่ยวกับคอมพิวเตอร์ พ.ศ. 2550 และที่แก้ไขเพิ่มเติมกำหนด และในกรณีอื่นตามระยะเวลาที่ตั้งไว้ในกฎการเก็บรักษาข้อมูลของระบบ',
        'ข้อความจากหน้าสาธารณะและอีเมลที่ส่งถึงมหาวิทยาลัย เก็บไว้เท่าที่จำเป็นต่อการตอบกลับ และไม่เกิน 12 เดือน เว้นแต่กลายเป็นส่วนหนึ่งของระเบียน',
        'คำขอเกี่ยวกับข้อมูลส่วนบุคคลและคำตอบ เก็บไว้ไม่น้อยกว่าสองปีตามหลักเกณฑ์ของกฎหมายคุ้มครองข้อมูลส่วนบุคคล และในกรณีอื่นตามระยะเวลาที่ตั้งไว้ในกฎการเก็บรักษาข้อมูลของระบบ',
        'พาสคีย์ เก็บไว้จนกว่าท่านจะลบหรือบัญชีของท่านสิ้นสุด ลิงก์ปฏิทินส่วนตัว เก็บไว้จนกว่าท่านจะหยุดลิงก์ หรือเมื่อไม่มีการอ่านลิงก์นานเท่าที่มหาวิทยาลัยกำหนด',
        'สำเนาในข้อมูลสำรอง เก็บไว้จนกว่าชุดสำรองนั้นจะถูกแทนที่ตามรอบการสำรองข้อมูลของมหาวิทยาลัย',
        'การแจ้งเตือนบนโทรศัพท์ หากท่านเปิดใช้ในแอปพลิเคชัน ได้แก่ รหัสที่ให้โทรศัพท์เครื่องนั้นอ่านการแจ้งเตือนใหม่ของท่าน (เก็บเฉพาะในรูปค่าแฮช) ชื่อย่อของเครื่อง และเวลาที่ตรวจครั้งล่าสุด เก็บจนกว่าท่านจะปิดการแจ้งเตือน ออกจากระบบบนเครื่องนั้น หรือเปลี่ยนรหัสผ่าน หรือเมื่อไม่มีการตรวจเกิน 30 วัน โทรศัพท์สอบถามจากเซิร์ฟเวอร์ของมหาวิทยาลัยโดยตรง ไม่ผ่านบริการส่งข้อความของบริษัทอื่น',
        'คุกกี้ ตามระยะเวลาที่ระบุไว้ในประกาศเกี่ยวกับคุกกี้',
      ],
    ),
    paragraph(
      'The periods set in the system are applied by its retention rules. When a period ends, the data is deleted or made non-identifiable, unless the University must keep it longer to establish, exercise or defend a legal claim.',
      'ระยะเวลาที่ตั้งไว้ในระบบจะถูกนำไปใช้โดยกฎการเก็บรักษาข้อมูลของระบบ เมื่อครบกำหนด ข้อมูลจะถูกลบหรือทำให้ไม่สามารถระบุตัวบุคคลได้ เว้นแต่มหาวิทยาลัยจำเป็นต้องเก็บไว้นานกว่านั้นเพื่อการก่อตั้งสิทธิเรียกร้อง การใช้ หรือการยกขึ้นต่อสู้สิทธิเรียกร้องตามกฎหมาย',
    ),

    section(10),
    paragraph(
      'Under the PDPA, and subject to the conditions and exceptions that it sets, you have the right to:',
      'ภายใต้เงื่อนไขและข้อยกเว้นตามกฎหมายคุ้มครองข้อมูลส่วนบุคคล ท่านมีสิทธิดังต่อไปนี้',
    ),
    list(
      [
        'be informed of how your personal data is handled, as in this notice;',
        'request access to, and a copy of, your personal data, and ask how it was obtained;',
        'receive your personal data in a commonly used, machine-readable format, or have it sent to another controller where this is technically possible;',
        'object to the collection, use or disclosure of your personal data;',
        'request that your personal data be deleted, destroyed or made non-identifiable;',
        'request that the use of your personal data be restricted;',
        'request that inaccurate, incomplete or misleading personal data be corrected;',
        'withdraw your consent at any time where we rely on consent, without affecting what was done before the withdrawal;',
        'complain to the Personal Data Protection Committee (PDPC) of Thailand.',
      ],
      [
        'สิทธิได้รับแจ้งวิธีการดูแลข้อมูลส่วนบุคคลของท่าน ดังที่ระบุในประกาศนี้',
        'สิทธิขอเข้าถึงและขอรับสำเนาข้อมูลส่วนบุคคลของท่าน รวมถึงขอให้เปิดเผยการได้มาซึ่งข้อมูล',
        'สิทธิขอรับข้อมูลส่วนบุคคลในรูปแบบที่ใช้กันทั่วไปและอ่านได้ด้วยเครื่องมืออัตโนมัติ หรือขอให้ส่งไปยังผู้ควบคุมข้อมูลรายอื่นเมื่อทำได้ทางเทคนิค',
        'สิทธิคัดค้านการเก็บรวบรวม ใช้ หรือเปิดเผยข้อมูลส่วนบุคคลของท่าน',
        'สิทธิขอให้ลบ ทำลาย หรือทำให้ข้อมูลส่วนบุคคลเป็นข้อมูลที่ไม่สามารถระบุตัวบุคคลได้',
        'สิทธิขอให้ระงับการใช้ข้อมูลส่วนบุคคล',
        'สิทธิขอให้แก้ไขข้อมูลส่วนบุคคลที่ไม่ถูกต้อง ไม่สมบูรณ์ หรืออาจก่อให้เกิดความเข้าใจผิด',
        'สิทธิถอนความยินยอมได้ทุกเมื่อในกรณีที่เราอาศัยความยินยอม โดยไม่กระทบสิ่งที่ได้ดำเนินการไปแล้วก่อนการถอนความยินยอม',
        'สิทธิร้องเรียนต่อคณะกรรมการคุ้มครองข้อมูลส่วนบุคคล (PDPC) ของประเทศไทย',
      ],
    ),
    paragraph(
      'You can send a request on the Privacy page of the system after signing in, where you can also follow its progress; in person or by post, at the address in the Contact section; or by e-mail to the University or its data protection officer. Someone else may act for you with your written authority. Please give your name, what you ask for and how you would like to receive it. We may ask you to show who you are, and ask for no more than we need for that. We check a request within 15 days. If something is missing, we tell you and give you at least 10 days to add it.',
      'ท่านส่งคำขอได้ที่หน้าความเป็นส่วนตัวของระบบเมื่อเข้าสู่ระบบแล้ว ซึ่งท่านติดตามความคืบหน้าได้ที่หน้าเดียวกัน หรือยื่นด้วยตนเองหรือทางไปรษณีย์ตามที่อยู่ในส่วนช่องทางติดต่อ หรือส่งอีเมลถึงมหาวิทยาลัยหรือเจ้าหน้าที่คุ้มครองข้อมูลส่วนบุคคล ท่านมอบอำนาจเป็นหนังสือให้ผู้อื่นดำเนินการแทนได้ โปรดระบุชื่อ สิ่งที่ท่านขอ และวิธีที่ท่านต้องการรับข้อมูล เราอาจขอให้ท่านแสดงหลักฐานยืนยันตัวตนเท่าที่จำเป็น เราจะตรวจสอบคำขอภายใน 15 วัน หากมีสิ่งใดไม่ครบถ้วน เราจะแจ้งให้ท่านทราบและให้เวลาเพิ่มเติมไม่น้อยกว่า 10 วัน',
    ),
    paragraph(
      'We carry out a request without delay and within 30 days of receiving it in full. For a request for access that is large or difficult we may take up to 30 more days, and we tell you why. A request to delete data is carried out within 90 days, including the copies in backups. An electronic copy is free of charge. For paper copies we may ask for no more than the rates set by law, and we tell you the amount first. If we must refuse a request, we tell you the reason.',
      'เราจะดำเนินการตามคำขอโดยไม่ชักช้าและภายใน 30 วันนับแต่วันที่ได้รับคำขอที่ครบถ้วน หากคำขอเข้าถึงข้อมูลมีปริมาณมากหรือมีเหตุจำเป็นอื่น เราอาจใช้เวลาเพิ่มอีกไม่เกิน 30 วันและจะแจ้งเหตุผลให้ท่านทราบ คำขอให้ลบข้อมูลจะดำเนินการภายใน 90 วัน รวมถึงสำเนาในข้อมูลสำรอง สำเนาแบบอิเล็กทรอนิกส์ไม่มีค่าใช้จ่าย ส่วนสำเนากระดาษเราอาจเรียกเก็บไม่เกินอัตราที่กฎหมายกำหนด โดยจะแจ้งจำนวนเงินให้ทราบก่อน หากเราต้องปฏิเสธคำขอ เราจะแจ้งเหตุผลให้ท่านทราบ',
    ),
    paragraph(
      'If you believe that your personal data has been handled in breach of the PDPA, you may lodge a complaint with the Office of the Personal Data Protection Committee (PDPC). The University would appreciate the chance to address your concern first.',
      'หากท่านเห็นว่าข้อมูลส่วนบุคคลของท่านได้รับการดูแลโดยไม่เป็นไปตามกฎหมายคุ้มครองข้อมูลส่วนบุคคล ท่านมีสิทธิร้องเรียนต่อสำนักงานคณะกรรมการคุ้มครองข้อมูลส่วนบุคคล (PDPC) ได้ ทั้งนี้ มหาวิทยาลัยขอโอกาสแก้ไขข้อกังวลของท่านก่อน',
    ),

    section(11),
    paragraph(
      'The University uses technical and organisational measures appropriate to the risk to protect personal data against loss, misuse and unauthorised access, change or disclosure. They include:',
      'มหาวิทยาลัยใช้มาตรการเชิงเทคนิคและเชิงบริหารจัดการที่เหมาะสมกับความเสี่ยง เพื่อปกป้องข้อมูลส่วนบุคคลจากการสูญหาย การใช้ในทางที่ผิด และการเข้าถึง เปลี่ยนแปลง หรือเปิดเผยโดยไม่ได้รับอนุญาต ได้แก่',
    ),
    list(
      [
        'encrypted connections (HTTPS) between your browser and the system;',
        'passwords stored only as salted hashes, never in readable form;',
        'encryption of protected data, such as sensitive fields of student records and the text of privacy requests;',
        'two-step sign-in for staff, teacher and administrator accounts, and passkeys for anyone who wants them;',
        'access limited by role, with a record of who opened protected records;',
        'limits on repeated requests and sign-in attempts, and temporary locks on accounts that are under attack;',
        'regular backups and tests that they can be restored;',
        'training and duties of confidentiality for staff who handle personal data.',
      ],
      [
        'การเชื่อมต่อที่เข้ารหัส (HTTPS) ระหว่างเบราว์เซอร์ของท่านกับระบบ',
        'การเก็บรหัสผ่านเฉพาะในรูปค่าแฮชแบบใส่ salt ไม่เก็บในรูปที่อ่านได้',
        'การเข้ารหัสข้อมูลที่ต้องคุ้มครอง เช่น ช่องข้อมูลอ่อนไหวในระเบียนนักศึกษา และข้อความในคำขอเกี่ยวกับข้อมูลส่วนบุคคล',
        'การเข้าสู่ระบบสองขั้นตอนสำหรับบัญชีบุคลากร อาจารย์ และผู้ดูแลระบบ และพาสคีย์สำหรับผู้ที่ต้องการใช้',
        'การจำกัดสิทธิ์การเข้าถึงตามบทบาท และการบันทึกว่าผู้ใดเปิดดูระเบียนที่ต้องคุ้มครอง',
        'การจำกัดการส่งคำขอและการพยายามเข้าสู่ระบบซ้ำๆ และการล็อกบัญชีชั่วคราวเมื่อบัญชีถูกโจมตี',
        'การสำรองข้อมูลอย่างสม่ำเสมอและการทดสอบว่ากู้คืนได้',
        'การอบรมและหน้าที่รักษาความลับของบุคลากรที่ดูแลข้อมูลส่วนบุคคล',
      ],
    ),
    paragraph(
      'No method of transmission or storage is completely secure. If a personal data breach occurs, the University will notify the PDPC within 72 hours of becoming aware of it where the law requires, and will inform the people affected without delay where the breach is likely to result in a high risk to their rights and freedoms.',
      'ไม่มีวิธีการส่งหรือจัดเก็บข้อมูลใดที่ปลอดภัยอย่างสมบูรณ์ หากเกิดเหตุละเมิดข้อมูลส่วนบุคคล มหาวิทยาลัยจะแจ้งต่อ PDPC ภายใน 72 ชั่วโมงนับแต่ทราบเหตุในกรณีที่กฎหมายกำหนด และจะแจ้งผู้ที่ได้รับผลกระทบโดยไม่ชักช้าในกรณีที่เหตุละเมิดมีความเสี่ยงสูงที่จะกระทบต่อสิทธิและเสรีภาพของบุคคลนั้น',
    ),

    section(12),
    paragraph(
      'Some students and applicants may be minors, that is, under 20 years of age under Thai law. Where the PDPA requires the consent of a parent or guardian for a minor, the University asks for it. Otherwise the University handles the personal data of minors on the same legal bases as that of other students, with the same safeguards.',
      'นักศึกษาและผู้สมัครบางรายอาจเป็นผู้เยาว์ คือผู้มีอายุต่ำกว่า 20 ปีตามกฎหมายไทย ในกรณีที่กฎหมายคุ้มครองข้อมูลส่วนบุคคลกำหนดให้ต้องได้รับความยินยอมจากผู้ใช้อำนาจปกครอง มหาวิทยาลัยจะขอความยินยอมนั้น ในกรณีอื่น มหาวิทยาลัยดูแลข้อมูลส่วนบุคคลของผู้เยาว์โดยอาศัยฐานทางกฎหมายเดียวกับนักศึกษาอื่น และด้วยมาตรการคุ้มครองเดียวกัน',
    ),

    section(13),
    paragraph(
      'The University may update this notice when the system, the law or its practices change. Each published edition has its own number and publication date, shown at the top of this page, and applies from that date. When a new edition is published, signed-in users are asked to read it. Earlier editions are kept and are available on request.',
      'มหาวิทยาลัยอาจปรับปรุงประกาศนี้เมื่อระบบ กฎหมาย หรือแนวปฏิบัติของมหาวิทยาลัยเปลี่ยนแปลง ประกาศแต่ละฉบับที่เผยแพร่มีเลขฉบับและวันที่เผยแพร่ของตนเอง แสดงไว้ที่ด้านบนของหน้านี้ และมีผลตั้งแต่วันที่เผยแพร่ เมื่อมีการเผยแพร่ฉบับใหม่ ผู้ใช้ที่เข้าสู่ระบบจะได้รับแจ้งให้อ่าน ประกาศฉบับก่อนหน้ายังคงเก็บไว้และขอดูได้',
    ),

    section(14),
    paragraph(
      'For any question about this notice or about your personal data, or to exercise your rights, contact the University or its data protection officer using the details below. Signed-in users can also use the Privacy page of the system.',
      'หากท่านมีคำถามเกี่ยวกับประกาศนี้หรือข้อมูลส่วนบุคคลของท่าน หรือต้องการใช้สิทธิ โปรดติดต่อมหาวิทยาลัยหรือเจ้าหน้าที่คุ้มครองข้อมูลส่วนบุคคลตามช่องทางด้านล่าง ผู้ใช้ที่เข้าสู่ระบบใช้หน้าความเป็นส่วนตัวของระบบได้เช่นกัน',
    ),
    paragraph(
      'Supervisory authority: the Office of the Personal Data Protection Committee (PDPC), Thailand.',
      'หน่วยงานกำกับดูแล: สำนักงานคณะกรรมการคุ้มครองข้อมูลส่วนบุคคล (PDPC) ประเทศไทย',
    ),
  ],
};

const VISITS = {
  collect: [
    'Record of visits (computer traffic data): each time a page or function is opened, the date and time, your IP address, a short label of your browser and operating system, the account and role used, a mark of the session, the address of the page or function and whether it was answered, and a code made from your IP address and browser with a secret key, which shows when several visits came from the same browser. What you type, passwords and the values after a question mark in an address are not recorded.',
    'บันทึกการเข้าใช้ (ข้อมูลจราจรทางคอมพิวเตอร์) ทุกครั้งที่มีการเปิดหน้าหรือใช้คำสั่ง ได้แก่ วันและเวลา หมายเลข IP ของท่าน ป้ายชื่อสั้นๆ ของเบราว์เซอร์และระบบปฏิบัติการ บัญชีและสิทธิ์ที่ใช้ รหัสของเซสชัน ที่อยู่ของหน้าหรือคำสั่งและผลการตอบ และรหัสที่คำนวณจากหมายเลข IP และเบราว์เซอร์ของท่านด้วยกุญแจลับ ซึ่งบอกได้ว่าการเข้าใช้หลายครั้งมาจากเบราว์เซอร์เดียวกัน บันทึกนี้ไม่มีสิ่งที่ท่านพิมพ์ รหัสผ่าน หรือค่าที่อยู่หลังเครื่องหมายคำถามในที่อยู่เว็บ',
  ],
  use: [
    'To keep the record of visits that the Computer-Related Crime Act B.E. 2550 (2007) and its amendments ask of service providers, and to find out what happened when the system was misused: legal obligation (section 24(6)), and our legitimate interest in keeping the system secure (section 24(5)).',
    'เพื่อเก็บบันทึกการเข้าใช้ตามที่พระราชบัญญัติว่าด้วยการกระทำความผิดเกี่ยวกับคอมพิวเตอร์ พ.ศ. 2550 และที่แก้ไขเพิ่มเติมกำหนดให้ผู้ให้บริการทำ และเพื่อตรวจสอบเหตุเมื่อมีการใช้ระบบในทางที่ผิด โดยอาศัยฐานการปฏิบัติตามกฎหมาย (มาตรา 24(6)) และฐานประโยชน์โดยชอบด้วยกฎหมายของเราในการรักษาความปลอดภัยของระบบ (มาตรา 24(5))',
  ],
  keep: (days, mode) => [
    `Record of visits: for ${days} days, and then deleted automatically, unless an official orders us to keep a part of it longer for one case.${mode === 'demo' ? ' The nightly reset does not delete it.' : ''}`,
    `บันทึกการเข้าใช้: เก็บไว้ ${days} วัน แล้วลบโดยอัตโนมัติ เว้นแต่พนักงานเจ้าหน้าที่มีคำสั่งให้เก็บบางส่วนไว้นานกว่านั้นเป็นกรณีเฉพาะราย${mode === 'demo' ? ' การล้างข้อมูลประจำคืนไม่ลบบันทึกนี้' : ''}`,
  ],
};

function withVisits(doc, mode, days) {
  const blocks = [...doc.blocks];
  const add = (number, [en, th]) => {
    const from = blocks.findIndex((b) => b.kind === 'heading' && b.text.en.startsWith(`${number}. `));
    const at = blocks.findIndex((b, i) => i > from && b.kind === 'list');
    const { text } = blocks[at];
    blocks[at] = { kind: 'list', text: { en: `${text.en}\n${en}`, th: `${text.th}\n${th}` } };
  };
  add(2, VISITS.collect);
  add(4, VISITS.use);
  add(9, VISITS.keep(days, mode));
  return { ...doc, blocks };
}

function privacyNotice(mode, { visitDays = 0 } = {}) {
  const doc = mode === 'demo' ? DEMO : REAL;
  return visitDays ? withVisits(doc, mode, visitDays) : doc;
}

module.exports = { privacyNotice, SECTIONS };
