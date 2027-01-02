// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { paragraph, list, sections, numbered } = require('./blocks');

const SECTIONS = numbered([
  ['About this notice', 'เกี่ยวกับประกาศนี้'],
  ['What cookies and browser storage are', 'คุกกี้และพื้นที่จัดเก็บในเบราว์เซอร์คืออะไร'],
  ['Cookies we use', 'คุกกี้ที่เราใช้'],
  ['Browser storage', 'พื้นที่จัดเก็บในเบราว์เซอร์'],
  ['What we do not use', 'สิ่งที่เราไม่ใช้'],
  ['Your choices', 'ทางเลือกของท่าน'],
  ['Changes to this notice', 'การเปลี่ยนแปลงประกาศนี้'],
  ['Contact us', 'ช่องทางติดต่อ'],
]);

const section = sections(SECTIONS);

const WHAT = paragraph(
  'A cookie is a small piece of text that a website asks your browser to keep and to send back on later visits. Browser storage (local storage and session storage) lets a page keep data in your browser without sending it to the server with every request. Session storage is deleted when you close the browser tab.',
  'คุกกี้คือข้อความขนาดเล็กที่เว็บไซต์ขอให้เบราว์เซอร์ของท่านเก็บไว้และส่งกลับมาเมื่อเข้าชมครั้งถัดไป พื้นที่จัดเก็บในเบราว์เซอร์ (local storage และ session storage) ช่วยให้หน้าเว็บเก็บข้อมูลไว้ในเบราว์เซอร์ของท่านได้โดยไม่ต้องส่งไปยังเซิร์ฟเวอร์ในทุกคำขอ ข้อมูลใน session storage จะถูกลบเมื่อท่านปิดแท็บของเบราว์เซอร์',
);

const NOT_USED = (who, whoTh) => paragraph(
  `${who} does not use advertising, analytics or tracking cookies, does not build profiles of visitors, and does not let other companies place cookies or similar technologies through its pages. The cookies listed above are not shared with anyone else.`,
  `${whoTh}ไม่ใช้คุกกี้เพื่อการโฆษณา การวิเคราะห์สถิติ หรือการติดตาม ไม่สร้างโปรไฟล์ของผู้เยี่ยมชม และไม่อนุญาตให้บริษัทอื่นวางคุกกี้หรือเทคโนโลยีที่คล้ายกันผ่านหน้าเว็บ คุกกี้ตามรายการข้างต้นไม่ได้เปิดเผยให้ผู้อื่น`,
);

const IN_THE_APP = () => paragraph(
  'In the mobile app, one more value is kept in session storage: "app:bar" holds the names, icons and links of the menu at the bottom of the last page, so that it is there at once on the next page. It holds no personal data and is deleted when you close the app. The app also saves the files that make up the pages you open (scripts, styles, texts, fonts and icons) on the phone so that they open faster the next time. None of these files holds personal data, and on Android you can remove them on your account page. The Android app itself also remembers the address of the system that you chose, until you choose another one, clear the data of the app or remove it. While notifications are on, it remembers the key of the phone and which notices it has already shown, until you turn them off or sign out.',
  'ในแอปมือถือ มีการเก็บค่าเพิ่มอีกหนึ่งค่าไว้ใน session storage ได้แก่ "app:bar" เก็บชื่อ ไอคอน และลิงก์ของเมนูด้านล่างของหน้าล่าสุด เพื่อให้เมนูแสดงทันทีในหน้าถัดไป ค่านี้ไม่มีข้อมูลส่วนบุคคล และจะถูกลบเมื่อท่านปิดแอป แอปยังบันทึกไฟล์ที่ประกอบเป็นหน้าที่ท่านเปิด (สคริปต์ รูปแบบ ข้อความ แบบอักษร และไอคอน) ไว้ในเครื่องเพื่อให้เปิดครั้งถัดไปได้เร็วขึ้น ไฟล์เหล่านี้ไม่มีข้อมูลส่วนบุคคล และบน Android ท่านล้างไฟล์ได้ในหน้าบัญชีของท่าน ตัวแอปบน Android ยังจำที่อยู่ของระบบที่ท่านเลือกไว้ จนกว่าท่านจะเลือกระบบอื่น ล้างข้อมูลของแอป หรือลบแอป และระหว่างที่เปิดการแจ้งเตือน แอปจะจำรหัสของเครื่องและรายการแจ้งเตือนที่แสดงไปแล้ว จนกว่าท่านจะปิดการแจ้งเตือนหรือออกจากระบบ',
);

