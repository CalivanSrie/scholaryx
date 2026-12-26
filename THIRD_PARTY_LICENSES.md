# Third-party licenses

Scholaryx is released under the MIT License (see `LICENSE` and `NOTICE`). It ships with the third-party
material listed below. Each entry names the version the lock file or the repository holds, its license, and the
copyright line as it reads in the package's or the font's own license text.

The package entries were read from the npm registry tarball of the exact version in the lock file (its
`integrity` hash matched). Tools used only to build or test (for example `@capacitor/cli`) are not shipped and
are not listed.

## Web server (`web/package-lock.json`, production dependencies)

The only direct dependency is `pg`, the PostgreSQL driver. It is needed only with `SCX_DB_ADAPTER=postgres`.

| Package | Version | License | Copyright line | Where the license text is |
|---|---|---|---|---|
| pg | 8.23.1 | MIT | `Copyright (c) 2010 - 2021 Brian Carlson` | `LICENSE` in the package |
| pg-cloudflare | 1.4.1 | MIT | `Copyright (c) 2010 - 2021 Brian Carlson` | `LICENSE` in the package |
| pg-connection-string | 2.14.1 | MIT | `Copyright (c) 2014 Iced Development` | `LICENSE` in the package |
| pg-int8 | 1.0.1 | ISC | `Copyright © 2017, Charmander <~@charmander.me>` | `LICENSE` in the package |
| pg-pool | 3.14.0 | MIT | `Copyright (c) 2017 Brian M. Carlson` | `LICENSE` in the package |
| pg-protocol | 1.16.1 | MIT | `Copyright (c) 2010 - 2021 Brian Carlson` | `LICENSE` in the package |
| pg-types | 2.2.0 | MIT | `Copyright (c) 2014 Brian M. Carlson` | the "license" section of `README.md` in the package (the package has no separate license file) |
| pgpass | 1.0.5 | MIT | `Copyright (c) 2013-2016 Hannes Hörl` | the "License" section of `README.md` in the package (the package has no separate license file) |
| postgres-array | 2.0.0 | MIT | `Copyright (c) Ben Drucker <bvdrucker@gmail.com> (bendrucker.me)` | `license` in the package |
| postgres-bytea | 1.0.1 | MIT | `Copyright (c) Ben Drucker <bvdrucker@gmail.com> (bendrucker.me)` | `license` in the package |
| postgres-date | 1.0.7 | MIT | `Copyright (c) Ben Drucker <bvdrucker@gmail.com> (bendrucker.me)` | `license` in the package |
| postgres-interval | 1.2.0 | MIT | `Copyright (c) Ben Drucker <bvdrucker@gmail.com> (bendrucker.me)` | `license` in the package |
| split2 | 4.2.0 | ISC | `Copyright (c) 2014-2018, Matteo Collina <hello@matteocollina.com>` | `LICENSE` in the package |
| xtend | 4.0.2 | MIT | `Copyright (c) 2012-2014 Raynos.` | `LICENSE` in the package |

## Mobile app (`app/package-lock.json`, dependencies that ship in the app)

| Package | Version | License | Copyright line | Where the license text is |
|---|---|---|---|---|
| @capacitor/android | 9.2.1 | MIT | `Copyright (c) 2017-present Drifty Co.` | `LICENSE` in the package |
| @capacitor/app-launcher | 9.0.3 | MIT | `Copyright 2020-present Ionic` | `LICENSE` in the package |
| @capacitor/core | 9.2.1 | MIT | `Copyright (c) 2017-present Drifty Co.` | `LICENSE` in the package |
| @capacitor/filesystem | 9.0.0 | MIT | `Copyright (c) 2025 Ionic` | `LICENSE` in the package (iOS app only) |
| @capacitor/ios | 9.2.1 | MIT | `Copyright (c) 2017-present Drifty Co.` | `LICENSE` in the package |
| @capacitor/share | 9.0.3 | MIT | `Copyright 2020-present Ionic` | `LICENSE` in the package (iOS app only) |
| @capacitor/synapse | 1.0.4 | MIT | `Copyright (c) 2025 Ionic` | `LICENSE.md` in the package (its `package.json` says ISC; comes with `@capacitor/filesystem`) |
| tslib | 2.9.1 | 0BSD | `Copyright (c) Microsoft Corporation.` | `LICENSE.txt` in the package |

`app/android` and `app/ios` started from Capacitor's project templates (MIT, `Copyright (c) 2017-present Drifty Co.`),
and `app/android/gradle/wrapper/gradle-wrapper.jar` with the `gradlew` scripts comes from Gradle (Apache-2.0,
`Copyright © 2015 the original authors.`).

Android and iOS builds also pull libraries through Gradle and Swift Package Manager or CocoaPods when an
installer builds the app. Those libraries are not in this repository; check their licenses in the build you
publish.

## Fonts

All fonts are licensed under the SIL Open Font License, Version 1.1. The full license text sits next to the
font files and must stay with them. The repository does not record the upstream version of these font files.

| Font | Files | Copyright line | License text |
|---|---|---|---|
| IBM Plex Sans Thai | `web/public/assets/fonts/ibm-plex-sans-thai-*.woff2` (weights 400, 500, 600, 700) | `Copyright 2019 IBM Corp. All rights reserved.` | `web/public/assets/fonts/OFL-IBM-Plex-Sans-Thai.txt` |
| Plus Jakarta Sans | `web/public/assets/fonts/plus-jakarta-sans-*.woff2` (weights 700, 800) | `Copyright 2020 The Plus Jakarta Sans Project Authors (https://github.com/tokotype/PlusJakartaSans)` | `web/public/assets/fonts/OFL-Plus-Jakarta-Sans.txt` |
| Sarabun | `web/server/assets/fonts/Sarabun-Regular.ttf`, `Sarabun-Bold.ttf` (embedded in the PDFs the server writes) | `Copyright 2018 The Sarabun Project Authors (https://github.com/cadsondemak/Sarabun)` | `web/server/assets/fonts/OFL.txt` |

## Data

| Data | Source | License | Copyright line | License text |
|---|---|---|---|---|
| Thai administrative divisions (`web/data/geo/th-divisions.json`) | https://github.com/kongvut/thai-province-data, commit `07319ed40eb3440c9a1b17cc48fa223340ddce55` | MIT | `Copyright (c) 2025 Kongvut Sangkla` | `web/data/geo/LICENSE-th-province-data` |
