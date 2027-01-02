# Third-party licenses

Scholaryx is released under the MIT License (see `LICENSE` and `NOTICE`). It ships with the third-party
material listed below. Each entry names the version the lock file or the repository holds, its license, and the
copyright line as it reads in the package's or the font's own license text.

The npm package entries were read from the npm registry tarball of the exact version in the lock file (its
`integrity` hash matched). The libraries inside the Android app were read from the files Gradle downloaded. Tools
used only to build or test (for example `@capacitor/cli`) are not shipped and are not listed.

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

### Libraries inside the Android app

The Android app (`.apk`) also holds these 99 packages, which Gradle adds when the app is built. They are not in this
repository. The versions come from `app/android/variables.gradle` and from what those libraries need themselves, so
whoever builds the same source gets the same set. Some names only lead to another package of the same row (for example
`annotation` to `annotation-jvm`). The app carries the list and the full license texts in `app/www/licenses.html`.

| Maven group | Packages | Version | License | Owner or developer named in the POM | Where the license is |
|---|---|---|---|---|---|
| androidx.activity | activity, activity-ktx | 1.13.0 | Apache-2.0 | The Android Open Source Project | `LICENSE.txt` in each package |
| androidx.annotation | annotation, annotation-jvm | 1.10.0 | Apache-2.0 | The Android Open Source Project | `LICENSE.txt` in each package |
| androidx.annotation | annotation-experimental | 1.4.1 | Apache-2.0 | The Android Open Source Project | named in the POM |
| androidx.appcompat | appcompat, appcompat-resources | 1.8.0 | Apache-2.0 | The Android Open Source Project | `LICENSE.txt` in each package |
| androidx.arch.core | core-common, core-runtime | 2.2.0 | Apache-2.0 | The Android Open Source Project | named in the POM |
| androidx.biometric | biometric | 1.1.0 | Apache-2.0 | The Android Open Source Project | named in the POM |
| androidx.collection | collection, collection-jvm | 1.6.0 | Apache-2.0 | The Android Open Source Project | `LICENSE.txt` in each package |
| androidx.compose.runtime | runtime-annotation, runtime-annotation-android | 1.9.0 | Apache-2.0 | The Android Open Source Project | `LICENSE.txt` in each package |
| androidx.concurrent | concurrent-futures, concurrent-futures-ktx | 1.1.0 | Apache-2.0 | The Android Open Source Project | named in the POM |
| androidx.coordinatorlayout | coordinatorlayout | 1.3.0 | Apache-2.0 | The Android Open Source Project | `LICENSE.txt` in each package |
| androidx.core | core, core-ktx | 1.19.1 | Apache-2.0 | The Android Open Source Project | `LICENSE.txt` in each package |
| androidx.core | core-splashscreen | 1.2.0 | Apache-2.0 | The Android Open Source Project | `LICENSE.txt` in each package |
| androidx.core | core-viewtree | 1.0.0 | Apache-2.0 | The Android Open Source Project | `LICENSE.txt` in each package |
| androidx.credentials | credentials, credentials-play-services-auth | 1.6.0 | Apache-2.0 | The Android Open Source Project | `LICENSE.txt` in each package |
| androidx.cursoradapter | cursoradapter | 1.0.0 | Apache-2.0 | The Android Open Source Project | named in the POM |
| androidx.customview | customview | 1.0.0 | Apache-2.0 | The Android Open Source Project | named in the POM |
| androidx.drawerlayout | drawerlayout | 1.0.0 | Apache-2.0 | The Android Open Source Project | named in the POM |
| androidx.emoji2 | emoji2, emoji2-views-helper | 1.3.0 | Apache-2.0 | The Android Open Source Project | named in the POM |
| androidx.fragment | fragment | 1.9.1 | Apache-2.0 | The Android Open Source Project | `LICENSE.txt` in each package |
| androidx.interpolator | interpolator | 1.0.0 | Apache-2.0 | The Android Open Source Project | named in the POM |
| androidx.lifecycle | lifecycle-common, lifecycle-common-jvm, lifecycle-livedata, lifecycle-livedata-core, lifecycle-livedata-core-ktx, lifecycle-process, lifecycle-runtime, lifecycle-runtime-android, lifecycle-runtime-ktx, lifecycle-runtime-ktx-android, lifecycle-service, lifecycle-viewmodel, lifecycle-viewmodel-android, lifecycle-viewmodel-ktx, lifecycle-viewmodel-savedstate, lifecycle-viewmodel-savedstate-android | 2.10.0 | Apache-2.0 | The Android Open Source Project | `LICENSE.txt` in each package |
| androidx.loader | loader | 1.1.0 | Apache-2.0 | The Android Open Source Project | named in the POM |
| androidx.navigationevent | navigationevent, navigationevent-android | 1.0.0 | Apache-2.0 | The Android Open Source Project | `LICENSE.txt` in each package |
| androidx.profileinstaller | profileinstaller | 1.4.0 | Apache-2.0 | The Android Open Source Project | `LICENSE.txt` in each package |
| androidx.resourceinspection | resourceinspection-annotation | 1.0.1 | Apache-2.0 | The Android Open Source Project | named in the POM |
| androidx.room | room-common, room-common-jvm, room-runtime, room-runtime-android | 2.7.0 | Apache-2.0 | The Android Open Source Project | `LICENSE.txt` in each package |
| androidx.savedstate | savedstate, savedstate-android, savedstate-ktx | 1.4.0 | Apache-2.0 | The Android Open Source Project | `LICENSE.txt` in each package |
| androidx.sqlite | sqlite, sqlite-android, sqlite-framework, sqlite-framework-android | 2.5.0 | Apache-2.0 | The Android Open Source Project | `LICENSE.txt` in each package |
| androidx.startup | startup-runtime | 1.1.1 | Apache-2.0 | The Android Open Source Project | named in the POM |
| androidx.tracing | tracing, tracing-android, tracing-ktx | 2.0.0 | Apache-2.0 | The Android Open Source Project | `LICENSE.txt` in each package |
| androidx.vectordrawable | vectordrawable, vectordrawable-animated | 1.1.0 | Apache-2.0 | The Android Open Source Project | named in the POM |
| androidx.versionedparcelable | versionedparcelable | 1.1.1 | Apache-2.0 | The Android Open Source Project | named in the POM |
| androidx.viewpager | viewpager | 1.0.0 | Apache-2.0 | The Android Open Source Project | named in the POM |
| androidx.webkit | webkit | 1.17.1 | Apache-2.0 | The Android Open Source Project | `LICENSE.txt` in each package |
| androidx.window | window, window-core, window-core-android, window-java | 1.5.1 | Apache-2.0 | The Android Open Source Project | `LICENSE.txt` in each package |
| androidx.work | work-runtime | 2.12.0 | Apache-2.0 | The Android Open Source Project | `LICENSE.txt` in each package |
| com.google.android.gms | play-services-auth | 21.1.1 | Android Software Development Kit License | none named; a library of Google | named in the POM; `third_party_licenses.txt` in each package holds the licenses of the parts inside it |
| com.google.android.gms | play-services-auth-api-phone | 18.0.2 | Android Software Development Kit License | none named; a library of Google | named in the POM; `third_party_licenses.txt` in each package holds the licenses of the parts inside it |
| com.google.android.gms | play-services-auth-base | 18.0.10 | Android Software Development Kit License | none named; a library of Google | named in the POM; `third_party_licenses.txt` in each package holds the licenses of the parts inside it |
| com.google.android.gms | play-services-auth-blockstore | 16.4.0 | Android Software Development Kit License | none named; a library of Google | named in the POM; `third_party_licenses.txt` in each package holds the licenses of the parts inside it |
| com.google.android.gms | play-services-base, play-services-basement | 18.5.0 | Android Software Development Kit License | none named; a library of Google | named in the POM; `third_party_licenses.txt` in each package holds the licenses of the parts inside it |
| com.google.android.gms | play-services-fido | 21.0.0 | Android Software Development Kit License | none named; a library of Google | named in the POM; `third_party_licenses.txt` in each package holds the licenses of the parts inside it |
| com.google.android.gms | play-services-identity-credentials | 16.0.0-alpha08 | Android Software Development Kit License | none named; a library of Google | named in the POM; `third_party_licenses.txt` in each package holds the licenses of the parts inside it |
| com.google.android.gms | play-services-tasks | 18.2.0 | Android Software Development Kit License | none named; a library of Google | named in the POM; `third_party_licenses.txt` in each package holds the licenses of the parts inside it |
| com.google.android.libraries.identity.googleid | googleid | 1.1.0 | Android Software Development Kit License | none named; a library of Google | named in the POM; `third_party_licenses.txt` in each package holds the licenses of the parts inside it |
| com.google.guava | listenablefuture | 1.0 | Apache-2.0 | Google | named in the POM |
| org.jetbrains | annotations | 23.0.0 | Apache-2.0 | JetBrains | named in the POM |
| org.jetbrains.kotlin | kotlin-stdlib | 2.2.10 | Apache-2.0 | JetBrains | named in the POM |
| org.jetbrains.kotlin | kotlin-stdlib-jdk7 | 1.9.0 | Apache-2.0 | JetBrains | named in the POM |
| org.jetbrains.kotlin | kotlin-stdlib-jdk8 | 1.8.0 | Apache-2.0 | JetBrains | named in the POM |
| org.jetbrains.kotlinx | kotlinx-coroutines-android, kotlinx-coroutines-bom, kotlinx-coroutines-core, kotlinx-coroutines-core-jvm | 1.9.0 | Apache-2.0 | JetBrains | named in the POM |
| org.jetbrains.kotlinx | kotlinx-serialization-bom, kotlinx-serialization-core, kotlinx-serialization-core-jvm | 1.7.3 | Apache-2.0 | JetBrains | named in the POM |
| org.jspecify | jspecify | 1.0.0 | Apache-2.0 | Kevin Bourrillion | named in the POM |

Some source files of `@capacitor/android` come from other projects: The Chromium Authors (BSD), The Android Open Source
Project and Google Inc. (Apache-2.0), and Ivan Pusic (MIT). Their notices are in `app/www/licenses.html` too.

This list and `app/www/licenses.html` are made by `app/scripts/app-licenses.js`; make them again after a library changes
(see `app/README.md`). The iOS project has not been built yet: check the libraries that Swift Package Manager or CocoaPods
adds in the build you publish.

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
| Common passwords (part of `web/server/assets/passwords/common.txt`) | Django 6.1.4, `common-passwords.txt.gz` | BSD-3-Clause | `Copyright (c) Django Software Foundation and individual contributors.` | `web/server/assets/passwords/LICENSE-django` |
| Common passwords (part of the same file) | `@zxcvbn-ts/language-common` 4.2.0, `passwords.json` | MIT for the package; its notice calls the data public domain | none in the package | its notice is quoted in `web/server/assets/passwords/SOURCE.md` |
