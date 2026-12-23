# HandsMobile (Android)

Native Android rewrite of **HandsMobile** built with **Kotlin**, **Jetpack Compose**, **Material 3**, **Firebase AI Logic**, and **Firebase Firestore**.

## Features

- **Adaptive Multi-Pane Workspace**: Single-pane mobile layout with bottom navigation (`Agent`, `Files`, `Preview`) and a 3-pane split layout on tablets/expanded screens.
- **Live AI Coding Agent**: Powered by Firebase AI Logic (`gemini-4-hydrogen` with automatic `gemini-3.5-flash-lite` failover and App Check attestation — no API key required). Supports `Auto`/`Fast`/`Deep` modes, `Ask risky`/`Full auto` command approval, collapsible plans and tool step cards, file diff summaries, `@` file mentions, snapshot undo, and copyable markdown code blocks.
- **Files & Editor**: Local sandboxed project workspaces with file creation, editing, deletion, raster image preview, zero-permission Photo Picker / SAF document import, and ZIP export via `CreateDocument`.
- **Live Preview & Error Capture**: Sandboxed `WebView` with mobile/desktop viewport toggle and a JS error bridge that feeds runtime errors back to the agent (`Fix with agent`).
- **On-Device Sandbox Terminal**: Safe built-in workspace command interpreter (`ls`, `cat`, `head`, `tail`, `wc`, `grep`, `find`, `pwd`, `echo`, `touch`, `mkdir`, `rm`, `cp`, `mv`, `node --check`, `help`).
- **Live Web Search**: Searches MDN, DuckDuckGo, StackOverflow, and GitHub with a readable page viewer.
- **Cloud Sync (Google Sign-In)**: Optional Firestore delta sync backed by Google Sign-In via Jetpack Credential Manager, strict per-user security rules (`firestore.rules`), and auto-sync after agent turns.
- **Settings & Integrations**: GitHub Releases update checker (opens releases in the browser) and optional custom backend URL tester.

## Firestore Security Rules Testing

```bash
NODE_PATH=$(npm root -g) FIRESTORE_EMULATOR_HOST="127.0.0.1:8085" node --test firestore.test.js
```

## Notes on Adaptation from React/Capacitor

- Replaced the web Express/Cloudflare AI backend with native **Firebase AI Logic** (`Firebase.ai`) and App Check.
- Replaced in-app APK self-installation (`REQUEST_INSTALL_PACKAGES`) with a browser link (`Intent.ACTION_VIEW`) to stay compliant with Google Play Creator Program policies.
- Replaced PRoot/Termux binary execution with a safe on-device sandbox command interpreter.
