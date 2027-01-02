# Scholaryx — mobile app

Apart from a first page to choose a server, a page for when there is no connection and a page with the licences of its
libraries, this app has **no screens of its own**. It opens the Scholaryx web pages (`../web`) inside a native shell built with [Capacitor](https://capacitorjs.com) 9.2.1.
Fix or restyle a screen once in the web project, and the app shows the change on next launch.

```
app/
  capacitor.config.json   where the app looks for the web server (server.url)
  www/index.html          the first page of an app that lets people choose their server (welcome.js, welcome.css);
                          otherwise shown only if server.url is missing
  www/login/index.html    the same; iOS needs it to start at /login
  www/offline.html        shown when the server cannot be reached; every sync packs it, with its styles, picture and
                          scripts, into www/offline-page.html, because the app can load only that one file then.
                          On Android the small line under the button names the cause (ERR_… or HTTP 5xx); a page the
                          server answers with 4xx is shown as it is (ShellWebViewClient.java). It also asks for an
                          update when the web view of the phone is older than android.minWebViewVersion
  www/bars.js             keeps the clock of the phone readable on the pages inside the app
  www/licenses.html       the libraries inside the app and their license texts (licenses.css); made by a script
  android/                the Android project (Android 8 and later)
  ios/                    the iOS project (iOS 16 and later)
  scripts/server-address.js  writes www/server-address.js from server.url before every sync, for the offline page
  scripts/identity.js     writes the app's name, id and version into android/ and ios/ before every sync
  scripts/release-check.js  stops a release build that is not https
  scripts/release-android.js  builds the signed Android app from the settings in the private folder
  scripts/app-licenses.js  writes www/licenses.html and the list in ../THIRD_PARTY_LICENSES.md; run it by hand after a
                          library changed
```

**Older phones:** Android shows the pages with Android System WebView (Android 8 and 9: Google Chrome), which the Play
Store keeps up to date. It must be version 113 or later, the oldest one the pages were tried in; with an older one the
app asks for an update instead of opening the system. Up to version 139 the pages stay between the bars of the phone
instead of lying behind them, and Android 8 and 9 never get a later one.

**Tried so far:** the Android app, as a test and as a release build, on an Android 17 emulator; the test build also on a
foldable phone with Android 17, on Android 14 with a web view of version 113, and on Android 8, where the emulator has a
Chrome that is too old for the pages, so only the app itself was tried. On a real Android phone
with a real https address (December 2026): signing in with the keyboard and with a fingerprint, saving a PDF, opening the
print window, attaching a file and a photo from the camera, and changing the server. On the same phone with a test server:
Google sign-in through the phone's browser (with a stand-in for Google), a notification that came by itself after 15
minutes, and a date handed to Google Calendar. With the screen reader TalkBack on the emulator: signing in, the front
page, the timetable and a request form. The iOS project has not been built or run yet: that needs a Mac.

## The app shows only the internal system

The app opens on the sign-in page (`server.appStartPath: "/login"`) and shows only what people use inside the
university: requests and documents, their status, signing, timetables, the back office and the profile. It has
no front page, no university or faculty websites (`/edu/...`), no contact pages, no admission apply pages
(`/apply/...`) and no site editor.

- The app adds `ScholaryxApp/1` to its User-Agent (`appendUserAgent`), and its pages send `X-Scholaryx-App: 1`
  with every call. The server (`web/server/lib/app-client.js`) sends such requests for a public page to
  `/login`, or to the person's own start page once signed in. Keep `appendUserAgent` as it is.
- Inside the app the logo and "home" lead to the person's start page, menus leave out the public pages, and a
  link to the university pages or another site opens in the phone's browser (the `@capacitor/app-launcher`
  plugin; run `npm ci` and `npm run sync` after updating).
- A web browser on a phone is not the app: it still sees every page.

## Try it on an Android emulator

