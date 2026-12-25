# Echolaliator looper for iOS

The looper in a native shell, so it can keep playing with the screen locked
or another app in front. The app is one full-screen web view; the web files
(`../looper`, `../shared`, `../analysis.js`) are copied into it when it is
built, so it works offline and a change to the web app needs a rebuild to
show up here.

This has been written but not built: there was no Mac to build it on. Expect
to fix something small the first time.

## What you need

- A Mac with Xcode 15 or later.
- XcodeGen, which makes the Xcode project from `project.yml`:
  `brew install xcodegen`
- An Apple ID. A free one installs the app on your own phone for 7 days at a
  time; a paid developer account ($99 a year) makes it last a year and allows
  TestFlight.

## Build and run

    cd echolaliator/ios
    xcodegen
    open Echolaliator.xcodeproj

In Xcode: select the Echolaliator target, Signing & Capabilities, and choose
your team. If the bundle identifier `com.echolaliator.looper` is taken,
change it (there, or in `project.yml`). Plug in the phone, choose it as the
destination, and press Run. The first time, the phone asks you to trust the
developer under Settings, General, VPN & Device Management.

Run `xcodegen` again whenever `project.yml` changes or files are added to
`App/`. Changes inside `../looper` and `../shared` only need a rebuild.

## Installing without a cable (TestFlight)

This needs the paid developer account.

1. At appstoreconnect.apple.com, My Apps, add a new iOS app with the bundle
   identifier from Signing & Capabilities (register the identifier first if
   it is not offered).
2. In Xcode choose "Any iOS Device (arm64)" as the destination, then
   Product, Archive.
3. In the window that opens: Distribute App, TestFlight Internal Only.
4. In App Store Connect, TestFlight, make an internal testing group with
   yourself in it. The build appears after 10 to 30 minutes of processing.
5. Install it from the TestFlight app on the phone.

For each new build, raise `CURRENT_PROJECT_VERSION` in `project.yml` (1, 2,
3…), run `xcodegen`, and archive again: App Store Connect refuses a build
number it has already seen.

The icon in `App/Assets.xcassets` is a placeholder: one 1024 × 1024 image,
from which Xcode makes every size.

## What the native part does

- `AudioSession.swift` asks for a play-and-record audio session, and
  `project.yml` declares the "audio" background mode. Together these are what
  let iOS keep the app running while it is making sound.
- `BundleSchemeHandler.swift` serves the copied web files at
  `app://localhost/…`.
- `LooperViewController.swift` sets up the web view, grants the page the
  microphone (iOS itself asks once), and keeps links to other sites out of
  the app.

## Things to check on the phone, in this order

1. It starts and records. If the page says it cannot open the microphone,
   the copy inside the app was not treated as a secure page; the app then
   loads the online version by itself, which needs a connection.
2. Sound comes from the loudspeaker, not the earpiece.
3. Lock the screen while it plays. It should carry on, with play and pause
   on the lock screen. Leave it for several minutes.
4. With the screen locked, does it still record in the gaps? iOS may mute
   the microphone for a web view in the background even though playback
   continues.
5. "Record what it plays and hears", then Save: the share sheet should appear.

To look at the page's console, connect the phone to the Mac and use Safari,
Develop, [the phone], Echolaliator.

## If it stops or stutters when locked

The page schedules its notes from a timer. In the background iOS runs timers
about once a second, and the looper allows for that by scheduling four
seconds ahead (`AWAY` in `looper/looper.js`). If timers stop altogether, the
next step is to move the scheduling off the page's timer, either onto the
audio thread or onto a timer in the native app that calls into the page.

## Trying the microphone without voice processing

From the loudspeaker, the web app opens the microphone with echo
cancellation, because in a browser that is the only way to keep iOS from
using the earpiece. Echo cancellation is voice processing and loses sounds
that are not speech. In the app, `AudioSession.swift` sends sound to the
loudspeaker itself, so it may be possible to do without: add
`?ec=0&out=ctx` to `Looper.bundled` in `EcholaliatorApp.swift` and see whether
sound still comes from the loudspeaker.
