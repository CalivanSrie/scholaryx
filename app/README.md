# Scholaryx — mobile app

This app has **no screens of its own**. It opens the Scholaryx web pages
(`../web`) inside a native shell built with [Capacitor](https://capacitorjs.com) 9.2.0.
Fix or restyle a screen once in the web project, and the app shows the change on next launch.

```
app/
  capacitor.config.json   where the app looks for the web server (server.url)
  www/index.html          shown only if server.url is missing
  www/login/index.html    the same; iOS needs it to start at /login
  www/offline.html        shown when the server cannot be reached
  scripts/server-address.js  writes www/server-address.js from server.url before every sync, for the offline page
  scripts/release-check.js  stops a release build that is not https
```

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
2. Here: `npm ci` (exactly the versions in `package-lock.json`), then `npm run add:android` (first time only), then `npm run sync`.
3. `npm run android` opens Android Studio. Press Run.

`10.0.2.2` is how the Android emulator reaches your computer's `localhost`.
For a real phone on the same Wi-Fi, start the web with `HOST=0.0.0.0` and set
`server.url` to your computer's address, for example `http://192.168.1.20:3000`.

iOS needs a Mac with Xcode: `npm run add:ios`, `npm run sync`, `npm run ios`.

## University sign-in (Microsoft, your own sign-in server)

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
  `accounts.google.com` is not listed: adding it would only show that error inside the app. Google sign-in in
  the app needs the system browser and a link back into the app (a native plugin), which is not done yet.
  Until then, people sign in with a password, or use Google sign-in on the website.

Capacitor's documentation says `server.url` and `allowNavigation` are not meant for a store release; see
"Going live" below.

## Fingerprint or face sign-in inside the app

This works in the web browser today. Inside the app's web view it needs native setup that is not done yet:

- **Android:** turn on WebAuthn in the WebView (androidx.webkit `WebSettingsCompat.setWebAuthenticationSupport`).
  Then publish `/.well-known/assetlinks.json` on the web server to link the domain to the app.
- **iOS:** add the Associated Domains capability (`webcredentials:your-domain`). Then publish
  `/.well-known/apple-app-site-association` on the web server.

Until then, students can still sign in with a password inside the app.

## Choosing photos inside the app

Students attach photos and set a profile picture with the normal file picker. The web page converts each
photo to WebP before sending, so nothing extra is needed in the app for that. When you add the platforms:

- **iOS:** add `NSPhotoLibraryUsageDescription` and `NSCameraUsageDescription` to `ios/App/App/Info.plist`
  (the reason shown to the student, in Thai and English). Without them the picker cannot open the camera or photos.
- **Android:** Capacitor's web view already opens the system file picker. Taking a new photo from the
  picker needs the camera permission in `AndroidManifest.xml`.

## Going live

- Set `server.url` to your institution's **https** address (no path) and set `"cleartext": false`.
- Change `appId` (for example `th.ac.youruniversity.scholaryx`) and `appName` in `capacitor.config.json` before you
  make the platforms. `android/` and `ios/` get both names when they are made, and a sync does not change them
  there. If you already have these folders, delete them and make them again with `npm run add:android` and
  `npm run add:ios` (your own changes inside them are lost), or change both names in Android Studio and Xcode.
- Build for release only after `npm run release`. It checks `capacitor.config.json` first and stops, saying
  why, when the address is not https, `cleartext` is not `false`, `allowNavigation` has a wildcard, or the app
  would not start at `/login` or name itself to the server; then it runs `cap sync`. `npm run release:check`
  only checks. The Android emulator address `http://10.0.2.2:3000` is for `npm run sync` during development.
- Replace the icons and splash screens in the generated `android/` and `ios/` folders.
- App stores can reject apps that only wrap a website (Apple guideline 4.2).
  Native features such as face or fingerprint sign-in through a Capacitor plugin
  help, but check the current store rules before submitting.
- Capacitor's own documentation marks `server.url` as meant for development. For a store
  release, also consider shipping a copy of the web pages inside the app. Check the
  trade-offs for your institution first.