1. Start the web server: `npm start` in the `web/` folder (port 3000).
2. Here: `npm ci` (exactly the versions in `package-lock.json`), then `npm run sync:android`.
3. `npm run android` opens Android Studio. Press Run. Without Android Studio: `gradlew assembleDebug` in `android/`
   (Java 21 or later and the Android SDK).

`10.0.2.2` is how the Android emulator reaches your computer's `localhost`.
For a real phone on the same Wi-Fi, start the web with `HOST=0.0.0.0` and set
`server.url` to your computer's address, for example `http://192.168.1.20:3000`.

- **Android 17 asks for "nearby devices":** an app may reach an address inside your own network only with that
  permission. The test build asks for it. A release build does not, because a public address needs none. If the server
  has only a private address, copy the `ACCESS_LOCAL_NETWORK` line from `android/app/src/debug/AndroidManifest.xml` to
  `android/app/src/main/AndroidManifest.xml`. Without it the app stays blank.
- **Windows, with letters other than English in the folder's path:** the build stops with "Your project path contains
  non-ASCII characters". Move the project, or add `-Pandroid.overridePathCheck=true` to the `gradlew` command.

iOS needs a Mac with Xcode: `npm ci`, `npm run sync:ios`, `npm run ios`. On Windows `npm run sync` stops at iOS, because
it makes links that Windows does not allow; use `npm run sync:android` there.

## Files, printing and the back key

The web view of an app does not download files or print by itself. `web/public/js/core/app-files.js` passes both on:

| | Android (`ShellPlugin.java`) | iOS |
|---|---|---|
| Download a document | the phone's "Save as" window | the share window (Save to Files, Print, other apps), with `@capacitor/filesystem` and `@capacitor/share` |
| Add to my calendar | the calendar app of the phone opens the file (`CalendarApps.java`; other apps that read such files are not offered). Without one, the app says so and offers the "Save as" window. The app asks for no calendar permission | the share window |
| Print a page | the phone's print window, which can also save a PDF | the print buttons are hidden; print a downloaded PDF from the share window |
| Back | the back key or gesture goes back a page; on the first page it puts the app away | swipe from the left edge |

The app asks for no access to the files on the phone. Its data is left out of Android's cloud backup.

## Files kept on the phone

The app itself is small (about 1.7 MB) because the pages come from the server. The phone keeps the scripts, styles,
texts, fonts and icons of the pages this person opens; nothing is downloaded ahead. Their addresses carry a version, so
the phone does not ask about them again, and an update of the server is used at once. Personal data and documents are
never kept this way.

- Android clears the saved files by itself when the app was updated or they pass 100 MB (`AppCache.java`).
- "Clear files saved in the app" on the account page does it at any time; the person stays signed in. iOS has no such
  button yet; the system clears the files when it needs room.

## Notifications on the phone (Android)

People turn them on themselves: account page → "Notifications on this phone". Only then does the phone ask for permission.

- The app asks your server for new notices about every 15 minutes (`NoticeWorker.java`). Android may wait longer to save
  the battery. No Firebase project and no other company's service is needed.
- The phone holds a key of its own that can only read new notices. It is not a sign-in and does not keep one alive, so
  staff are still signed out after a while without use. The server keeps only a hash of the key.
- Signing out on that phone, another person signing in on it, a new password, "sign out on all other devices" and
  switching the account off all end the key. The account page lists the phones and can turn each one off.
- On the lock screen the text stays hidden unless the phone is set to show everything.
- The accounts of a demo site are shared, so the switch is not shown there.
- Notices have appeared on the emulator, about 15 minutes apart. On a real phone the app asked the server on time, but a
  notice on its screen, the sound and the vibration have not been seen or tried yet.

## University sign-in (Microsoft, Google, your own sign-in server)

The web view only opens the address in `server.url`. Any other address opens in the phone's browser, and a
sign-in that finishes there signs the person in to the browser, not to the app. `server.allowNavigation`
lists the other addresses the sign-in passes through, so it stays inside the app:

