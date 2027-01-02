'use strict';

const fs = require('node:fs');
const path = require('node:path');

const WORDS = `
password passw0rd p@ssword pass passwd password1 mypassword letmein welcome welcome1 login admin administrator root toor
changeme default guest test testing tester qwerty qwertyuiop qwertyu qwert asdfgh asdfghjkl asdfghjk zxcvbn zxcvbnm
qazwsx qazwsxedc 1qaz2wsx 1qaz2wsx3edc zaq12wsx zaq1xsw2 1q2w3e 1q2w3e4r 1q2w3e4r5t 1q2w3e4r5t6y q1w2e3r4 q1w2e3r4t5
a1b2c3 a1b2c3d4 a1b2c3d4e5 abc abcd abcde abcdef abcdefg abcdefgh abcdefghi abcdefghij abc123 iloveyou iloveu iloveme
loveyou love lover lovers lovely loveme lovelove mylove trustno1 starwars whatever superman batman spiderman ironman
pokemon naruto sasuke sakura dragon dragonball master monkey shadow sunshine princess princesa football soccer baseball
basketball softball volleyball hockey tennis golf chelsea arsenal liverpool manutd manchester barcelona realmadrid
juventus ronaldo messi neymar jordan jordan23 michael michelle jessica ashley nicole daniel daniela danielle andrew
andrea anthony joshua jennifer amanda hannah samantha elizabeth charlie matthew robert jonathan william thomas joseph
christopher christian christina christine alexander alexandra alexis jasmine brandon melissa vanessa victoria natalie
natasha stephanie rebecca rachel sarah laura linda karen kevin justin jason james john johnny david richard steven
george edward oliver benjamin samuel nathan patrick gabriel adrian hunter taylor madison morgan bailey austin dakota
tigger tiger tigers cookie cookies cheese chicken banana orange cherry peaches peanut pepper honey sugar chocolate
icecream strawberry butterfly flower flowers rainbow purple yellow silver golden diamond crystal angel angels angela
angelica heaven forever family friends friend freedom secret summer winter spring autumn january february march april
june july august september october november december monday sunday friday birthday happy smile smiley sweet sweety
sweetie sweetheart pretty beauty beautiful babygirl babyboy baby babe darling honeybee cutie cutiepie kitty kitten
puppy doggy snoopy garfield mickey minnie tweety winnie poohbear teddybear hellokitty spongebob tinkerbell barbie
computer internet google facebook instagram twitter youtube tiktok netflix spotify samsung iphone apple android
microsoft windows hotmail gmail yahoo outlook playstation xbox nintendo minecraft fortnite roblox
killer hacker matrix ninja warrior soldier legend phoenix falcon eagle wolf lion panther cobra viper scorpion scorpio
gemini cancer virgo libra pisces aries taurus capricorn aquarius leo zodiac
school student students teacher teachers university college campus education study scholar scholarship library
classroom homework exam exams grade grades semester registrar faculty campus graduate
scholaryx arkadianhaus
thailand bangkok krungthep sawasdee sawadee sawatdee khonthai thai chiangmai chiangrai phuket pattaya korat khonkaen
udon hatyai isan siam muaythai somtam tomyum ilovethailand rakthai chaiyo sanook sabai sabaidee mairu mai
jaidee chokdee khunpa khunmae papa mama mother father brother sister grandma grandpa
iloveyou1 iloveyou2 password12 password123 admin123 root123 test123 qwerty123 abc12345 love123 welcome123
fuckyou fuckoff fucker bitch asshole shithead
mustang ferrari porsche lamborghini mercedes toyota honda nissan harley yamaha
london paris newyork tokyo america canada mexico brazil colombia portugal france germany england japan china korea
jesus christ jesus1 god godisgood blessed amen allah buddha dhamma
music guitar piano rockstar hiphop metallica nirvana eminem greenday slipknot linkinpark blink182 coldplay
1234 12345 123456 1234567 12345678 123456789 1234567890 12345678910 0123456789 01234567890 0987654321 987654321
9876543210 123123 123123123 123321 1234554321 112233 11223344 1122334455 121212 131313 123qwe 123abc 123456a
123456789a 159753 159357 147258 147258369 741852963 789456 789456123 456789 246810 135790 5201314 520520 1314520
000000 111111 222222 333333 444444 555555 666666 777777 888888 999999 696969 101010 112358 314159 31415926
`;

const LIST = path.join(__dirname, '..', 'assets', 'passwords', 'common.txt');
const COMMON_PASSWORDS = new Set(`${WORDS}\n${fs.readFileSync(LIST, 'utf8')}`.split(/\s+/).filter(Boolean));

const WALKS = [
  'qwertyuiopasdfghjklzxcvbnm',
  'qwertzuiopasdfghjklyxcvbnm',
  'azertyuiopqsdfghjklmwxcvbn',
  'abcdefghijklmnopqrstuvwxyz',
  '1234567890',
  '01234567890',
  'qazwsxedcrfvtgbyhnujmikolp',
  '1qaz2wsx3edc4rfv5tgb6yhn7ujm8ik9ol0p',
  'zaq1xsw2cde3vfr4bgt5nhy6mju7',
  '1q2w3e4r5t6y7u8i9o0p',
  'q1w2e3r4t5y6u7i8o9p0',
  'a1b2c3d4e5f6g7h8i9j0',
];

const LEET = { '@': 'a', 4: 'a', 8: 'b', 3: 'e', 6: 'g', 9: 'g', 1: 'i', '!': 'i', '|': 'i', 0: 'o', $: 's', 5: 's', 7: 't', 2: 'z', '+': 't' };
const unleet = (text) => text.replace(/[@4831!|0$572+69]/g, (c) => LEET[c] || c);

const reversed = (text) => [...text].reverse().join('');

function isWalk(text) {
  if (text.length < 4) return false;
  return WALKS.some((w) => w.includes(text) || reversed(w).includes(text));
}

function isRepeat(text) {
  for (let size = 1; size <= Math.min(5, Math.floor(text.length / 2)); size += 1) {
    if (text.length % size === 0 && text.slice(0, size).repeat(text.length / size) === text) return true;
  }
  return false;
}

function isWordTwice(text) {
  if (text.length % 2 !== 0) return false;
  const half = text.slice(0, text.length / 2);
  return half === text.slice(text.length / 2) && COMMON_PASSWORDS.has(half);
}

function weakCore(text) {
  if (!text) return false;
  return COMMON_PASSWORDS.has(text) || isWalk(text) || isRepeat(text) || isWordTwice(text);
}

function isCommonPassword(password) {
  const lower = String(password).toLowerCase().normalize('NFKC');
  const squeeze = (text) => text.replace(/[\s._-]+/g, '');
  const core = lower.replace(/^[\d\s]+/, '').replace(/[\d\s!@#$%^&*()_+=.,;:?~`'"<>/\\|[\]{}-]+$/, '').trim();
  const digits = lower.replace(/\D/g, '');
  if (core.length <= 3 && digits.length >= 6 && weakCore(digits)) return true;
  const candidates = [lower, squeeze(lower), core, squeeze(core)];
  return [...candidates, ...candidates.map(unleet)].some(weakCore);
}

module.exports = { isCommonPassword, COMMON_PASSWORDS };
