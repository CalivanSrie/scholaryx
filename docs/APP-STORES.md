# Giving people the mobile app

## Without a store, at no cost

| Phone | How |
|---|---|
| Android | Give people the signed `.apk` from `npm run release:android` (see `app/README.md`). The phone asks once whether it may install apps from that place. |
| iPhone | Open the site in Safari → Share → **Add to Home Screen**. It gets its own icon and opens without the browser's bars. No Apple account or Mac is needed, and it always shows the version on the server. |

The project's own `.apk` under [Releases](https://github.com/CalivanSrie/scholaryx/releases) works with any university that
runs Scholaryx on an https address: people type the address once. For fingerprint sign-in in it, put the line from the
release notes in `SCX_ANDROID_APP` on your server.

An `.ipa` for people to install themselves is not worth the trouble: with a free Apple account it stops working after
seven days.

## Google Play

What the project does already:

| Rule | Where it stands |
|---|---|
| `.aab` upload | `npm run release:android` makes it next to the `.apk` |
| Target API level | 37, in `app/android/variables.gradle` |
| 16 KB memory pages | The app has no native libraries |
| Files | The phone's own file and photo pickers and "Save as" window; no storage permission |
| Permissions | Internet, and the camera when a photo is taken |
| Back key | Goes back a page; on the first page it puts the app away |
| Account deletion | The app has no sign-up: every account is given by the university. Say so in the form, and give the address where your university takes such requests |

**Data safety form.** Name, email, student number, photos and documents are collected for the app to work, are sent
encrypted (https only), and are not shared with advertisers. There is no advertising and no tracking in the app. Your
university is the one that keeps the data, so check the answers against your own privacy notice.

A new personal developer account needs a closed test first: 12 people for 14 days in a row. Ask them to use the demo for
real, such as sending a sample request.

After the first upload, add the fingerprint of Google's own signing key to `SCX_ANDROID_APP`, or fingerprint sign-in
stops working in the app from the store.

## App Store

It needs an Apple Developer account, which is paid each year. The iOS project has **not been built yet**: start the
workflow "iOS build" on GitHub to try it on a Mac there. It makes no signed app. GitHub runs it free of charge in a public
repository.

| Rule | Where it stands |
|---|---|
| 4.2 more than a website | Android has a first page of its own, a choice of server and a check that the address is a Scholaryx system. **iOS does not have these yet** |
| 2.1 no dead ends | A page inside the app without a connection, with "Try again" |
| 4.0 layout | iPhone only for now; pages keep clear of the notch and the home bar |
| 5.1.1 permissions | The camera and photo texts say what they are for |
| 3.1 payments | Fees are university fees paid outside the app by bank transfer or QR code; nothing digital is sold |

## Notes for the reviewer (copy and change)

> This app is for students and staff of universities that run Scholaryx, an open-source system for documents and
> requests. Accounts are given by the university; nobody can sign up in the app.
>
> To look around without an account: open the app, tap **Try the live demo**, then **Student** (or Teacher, Staff,
> Admin). The data is made up and is reset every night.
>
> The app connects only to servers that answer as Scholaryx (`/.well-known/scholaryx.json`). Any other address is
> refused.
>
> Fees shown in the demo are sample university tuition fees. No payment can be made in the app.

## Not done yet

- Messages to the phone when a request changes (push). It needs a Firebase project, and an Apple account for iPhones.
- Google sign-in inside the app. Google refuses it in an app's web view, so the app does not show that button. Microsoft
  365 works.