```json
"allowNavigation": ["login.microsoftonline.com"]
```

- **Microsoft 365 / Entra ID:** `login.microsoftonline.com` is already listed. If your university's Microsoft
  sign-in hands over to its own sign-in page (AD FS or another federation server), add that host too.
- **Your own sign-in server** (Admin → University sign-in → "Another system (OpenID Connect)", the Issuer URL): add its host name
  only, without `https://` or a path. For `https://sso.your-university.ac.th/realms/staff` add
  `"sso.your-university.ac.th"`. Then run `npm run sync` and build the app again.
- List exact host names. Never add `"*"` or a wildcard for a whole domain such as `"*.ac.th"`: every page
  under it could then take the place of Scholaryx inside the app.
- `server.url` must be the same address as the site's public address (`SCX_PUBLIC_URL` on the server), because
  the sign-in returns to that address.
- **Google:** Google refuses sign-in inside an app's web view (error `disallowed_useragent`), so
  `accounts.google.com` is not listed: adding it would only show that error inside the app. The Android app opens
  the phone's browser instead. The person picks the account there and presses "Go back to the app"
  (`SignInPlugin.java`). Set `SCX_ANDROID_APP` on the server as in the next part; without it, and in an app older than
  1.3.0, there is no button. At Google nothing changes: the website's settings are used. The browser itself is not
  signed in. It gets a code that works once and for two minutes, and only the app that started can use it.
  Tried on the emulator with a stand-in for Google, also with the app closed by Android in between; **not yet with a
  real Google account**. On an iPhone there is no button yet.

Capacitor's documentation says `server.url` and `allowNavigation` are not meant for a store release; see
"Going live" below.

## Fingerprint or face sign-in inside the app

Android lets an app use the passkeys of a site only when the site names the app and the key that signs it. Until both
sides are set up the app shows no fingerprint button, and people sign in with a password.

**Android**

1. Build the app with `npm run release:android` (see "Going live"). At the end it prints a line such as
   `SCX_ANDROID_APP=th.ac.youruniversity.docs AB:CD:…`.
2. Put that line in the `.env` of the web server, next to `SCX_PUBLIC_URL`, and restart it. The server then answers
   `https://your-address/.well-known/assetlinks.json`, accepts passkeys from this app and shows the button in it.
3. A firewall or CDN in front must let Google read that file. Check it with
   `https://digitalassetlinks.googleapis.com/v1/statements:list?source.web.site=https://your-address&relation=delegate_permission/common.get_login_creds`.
4. An app installed from Google Play is signed with Google's key: add that key's fingerprint (Play Console → App
   signing) after a comma.

A whole sign-in with a fingerprint has been tried on a real phone and a real address. A phone where no place to keep
passkeys has been chosen offers only "use another device": choose one first in the phone's settings (Passwords, passkeys
& accounts).

**iOS** is not done yet: it needs the Associated Domains capability (`webcredentials:your-domain`) and
`/.well-known/apple-app-site-association` on the web server, with the team id of an Apple Developer account.

## Choosing photos inside the app

Students attach photos and set a profile picture with the normal file picker. The web page converts each
photo to WebP before sending, so nothing extra is needed in the app for that.

- **iOS:** the reasons shown to the student, in Thai and English, are in `ios/App/App/Info.plist`
  (`NSCameraUsageDescription` and `NSPhotoLibraryUsageDescription`). Without them the picker cannot open the camera or
  photos.
- **Android:** where a picture can be attached, the app asks "Take a photo" or "Files and photos on this phone"
  (`web/public/js/core/app-photo.js`). The camera permission and the `<queries>` entry in `AndroidManifest.xml` are for
  that; a phone without a camera can still install the app and goes straight to the files. Originals taken by the camera
  stay in the app's own folder until the next start, at least an hour (`AppCache.java`). Signing out, changing the
  server and clearing the saved files remove them at once, together with the last calendar file.