const DEMO = {
  title: {
    en: 'Cookie Notice — Scholaryx demonstration site',
    th: 'ประกาศเกี่ยวกับคุกกี้ — เว็บไซต์สาธิต Scholaryx',
  },
  blocks: [
    section(1),
    paragraph(
      'This Cookie Notice explains the cookies and browser storage used by this demonstration site of the Scholaryx software (the "demo site"). "We" and "us" mean the institution, organisation or person that runs it. It should be read together with the Privacy Notice of the demo site.',
      'ประกาศเกี่ยวกับคุกกี้ฉบับนี้อธิบายคุกกี้และพื้นที่จัดเก็บในเบราว์เซอร์ที่เว็บไซต์สาธิตของซอฟต์แวร์ Scholaryx แห่งนี้ ("เว็บไซต์สาธิต") ใช้ "เรา" หมายถึงสถาบัน องค์กร หรือบุคคลที่ดำเนินการเว็บไซต์สาธิต โปรดอ่านประกาศนี้ควบคู่กับประกาศความเป็นส่วนตัวของเว็บไซต์สาธิต',
    ),

    section(2),
    WHAT,

    section(3),
    paragraph(
      'The demo site sets only the following cookies. Each entry gives the name, what it is for, how long it is kept, and whether it is necessary.',
      'เว็บไซต์สาธิตตั้งค่าคุกกี้เฉพาะรายการต่อไปนี้ แต่ละรายการระบุชื่อ วัตถุประสงค์ ระยะเวลาการเก็บ และความจำเป็น',
    ),
    list(
      [
        'scx_demo_sid: keeps you signed in after you sign in with a demonstration account. Kept until you sign out, or for at most 8 hours. Strictly necessary.',
        'scx_demo_2fa: holds a two-step sign-in that is in progress. Kept for 5 minutes. Strictly necessary.',
        'scx_demo_att: a random device identifier used only by the class check-in, so that one device cannot check in several people. Kept for 180 days. Necessary for that feature, and set only when you use it.',
        'scx_lang: remembers the language that you chose. Kept for 1 year. Functional; set only when you choose a language, and it holds only a language code.',
      ],
      [
        'scx_demo_sid ใช้คงสถานะการเข้าสู่ระบบหลังท่านเข้าสู่ระบบด้วยบัญชีสาธิต เก็บไว้จนกว่าท่านจะออกจากระบบ หรือไม่เกิน 8 ชั่วโมง เป็นคุกกี้ที่จำเป็นอย่างยิ่ง',
        'scx_demo_2fa ใช้ระหว่างการเข้าสู่ระบบสองขั้นตอนที่ยังไม่เสร็จ เก็บไว้ 5 นาที เป็นคุกกี้ที่จำเป็นอย่างยิ่ง',
        'scx_demo_att รหัสอุปกรณ์แบบสุ่มที่ใช้เฉพาะการเช็กชื่อเข้าเรียน เพื่อไม่ให้อุปกรณ์เครื่องเดียวเช็กชื่อแทนหลายคน เก็บไว้ 180 วัน จำเป็นสำหรับความสามารถนั้น และตั้งค่าเฉพาะเมื่อท่านใช้ความสามารถนั้น',
        'scx_lang ใช้จำภาษาที่ท่านเลือก เก็บไว้ 1 ปี เป็นคุกกี้เพื่อการใช้งาน ตั้งค่าเฉพาะเมื่อท่านเลือกภาษา และมีเพียงรหัสภาษา',
      ],
    ),
    paragraph(
      'On a secure (HTTPS) connection, the names of all these cookies begin with "__Host-", which stops other websites from setting them. A choice that was saved earlier under the name without "__Host-" is moved to the new name when you next use the site. Except for scx_lang, these cookies cannot be read by scripts on the page. The Scholaryx software also has the cookies scx_sso (single sign-on), scx_apply (online applications for admission) and scx_notices (notifications on a phone); these features are switched off on the demo site, so these cookies are not set. The cookie scholaryx_owner is set only on the device of the person who switches the site to and from the demonstration, and is kept for 90 days.',
      'เมื่อเชื่อมต่อผ่าน HTTPS ชื่อของคุกกี้ทั้งหมดนี้จะขึ้นต้นด้วย "__Host-" ซึ่งป้องกันไม่ให้เว็บไซต์อื่นตั้งค่าคุกกี้เหล่านี้ได้ ค่าที่เคยเก็บไว้ในชื่อเดิมที่ไม่มี "__Host-" จะย้ายไปชื่อใหม่เมื่อท่านใช้งานครั้งถัดไป คุกกี้เหล่านี้ยกเว้น scx_lang ไม่สามารถอ่านได้ด้วยสคริปต์บนหน้าเว็บ ซอฟต์แวร์ Scholaryx ยังมีคุกกี้ scx_sso (การเข้าสู่ระบบแบบรวมศูนย์) scx_apply (การสมัครเข้าศึกษาออนไลน์) และ scx_notices (การแจ้งเตือนบนโทรศัพท์) แต่ความสามารถเหล่านี้ถูกปิดไว้บนเว็บไซต์สาธิต จึงไม่มีการตั้งค่าคุกกี้ดังกล่าว ส่วนคุกกี้ scholaryx_owner ตั้งค่าเฉพาะบนอุปกรณ์ของผู้ที่สลับเว็บไซต์เข้าและออกจากโหมดสาธิต และเก็บไว้ 90 วัน',
    ),

    section(4),
    paragraph(
      'After you sign in, items that you must read, such as a new edition of the privacy notice or an announcement to acknowledge, open one at a time in a pop-up window. When you close one of them or choose to read it later, the demo site keeps the reference numbers of those items in your browser\'s session storage under the name "attention:later", so that the window does not open them again while the tab stays open. This value holds no personal data and is deleted when you close the tab. The demo site does not use local storage. The online application for admission, which also uses session storage, is switched off on the demo site.',
      'หลังเข้าสู่ระบบ เรื่องที่ท่านต้องอ่าน เช่น ประกาศความเป็นส่วนตัวฉบับใหม่ หรือประกาศที่ต้องรับทราบ จะเปิดขึ้นทีละเรื่องในหน้าต่างป๊อปอัป เมื่อท่านปิดเรื่องใดหรือเลือกอ่านไว้ภายหลัง เว็บไซต์สาธิตจะเก็บเลขอ้างอิงของเรื่องเหล่านั้นไว้ใน session storage ของเบราว์เซอร์ ภายใต้ชื่อ "attention:later" เพื่อไม่ให้หน้าต่างนั้นเปิดเรื่องเดิมซ้ำขณะที่แท็บยังเปิดอยู่ ค่านี้ไม่มีข้อมูลส่วนบุคคล และจะถูกลบเมื่อท่านปิดแท็บ เว็บไซต์สาธิตไม่ใช้ local storage หน้าการสมัครเข้าศึกษาออนไลน์ซึ่งใช้ session storage เช่นกัน ถูกปิดไว้บนเว็บไซต์สาธิต',
    ),
    IN_THE_APP(),

    section(5),
    NOT_USED('The demo site', 'เว็บไซต์สาธิต'),

    section(6),
    paragraph(
      'Because these cookies are needed for the demo site to work, or are set only when you choose a language or use the class check-in, the demo site does not ask for your consent to them. You can delete or block cookies in your browser\'s settings at any time. If you block the necessary cookies, you will not be able to sign in.',
      'เนื่องจากคุกกี้เหล่านี้จำเป็นต่อการทำงานของเว็บไซต์สาธิต หรือตั้งค่าเฉพาะเมื่อท่านเลือกภาษาหรือใช้การเช็กชื่อเข้าเรียน เว็บไซต์สาธิตจึงไม่ขอความยินยอมสำหรับคุกกี้เหล่านี้ ท่านลบหรือปิดกั้นคุกกี้ได้ทุกเมื่อในการตั้งค่าของเบราว์เซอร์ หากท่านปิดกั้นคุกกี้ที่จำเป็น ท่านจะเข้าสู่ระบบไม่ได้',
    ),

    section(7),
    paragraph(
      'We update this notice whenever the cookies of the demo site change. The date at the top of this page shows when this text was put here.',
      'เราปรับปรุงประกาศนี้ทุกครั้งที่คุกกี้ของเว็บไซต์สาธิตเปลี่ยนแปลง วันที่ด้านบนของหน้านี้แสดงว่าข้อความนี้เผยแพร่เมื่อใด',
    ),

    section(8),
    paragraph(
      'For any question about this notice, contact the institution, organisation or person that runs this demo site, as the Privacy Notice explains.',
      'หากท่านมีคำถามเกี่ยวกับประกาศนี้ โปรดติดต่อสถาบัน องค์กร หรือบุคคลที่ดำเนินการเว็บไซต์สาธิตนี้ ตามที่อธิบายในประกาศความเป็นส่วนตัว',
    ),
  ],
};

