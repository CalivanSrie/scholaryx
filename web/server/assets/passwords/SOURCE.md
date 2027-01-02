# Common passwords

File: `common.txt` (5,897 passwords, one per line, lower case, sorted). A new password that matches one of them is
refused, together with the words and rules in `web/server/lib/common-passwords.js`.

Taken from three lists, read on 31 December 2026. Only entries of 10 or more characters are kept, because shorter
passwords are refused for their length:

- `Passwords/Common-Credentials/xato-net-10-million-passwords-1000000.txt` of
  [SecLists](https://github.com/danielmiessler/SecLists) 2026.2 (MIT): the 5,000 most used entries of 10 or more
  characters without a space. The licence text is in `LICENSE-seclists` next to this file and must stay with the list.
  The list comes from the same ten million passwords as the third one below.
- `common-passwords.txt.gz` of [Django](https://www.djangoproject.com/) 6.1.4 (BSD-3-Clause). The licence text is in
  `LICENSE-django` next to this file and must stay with the list.
- `passwords.json` of [@zxcvbn-ts/language-common](https://www.npmjs.com/package/@zxcvbn-ts/language-common) 4.2.0 (MIT).
  Its notice says about this file: "Source: Mark Burnett's ten million passwords release
  (https://medium.com/xato-security/today-i-am-releasing-ten-million-passwords-b6278bbe7495). As in the original zxcvbn
  (https://github.com/dropbox/zxcvbn#acknowledgments): Mark Burnett for releasing his 10M password corpus and for his
  2005 book, Perfect Passwords: Selection, Protection, Authentication. License: the source author states that he is
  releasing the data set to the public domain (see the source article above). No position is taken here on the legal
  effect of that dedication in every jurisdiction."

These are passwords that leaked and that many people use. Some are rude. The server never shows or fetches this list.
