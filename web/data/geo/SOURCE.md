# Thai administrative divisions

File: `th-divisions.json` (provinces, districts, subdistricts with Thai and English names and postcodes).

- Source: https://github.com/kongvut/thai-province-data (`api/latest/province.json`, `district.json`, `sub_district.json`)
- Version: commit `07319ed40eb3440c9a1b17cc48fa223340ddce55`, 28 October 2026
- Licence: MIT, Copyright (c) 2025 Kongvut Sangkla. The licence text is in `LICENSE-th-province-data` next to this file and must stay with the data.
- Attribution: Thai administrative division data from kongvut/thai-province-data (MIT).

The upstream project compiles the official division codes and postcodes of Thailand. Rows marked deleted upstream are left out; names are kept without the prefixes (จังหวัด, อำเภอ, เขต, ตำบล, แขวง); coordinates and timestamps are dropped.

Format: `{ version, provinces: [[id, th, en]], districts: [[id, th, en, provinceId]], subdistricts: [[id, th, en, districtId, [postcode, ...]]] }`.

Counts: 77 provinces, 930 districts, 7,436 subdistricts. Every district points to an existing province and every subdistrict to an existing district (`scripts/checks/geo.js`).

To update: download the three files into an empty folder outside the repository, rebuild the file with a parser that only reads them as JSON, run `npm run check`, and update the version above. The server never fetches this data at run time.