const REAL = {
  title: {
    en: 'Cookie Notice',
    th: 'ประกาศเกี่ยวกับคุกกี้',
  },
  blocks: [
    section(1),
    paragraph(
      'This Cookie Notice explains the cookies and browser storage used by the University\'s Scholaryx system (the "system"). "The University", "we" and "us" mean the institution that operates the system. It should be read together with the University\'s Privacy Notice.',
      'ประกาศเกี่ยวกับคุกกี้ฉบับนี้อธิบายคุกกี้และพื้นที่จัดเก็บในเบราว์เซอร์ที่ระบบ Scholaryx ของมหาวิทยาลัย ("ระบบ") ใช้ "มหาวิทยาลัย" หรือ "เรา" หมายถึงสถาบันที่ดำเนินการระบบนี้ โปรดอ่านประกาศนี้ควบคู่กับประกาศความเป็นส่วนตัวของมหาวิทยาลัย',
    ),

    section(2),
    WHAT,

    section(3),
    paragraph(
      'The system sets only the following cookies. Each entry gives the name, what it is for, how long it is kept, and whether it is necessary. Some are set only when the feature concerned is in use.',
      'ระบบตั้งค่าคุกกี้เฉพาะรายการต่อไปนี้ แต่ละรายการระบุชื่อ วัตถุประสงค์ ระยะเวลาการเก็บ และความจำเป็น บางรายการตั้งค่าเฉพาะเมื่อมีการใช้ความสามารถที่เกี่ยวข้อง',
    ),
    list(
      [
        'scx_sid: keeps you signed in after you sign in. Kept until you sign out, or for at most the length of a sign-in session set by the University (8 hours unless the University sets another period). Strictly necessary.',
        'scx_2fa: holds a two-step sign-in that is in progress. Kept for 5 minutes. Strictly necessary.',
        'scx_sso: protects a sign-in through the University\'s single sign-on service while it is in progress. Kept for 10 minutes. Strictly necessary; set only when you sign in that way.',
        'scx_apply: keeps an applicant signed in to the online application for admission. Kept for at most 8 hours. Strictly necessary; set only when you apply online.',
        'scx_att: a random device identifier used only by the class check-in, so that one device cannot check in several people. Kept for 180 days. Necessary for that feature, and set only when you use it.',
        'scx_notices: recognises the phone on which you turned on notifications in the mobile application, so that signing out there also ends them. Kept for 180 days, or until you turn them off or sign out. Necessary for that feature, and set only when you use it.',
        'scx_lang: remembers the language that you chose. Kept for 1 year. Functional; set only when you choose a language, and it holds only a language code.',
        'scholaryx_owner: recognises the device of the person who manages the system\'s demonstration mode. Kept for 90 days. Strictly necessary; set only for that person.',
      ],
      [
        'scx_sid ใช้คงสถานะการเข้าสู่ระบบหลังท่านเข้าสู่ระบบ เก็บไว้จนกว่าท่านจะออกจากระบบ หรือไม่เกินระยะเวลาของการเข้าสู่ระบบแต่ละครั้งที่มหาวิทยาลัยกำหนด (8 ชั่วโมง เว้นแต่มหาวิทยาลัยกำหนดเป็นอย่างอื่น) เป็นคุกกี้ที่จำเป็นอย่างยิ่ง',
        'scx_2fa ใช้ระหว่างการเข้าสู่ระบบสองขั้นตอนที่ยังไม่เสร็จ เก็บไว้ 5 นาที เป็นคุกกี้ที่จำเป็นอย่างยิ่ง',
        'scx_sso ใช้ปกป้องการเข้าสู่ระบบผ่านบริการเข้าสู่ระบบแบบรวมศูนย์ของมหาวิทยาลัยระหว่างดำเนินการ เก็บไว้ 10 นาที เป็นคุกกี้ที่จำเป็นอย่างยิ่ง และตั้งค่าเฉพาะเมื่อท่านเข้าสู่ระบบด้วยวิธีนั้น',
        'scx_apply ใช้คงสถานะการเข้าสู่ระบบของผู้สมัครในการสมัครเข้าศึกษาออนไลน์ เก็บไว้ไม่เกิน 8 ชั่วโมง เป็นคุกกี้ที่จำเป็นอย่างยิ่ง และตั้งค่าเฉพาะเมื่อท่านสมัครออนไลน์',
        'scx_att รหัสอุปกรณ์แบบสุ่มที่ใช้เฉพาะการเช็กชื่อเข้าเรียน เพื่อไม่ให้อุปกรณ์เครื่องเดียวเช็กชื่อแทนหลายคน เก็บไว้ 180 วัน จำเป็นสำหรับความสามารถนั้น และตั้งค่าเฉพาะเมื่อท่านใช้ความสามารถนั้น',
        'scx_notices ใช้จดจำโทรศัพท์ที่ท่านเปิดการแจ้งเตือนในแอปพลิเคชัน เพื่อให้การออกจากระบบบนเครื่องนั้นหยุดการแจ้งเตือนด้วย เก็บไว้ 180 วัน หรือจนกว่าท่านจะปิดการแจ้งเตือนหรือออกจากระบบ จำเป็นสำหรับความสามารถนั้น และตั้งค่าเฉพาะเมื่อท่านใช้งาน',
        'scx_lang ใช้จำภาษาที่ท่านเลือก เก็บไว้ 1 ปี เป็นคุกกี้เพื่อการใช้งาน ตั้งค่าเฉพาะเมื่อท่านเลือกภาษา และมีเพียงรหัสภาษา',
        'scholaryx_owner ใช้จดจำอุปกรณ์ของผู้ดูแลโหมดสาธิตของระบบ เก็บไว้ 90 วัน เป็นคุกกี้ที่จำเป็นอย่างยิ่ง และตั้งค่าเฉพาะสำหรับบุคคลนั้น',
      ],
    ),
    paragraph(
      'On a secure (HTTPS) connection, the names of all these cookies begin with "__Host-", which stops other websites from setting them. A choice that was saved earlier under the name without "__Host-" is moved to the new name when you next use the site. Except for scx_lang, these cookies cannot be read by scripts on the page.',
      'เมื่อเชื่อมต่อผ่าน HTTPS ชื่อของคุกกี้ทั้งหมดนี้จะขึ้นต้นด้วย "__Host-" ซึ่งป้องกันไม่ให้เว็บไซต์อื่นตั้งค่าคุกกี้เหล่านี้ได้ ค่าที่เคยเก็บไว้ในชื่อเดิมที่ไม่มี "__Host-" จะย้ายไปชื่อใหม่เมื่อท่านใช้งานครั้งถัดไป คุกกี้เหล่านี้ยกเว้น scx_lang ไม่สามารถอ่านได้ด้วยสคริปต์บนหน้าเว็บ',
    ),

    section(4),
    paragraph(
      'When you start an online application for admission, the page keeps one random value in your browser\'s session storage, under a name that begins with "apply:", so that pressing the start button twice does not create two applications. After you sign in, items that you must read, such as a new edition of the privacy notice or an announcement to acknowledge, open one at a time in a pop-up window; when you close one of them or choose to read it later, the page keeps the reference numbers of those items in session storage under the name "attention:later", so that the window does not open them again while the tab stays open. These values hold no personal data and are deleted when you close the tab. The system does not use local storage.',
      'เมื่อท่านเริ่มสมัครเข้าศึกษาออนไลน์ หน้าเว็บจะเก็บค่าสุ่มหนึ่งค่าไว้ใน session storage ของเบราว์เซอร์ ภายใต้ชื่อที่ขึ้นต้นด้วย "apply:" เพื่อไม่ให้การกดปุ่มเริ่มสมัครซ้ำสร้างใบสมัครสองฉบับ หลังเข้าสู่ระบบ เรื่องที่ท่านต้องอ่าน เช่น ประกาศความเป็นส่วนตัวฉบับใหม่ หรือประกาศที่ต้องรับทราบ จะเปิดขึ้นทีละเรื่องในหน้าต่างป๊อปอัป เมื่อท่านปิดเรื่องใดหรือเลือกอ่านไว้ภายหลัง หน้าเว็บจะเก็บเลขอ้างอิงของเรื่องเหล่านั้นไว้ใน session storage ภายใต้ชื่อ "attention:later" เพื่อไม่ให้หน้าต่างนั้นเปิดเรื่องเดิมซ้ำขณะที่แท็บยังเปิดอยู่ ค่าเหล่านี้ไม่มีข้อมูลส่วนบุคคล และจะถูกลบเมื่อท่านปิดแท็บ ระบบไม่ใช้ local storage',
    ),
    IN_THE_APP(),

    section(5),
    NOT_USED('The system', 'ระบบ'),
    paragraph(
      'One exception is possible. If the University turns on the check that a visitor is a person for its public forms and for password reset, that check is loaded from the company that provides it. The company then receives your IP address and data about your browser in order to tell people from robots, and may keep a cookie of its own for a short time to do so.',
      'มีข้อยกเว้นที่อาจเกิดขึ้นได้หนึ่งกรณี หากมหาวิทยาลัยเปิดใช้การตรวจว่าผู้เยี่ยมชมเป็นคนกับแบบฟอร์มสาธารณะและการตั้งรหัสผ่านใหม่ ส่วนตรวจนี้จะโหลดจากบริษัทที่ให้บริการ บริษัทดังกล่าวจะได้รับหมายเลข IP และข้อมูลเกี่ยวกับเบราว์เซอร์ของท่านเพื่อแยกคนออกจากโปรแกรมอัตโนมัติ และอาจเก็บคุกกี้ของตนเองไว้ช่วงสั้นๆ เพื่อการนี้',
    ),

    section(6),
    paragraph(
      'Because these cookies are needed for the system to work, or are set only when you choose a language or use the feature concerned, the system does not ask for your consent to them. You can delete or block cookies in your browser\'s settings at any time. If you block the necessary cookies, you will not be able to sign in.',
      'เนื่องจากคุกกี้เหล่านี้จำเป็นต่อการทำงานของระบบ หรือตั้งค่าเฉพาะเมื่อท่านเลือกภาษาหรือใช้ความสามารถที่เกี่ยวข้อง ระบบจึงไม่ขอความยินยอมสำหรับคุกกี้เหล่านี้ ท่านลบหรือปิดกั้นคุกกี้ได้ทุกเมื่อในการตั้งค่าของเบราว์เซอร์ หากท่านปิดกั้นคุกกี้ที่จำเป็น ท่านจะเข้าสู่ระบบไม่ได้',
    ),

    section(7),
    paragraph(
      'The University updates this notice whenever the cookies of the system change. Each published edition has its own number and publication date, shown at the top of this page.',
      'มหาวิทยาลัยปรับปรุงประกาศนี้ทุกครั้งที่คุกกี้ของระบบเปลี่ยนแปลง ประกาศแต่ละฉบับที่เผยแพร่มีเลขฉบับและวันที่เผยแพร่ของตนเอง แสดงไว้ที่ด้านบนของหน้านี้',
    ),

    section(8),
    paragraph(
      'For any question about this notice, contact the University or its data protection officer using the details below.',
      'หากท่านมีคำถามเกี่ยวกับประกาศนี้ โปรดติดต่อมหาวิทยาลัยหรือเจ้าหน้าที่คุ้มครองข้อมูลส่วนบุคคลตามช่องทางด้านล่าง',
    ),
  ],
};

const cookieNotice = (mode) => (mode === 'demo' ? DEMO : REAL);

module.exports = { cookieNotice, SECTIONS };
