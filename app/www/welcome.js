// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
(function () {
  var TEXT = {
    en: {
      intro: 'Your university documents and requests, in your pocket.',
      point1: 'Ask for documents and send requests with photos from your camera',
      point2: 'Follow each request until it is signed and approved',
      point3: 'Timetable, grades and announcements in one place',
      label: 'Address of your university\'s system',
      hint: 'Your university gives you this address and your account.',
      connect: 'Continue',
      demoHint: 'No account? Look around with sample data.',
      demo: 'Try the live demo',
      licences: 'Open source licences',
      bad_address: 'Type the address of the system, such as docs.university.ac.th',
      not_scholaryx: 'This address is not a Scholaryx system. Check it with your university.',
      unreachable: 'No answer from this address. Check your internet connection and the address, then try again.'
    },
    th: {
      intro: 'เอกสารและคำร้องของมหาวิทยาลัย อยู่ในมือถือของคุณ',
      point1: 'ขอเอกสารและส่งคำร้อง แนบรูปจากกล้องได้',
      point2: 'ติดตามคำร้องทุกขั้นจนลงนามและอนุมัติ',
      point3: 'ตารางเรียน ผลการเรียน และประกาศ อยู่ที่เดียว',
      label: 'ที่อยู่ระบบของมหาวิทยาลัย',
      hint: 'มหาวิทยาลัยเป็นผู้ให้ที่อยู่นี้และบัญชีผู้ใช้',
      connect: 'ดำเนินการต่อ',
      demoHint: 'ยังไม่มีบัญชี ดูระบบด้วยข้อมูลตัวอย่างได้',
      demo: 'ทดลองใช้ระบบตัวอย่าง',
      licences: 'สัญญาอนุญาตของไลบรารี',
      bad_address: 'กรอกที่อยู่ของระบบ เช่น docs.university.ac.th',
      not_scholaryx: 'ที่อยู่นี้ไม่ใช่ระบบ Scholaryx กรุณาตรวจสอบกับมหาวิทยาลัย',
      unreachable: 'ที่อยู่นี้ไม่ตอบ กรุณาตรวจสอบอินเทอร์เน็ตและที่อยู่ แล้วลองใหม่'
    }
  };
  var lang = /^th\b/i.test(navigator.language || '') ? 'th' : 'en';
  var picked = '';
  var words = TEXT[lang];
  var cap = window.Capacitor;
  var known = ((cap && cap.PluginHeaders) || []).some(function (p) { return p && p.name === 'ScxServer'; });
  if (!known) return;

  var $ = function (id) { return document.getElementById(id); };
  var problem = $('problem');
  var buttons = [$('connect'), $('demo')];

  function speak(code) {
    lang = code;
    words = TEXT[lang];
    document.documentElement.lang = lang;
    problem.hidden = true;
    document.querySelectorAll('[data-text]').forEach(function (el) { el.textContent = words[el.getAttribute('data-text')]; });
    document.querySelectorAll('[data-lang]').forEach(function (el) { el.setAttribute('aria-pressed', String(el.getAttribute('data-lang') === lang)); });
  }

  function use(address, button) {
    problem.hidden = true;
    buttons.forEach(function (b) { b.disabled = true; });
    button.setAttribute('aria-busy', 'true');
    var asked = { address: address };
    if (picked) asked.lang = picked;
    return cap.nativePromise('ScxServer', 'use', asked).catch(function (err) {
      problem.textContent = words[err && err.code] || words.unreachable;
      problem.hidden = false;
      buttons.forEach(function (b) { b.disabled = false; });
      button.removeAttribute('aria-busy');
    });
  }

  cap.nativePromise('ScxServer', 'info', {}).then(function (info) {
    if (!info.choose) return;
    if (TEXT[info.lang]) picked = info.lang;
    speak(picked || lang);
    $('lang').addEventListener('click', function (event) {
      var code = event.target.getAttribute('data-lang');
      if (!TEXT[code]) return;
      picked = code;
      speak(code);
    });
    $('unset').hidden = true;
    $('welcome').hidden = false;
    if (info.last && info.last !== info.demo) $('address').value = info.last.replace(/^https:\/\//, '');
    $('demo-box').hidden = !info.demo;
    $('demo').addEventListener('click', function () { use(info.demo, $('demo')); });
    $('server-form').addEventListener('submit', function (event) {
      event.preventDefault();
      use($('address').value, $('connect'));
    });
  });
})();
