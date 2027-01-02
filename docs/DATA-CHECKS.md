# Data rules

What the server accepts in the fields people fill in, which fields must agree with each other, and how much one person or
the whole site may do. The server checks all of it; what a page checks before that is only a help while typing.

It is written for the documentation items V2.1.1 to V2.1.3 of OWASP ASVS 5.0. The project wrote it about itself: nobody
outside has confirmed it. An automated check compares the numbers and patterns here with the code.

## 1. What a value looks like

Text is brought to one form (Unicode NFC) and spaces at its ends are cut. Hidden characters are refused in names. A value that does not fit is
refused with the name of its field (`400 invalid_fields`), never changed into something else without a word.

| Value | Rule | Example |
|---|---|---|
| Student or staff number | 3 to 32 letters, digits and hyphens: `^[A-Za-z0-9-]{3,32}$` | `64000001` |
| Email of an account | At most 254 characters, one `@`, a dot in the part after it, no spaces; kept in small letters, one account for each | `name@example.ac.th` |
| Name of a person | 1 to 120 characters | |
| Phone in a student record | With the country code, checked against the length used in that country. A Thai number may start with 0 and is kept as `+66…` | `+66812345678` |
| Date | `YYYY-MM-DD`, a real day of the calendar, from 1900 on. A birth date is not in the future | `2027-01-01` |
| Time | `HH:MM`, 24 hours | `09:30` |
| Term | Year and code: `^[0-9]{4}-[a-z0-9]{1,8}$` | `2570-1` |
| Course code | 2 to 20 capitals, digits and hyphens: `^[A-Z0-9][A-Z0-9-]{1,19}$` | `CS101` |
| Section | 1 to 10 letters, digits and hyphens: `^[A-Za-z0-9-]{1,10}$` | `01` |
| Credits | 0 to 99, at most one decimal; a pattern such as `3(3-0-6)` | `3` |
| Money | At most two decimals, kept in whole satang, never below 0 and at most 999,999,999.99. Corrections are lines of their own | `1500.50` |
| Address in Thailand | Province, district and subdistrict from the built-in list; a postcode of five digits | `10300` |
| Picture or document | By its content, see [Uploaded files](../SECURITY.md#3-uploaded-files) | |

Dates and times belong to the time zone of the institution (`Asia/Bangkok` unless it is changed). The database keeps moments
in UTC.

## 2. Values that must agree

| What | Rule | Otherwise |
|---|---|---|
| First and last day | The last day is not before the first: terms, calendar events, bookings, leave, scholarships, internships | `before_start` or `invalid` |
| Start and end time of a class, exam or event | The end is after the start, on the same day | `invalid` |
| Credits and their pattern | The number before the bracket is the number of credits | `credits_differ` |
| Prerequisites of a course | They exist, the course is not its own, and they do not lead back to it | `unknown`, `self`, `cycle` |
| Section | Its course and its term exist, and the term is not closed | `unknown`, `term_closed` |
| Unit | It is in the organisation chart, and the person has the right there | `unknown`, or refused |
| Enrolment | One section of a course in a term; class times do not overlap; prerequisites passed; within the credit limit and the seats | Refused, or an exception that a named person approves |
| Grade and its scale | The letter is in the scale of the sheet; the weights of a sheet add up to 100 | Refused |
| Invoice and its lines | The total is worked out by the server from the lines, never taken from the browser | A sent total is not read |
| Payment | More than 0. The site has one currency, and it is locked after the first invoice | `amount`, `currency_locked` |
| Province, district, subdistrict | Each lies in the one above it | `invalid` |
| Warning and limit of absences | The warning is not above the limit | `above_limit` |

A step that depends on an earlier one looks at the state in the database again at the moment it is saved, not at what the page showed.

## 3. How much is allowed

Limits marked with * can be changed in the back office or in `app.json` of the private folder.

### For one person

| What | Limit |
|---|---|
| Calls | 300 a minute* |
| Uploads | 60 in 10 minutes*; 200 MB in 24 hours for requests (`SCX_UPLOAD_QUOTA_MB`, `SCX_UPLOAD_QUOTA_HOURS`) |
| Files kept in all places together | 5 GB and 5,000 files (`SCX_UPLOAD_TOTAL_MB`, `SCX_UPLOAD_TOTAL_FILES`) |
| Downloads | 300 in 10 minutes* |
| Files of a request | 5 of the student and 5 of the university |
| Messages in one request | 200, each up to 2,000 characters |
| Registration sent for approval or confirmed | 10 an hour |
| Changes to a student record | 30 an hour |
| Leave and assistance requests | 30 changes an hour each |
| Bookings under way | 10*, a loan of 14 days* at most |
| Grade appeals | 10 an hour |
| Transcripts and exam timetables as PDF | 10 an hour each |
| Class lists sent to a file | 10 an hour |
| Announcements | 20 a day* |
| Passkeys; devices signed in; phones with notices | 10 of each |
| Calendar links | 3* |

### For one address, without signing in

| What | Limit |
|---|---|
| Calls | 600 a minute* |
| Sign-in tries | 100 in 15 minutes*, and the limits of each account |
| "Forgot password" | 10 an hour* |
| Messages from the contact pages | 5 in 10 minutes* |
| Checking a document | 30 a minute, 500 a day |

### For the whole site

| What | Limit |
|---|---|
| Rows in one import | 20,000, fewer for some kinds |
| Seats of a section, places of an activity | As set there; the last one is given away once, also when two people press at the same moment |
| Heavy work | See [Work that takes time or memory](SECURITY-DESIGN.md#4-work-that-takes-time-or-memory) |

Limits by minute and hour are counted by each server process; sign-in tries are counted together when the database is PostgreSQL.
