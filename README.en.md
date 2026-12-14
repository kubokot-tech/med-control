# MedControl

[Русский](README.md) · [Project website](https://med-control.app/en/) · [Installation and help](https://med-control.app/en/help/)

**Your whole treatment history, close at hand.**

MedControl is a free, open-source app for people in long-term treatment, people who have regular checkups, and those who help someone close to them. Bring lab results, scans, prescriptions and notes on how you feel into one place so you can follow changes and prepare for appointments.

Your history stays on your own computer or server. You can use the app without a cloud account, a subscription or an AI connection. The app is available in English and Russian.

[What it does](#what-it-does) · [Download for your computer](#download-for-your-computer) · [Try it on a server](#how-to-try-it-on-a-server)

<p>
  <img src="docs/screenshots/en/today.jpg" alt="The Today screen: medication check-in, how you feel, event feed" width="64%">
  <img src="docs/screenshots/en/mobile-today.jpg" alt="The Today screen on a phone" width="27%">
</p>

The screenshots use fictional data.

## Who it is for

- **If you are in treatment.** Record when doses changed, which tests or scans you had, and what you discussed with your doctor.
- **If you have regular checkups.** Compare results across months and keep prescriptions and reports within reach.
- **If you help someone close to you.** Keep their history and prepare a PDF summary for the period they need.

One installation holds one person's history. You can take a PDF report to an appointment. [How to prepare a history for a new doctor](https://med-control.app/en/resources/new-doctor/)

## What it does

| What you want to do | How MedControl helps |
|---|---|
| Compare lab results | See results from different labs in a monthly table and charts. MedControl converts comparable units and highlights results outside the configured ranges. |
| Keep track of prescriptions | Record doses and changes, see your schedule, and mark doses and pauses. Telegram reminders are optional. |
| Keep scans and documents | Add CT, MRI, ultrasound and X-ray records, reports and discharge summaries to your history. Search text from PDFs and recognized scans. Viewing DICOM series requires a configured archive in the server edition. |
| Record events and how you feel | Keep appointments, procedures and changes in treatment on a timeline. Log symptoms, blood pressure, weight and temperature. Notifications use the thresholds you configure. |
| Prepare for an appointment | Make a PDF for a chosen period with medical history, treatment, results and questions. Use the New Doctor template for a first appointment or a second opinion. |

**The AI assistant** is optional. It can help explain changes in results and prepare questions for your doctor. You can see which data the model received under its answer. [How the AI assistant works](https://med-control.app/en/resources/ai-assistant/)

[App walkthrough in Russian](docs/OVERVIEW.md) · [How to compare lab trends](https://med-control.app/en/resources/lab-trends/) · [Sample doctor report (PDF)](https://med-control.app/examples/doctor-report-en.pdf)

### Uploading laboratory PDFs

In a build from the current source, MedControl saves results from layouts it knows automatically. For a new layout, it opens a draft alongside the original. It reads pages without selectable text locally. Check the rows, enter the sample collection date and confirm to save.

You can upload several PDFs together. MedControl remembers the queue and edits in the same browser. If you have connected an AI assistant, you can separately choose **Recognize with AI** for an unfamiliar report. You can check the recipient and edit the text before sending. The original PDF stays in MedControl. [How lab upload works (in Russian)](docs/OVERVIEW.md#загрузить)

## Where your data stays

Your data is stored on your own computer or server. The project authors have no access to your history. If you connect AI, Telegram, cloud backups or an external AI agent, that service receives the data it needs to work.

You can export your history and files as one ZIP and import it into another installation. The server edition also makes a nightly backup. [What connected services receive](https://med-control.app/en/privacy/) · [How to restore your history (in Russian)](docs/RESTORE.md)

## Download for your computer

The desktop version runs on one computer, without Docker or a terminal.

| Computer | Download |
|---|---|
| Mac with an Apple chip (M1 and later) | [MedControl-macOS-AppleSilicon.dmg](https://github.com/kubokot-tech/med-control/releases/latest/download/MedControl-macOS-AppleSilicon.dmg) |
| Mac with an Intel processor | [MedControl-macOS-Intel.dmg](https://github.com/kubokot-tech/med-control/releases/latest/download/MedControl-macOS-Intel.dmg) |
| Windows 10 or 11, 64-bit | [MedControl-Windows-Setup.exe](https://github.com/kubokot-tech/med-control/releases/latest/download/MedControl-Windows-Setup.exe) |

Which Mac you have: the Apple menu in the top left corner of the screen → About This Mac. "Chip Apple M…" means Apple, "Processor Intel" means Intel.

**macOS.** Open the DMG, drag MedControl to Applications and launch it from there. Starting in 0.4.4, both Apple Silicon and Intel disk images are Developer ID signed and notarized by Apple.

**Install with Homebrew** (from 0.4.4). Homebrew selects the installer for your Mac.

```bash
brew tap kubokot-tech/med-control https://github.com/kubokot-tech/med-control
brew install --cask kubokot-tech/med-control/medcontrol
```

If your Mac has an enrolled fingerprint, you can enable Touch ID when creating your password or later in security settings. Use your MedControl password if you cancel the prompt or your session expires.

**Windows**
1. Run the downloaded `MedControl-Windows-Setup.exe`.
2. If "Windows protected your PC" appears, click More info → Run anyway. No administrator rights are needed: it installs for your account.
3. Start MedControl from the Start menu.

The first start takes up to a minute. After that it is the same as the server version: a password, a language and five setup steps. Data lives in your user folder (`~/Library/Application Support/MedControl` on a Mac, `%APPDATA%\MedControl` on Windows) and stays there when you update. From version 0.4.1 the app offers new versions itself: it shows what changed, saves a copy of the database and installs the update once you agree. Earlier versions are updated by installing the new one over them. What the desktop version lacks: phone access, nightly backups (save "Full data archive" yourself), DICOM imaging and Apple Health; Telegram works while the app is open. More: [docs/DESKTOP.md](docs/DESKTOP.md) (Russian).

## How to try it on a server

The server version lets you open MedControl from a phone and keeps nightly backups. You will need Docker, a terminal, 2 GB of free memory, 5 GB of disk space and about half an hour. If Docker and the terminal are new to you, there is a [step-by-step guide](docs/INSTALL.md) (Russian) for Windows, macOS, Linux and Synology. The first time, it is easier to go through it with someone who has used a terminal before.

```bash
git clone https://github.com/kubokot-tech/med-control.git
cd med-control
```

**Try the demo.** An invented patient with endometriosis, eight months of treatment: nine lab reports, four ultrasounds, a diary, visits, infusions and notes. It is a separate stack and can run next to a real installation.

```bash
DEMO_LANG=en scripts/demo.sh
```

The script starts the demo in English at http://localhost:3101, with US units and formats, and prints the password. On Windows run it from Git Bash or WSL. The other demo commands: [docs/OPERATIONS.md](docs/OPERATIONS.md) (Russian).

**Install it for yourself.**

```bash
docker compose up -d --build
```

Open http://localhost:3001 in a browser. The first page asks for a password, language, time zone and region. Right after it MedControl shows a **password recovery code** once. Write it down: if you forget the password, this code is the only way back in. Then five steps fill the app in right away; any step can be skipped. No `.env` is needed.

If the site is open to the network from the start (`BIND_ADDR`, `APP_URL` other than localhost), the page asks for a first-run code from the log: `docker compose logs gateway | grep SETUP_CODE`.

The server version needs a computer that is always on: a NAS, a home server or a VPS. On a phone the site opens in a browser and can be added to the home screen like an app. The desktop version for macOS and Windows is described above. How the versions differ and how to open access from a phone: [docs/INSTALL.md](docs/INSTALL.md) (Russian).

## Before you start

- MedControl is not a medical device. It does not make diagnoses and does not replace a doctor; decisions about treatment are the doctor's.
- AI answers, lab report reading and unit conversion can go wrong. Check the values against the source PDF, especially from a new lab.
- The alert thresholds were written by one patient for their own therapy and have not been reviewed by a doctor. No alert does not mean everything is fine. If you feel unwell, go to a doctor, not to the program.
- Maintained by one person in their spare time, with no guarantees or timelines.

Full text: [DISCLAIMER.en.md](DISCLAIMER.en.md).

## Where it comes from

MedControl began during my own long treatment. I built the program for myself, and its features came from problems I ran into. Over time I thought it could be useful to other people, which is why MedControl is free and open source. [Why I made MedControl](docs/STORY.en.md).

Tell us what helps and what you are missing. Feedback on lab uploads and translations is especially welcome. You can help by giving feedback, contributing to the code or supporting the project financially. [Discuss on GitHub](https://github.com/kubokot-tech/med-control/issues) · [Email us](mailto:support@med-control.app) · [How to contribute](CONTRIBUTING.md)

## Documentation

These guides are in Russian for now. Installation and phone access: [docs/INSTALL.md](docs/INSTALL.md). Updating and rolling back: [docs/UPDATE.md](docs/UPDATE.md). Every screen, Telegram, AI, backups and what is postponed: [docs/OVERVIEW.md](docs/OVERVIEW.md). Restoring from backups: [docs/RESTORE.md](docs/RESTORE.md).

Other topics: [labs](docs/LAB-PARSERS.md), [reference ranges](docs/REFERENCE-RANGES.md), [languages and region](docs/I18N.md), [desktop version](docs/DESKTOP.md), [AI agents (MCP)](docs/MCP.md), [operations](docs/OPERATIONS.md), [architecture](docs/ARCHITECTURE.md), [roadmap](docs/ROADMAP.md), [product voice](docs/BRAND-VOICE.md).

## For developers

**Stack.** Postgres 16 · Fastify (Node 22) · Next.js 15 · Caddy · Orthanc · rclone · Docker Compose; the desktop version uses Tauri and PGlite. The gateway reads PDFs itself; the FastAPI parsers are kept in reserve (the `python` profile).

**Tests.** `cd gateway && npm test`, `npm run test:integration` with `TEST_DATABASE_URL` on a separate database, `cd frontend && npm run typecheck`.

**Security.** One port is published, by default only on this computer; the database and the API are not reachable from outside. HTTPS comes from Tailscale, Cloudflare Tunnel or your own proxy. Details in [docs/OPERATIONS.md](docs/OPERATIONS.md) (Russian).

## License

Copyright © 2026 MedControl authors (Авторы MedControl). Licensed under AGPL-3.0, see [LICENSE](LICENSE). Third-party components and their licenses (fonts: SIL OFL 1.1): [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md). Release notes: [CHANGELOG.md](CHANGELOG.md) (Russian).