- **Moving to a new phone:** Android copies nothing of the app, so people sign in again there
  (`res/xml/data_extraction_rules.xml`).

## Licences inside the app

The `.apk` holds libraries that Gradle adds, and their licenses ask that the text goes along with them.
`www/licenses.html` has the list and the full texts. The first page of an app that lets people choose their server links to
it ("Open source licences"). An app for one university carries the same page, but nothing in it links there yet.

Make the page and the list in `THIRD_PARTY_LICENSES.md` again when a version in `package.json` or
`android/variables.gradle` changes:

1. Run `npm ci` and build the app once, so that Gradle has downloaded the libraries.
2. In `android/`: `gradlew :app:dependencies --configuration releaseRuntimeClasspath --console=plain > libraries.txt`
3. Here, with `ANDROID_HOME` set: `npm run licenses -- android/libraries.txt`. Then delete `libraries.txt`.

The script copies the texts from the libraries themselves and stops when one has a license it does not know. A normal
build does not run it. `npm run check` in `web/` says when the versions no longer match.

## Going live

**Android in one step:** make a folder `mobile-app` in the private folder with a file `app.json`:

```json
{ "url": "https://docs.your-university.ac.th", "appId": "th.ac.youruniversity.docs", "appName": "Docs" }
```

Then run `npm run release:android` with `JAVA_HOME` (Java 21 or later) and `ANDROID_HOME` set. It checks the settings,
makes a signing key on the first run (`signing.p12` with its password in `signing.properties`), and puts the signed
`.apk`, and an `.aab` for Google Play, in the same folder. `docs/APP-STORES.md` has what the stores ask for. Nothing in
the repository changes. **Keep a copy of both signing files somewhere else:** without them the app can never be updated
again.

**One app for any university (Android):** add `"choose": true` to `app.json`. The app then starts with a page of its own
where people type the address of their university's system or open the demo, which is the address in `url`. It connects
only to an address that answers `/.well-known/scholaryx.json` as Scholaryx does, over https, and remembers it. "Change
server" is on the sign-in page and on the page shown without a connection. Without `choose` the app opens `url` only.
Fingerprint sign-in works on the servers that list this app in `SCX_ANDROID_APP`.

**A number of your own:** add `"version": "1.1.4"` to `app.json`. A phone installs an update only when its number is higher
than that of the app it has. Without it the app has the number in `package.json`.

The notes below are for doing it by hand, and for iOS:

- Set `server.url` to your institution's **https** address (no path) and set `"cleartext": false`.
- Change `appId` (for example `th.ac.youruniversity.scholaryx`) and `appName` in `capacitor.config.json`. Every sync
  writes both into `android/` and `ios/`, so change them there and not in Android Studio or Xcode. The Java package
  `org.scholaryx.app` stays as it is; nobody sees it.
- The version comes from `version` in `package.json`: `1.4.2` becomes version code 10402. The stores take a build only
  when its number is higher than the last one, so raise the version for every upload.
- Sign the app with your institution's own key and keep that key out of the repository.
- Build for release only after `npm run release`. It checks `capacitor.config.json` first and stops, saying
  why, when the address is not https, `cleartext` is not `false`, `allowNavigation` has a wildcard, or the app
  would not start at `/login` or name itself to the server; then it runs `cap sync`. `npm run release:check`
  only checks. The Android emulator address `http://10.0.2.2:3000` is for `npm run sync` during development. Run it on
  a Mac; on Windows use `npm run release:check` and then `npm run sync:android`.
- Replace the icons and start pictures with your own: `android/app/src/main/res/mipmap-*` and
  `ios/App/App/Assets.xcassets`.
- App stores can reject apps that only wrap a website (Apple guideline 4.2).
  Native features such as face or fingerprint sign-in through a Capacitor plugin
  help, but check the current store rules before submitting.
- Capacitor's own documentation marks `server.url` as meant for development. For a store
  release, also consider shipping a copy of the web pages inside the app. Check the
  trade-offs for your institution first.
