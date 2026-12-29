<div align="center">

<img src="docs/images/cover.webp" alt="PERFORMA ITPLN, a KPI portal with 30 indicators, 22 work units and 87 automated tests" width="100%">

# PERFORMA ITPLN

A web portal where university work units report their KPI results, attach evidence, and have them reviewed, scored and locked.

<img src="https://img.shields.io/badge/React-20232A?style=flat-square&logo=react&logoColor=61DAFB" alt="React">
<img src="https://img.shields.io/badge/Vite-646CFF?style=flat-square&logo=vite&logoColor=white" alt="Vite">
<img src="https://img.shields.io/badge/Node.js-5FA04E?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js">
<img src="https://img.shields.io/badge/SQLite-003B57?style=flat-square&logo=sqlite&logoColor=white" alt="SQLite">
<img src="https://img.shields.io/badge/Tests-87_passing-2EA44F?style=flat-square" alt="Tests 87 passing">
<a href="LICENSE"><img src="https://img.shields.io/badge/License-All_rights_reserved-555555?style=flat-square" alt="License: all rights reserved"></a>

<a href="https://iku-kpi.vercel.app/"><b>Live site</b></a> &nbsp;·&nbsp; <a href="#features">Features</a> &nbsp;·&nbsp; <a href="#how-it-works">How it works</a> &nbsp;·&nbsp; <a href="#getting-started">Getting started</a> &nbsp;·&nbsp; <a href="#tests">Tests</a>

</div>

## Overview

KPI reporting at Institut Teknologi PLN started from Excel files: targets, results, weights, formulas and evidence lived in separate places and had to be checked by hand. PERFORMA ITPLN puts them in one system. Each work unit fills in only its own indicators, the Planning and Development Centre (PRP) reviews every line, and scores are calculated by the application.

I designed and built it during my software development internship at PRP, September to December 2026. The public pages are online. The system is at the evaluation stage, so this repository does not claim that every unit already uses it.

| | |
|---|---|
| **Indicators** | 30, across 4 Balanced Scorecard perspectives |
| **Work units** | 22, each with its own account and data |
| **Roles** | Administrator, work unit, internal audit (SPI), leadership |
| **Automated tests** | 87, covering scoring, governance, security controls and the API |

## Screenshots

| Administrator dashboard | Work unit input sheet |
|---|---|
| ![Administrator dashboard with the institution score, coverage and status summary](docs/images/admin-dashboard.webp) | ![KPI input sheet of one work unit, showing its own six indicators](docs/images/unit-input.webp) |
| **Work unit dashboard** | **Sign-in by work unit** |
| ![Work unit dashboard with submission status and indicator matrix](docs/images/unit-dashboard.webp) | ![Sign-in page where a user picks a work unit](docs/images/login.webp) |

<sub>Taken from a local installation with an empty database, so no institutional results are shown.</sub>

## Features

**Reporting**
- Input sheet per work unit, with drafts and a submission deadline for each period
- Evidence as an uploaded file (up to 2 MB) or a link, tied to a specific indicator
- Submit, review, revise, approve and lock workflow, with notes on individual lines

**Scoring**
- Spreadsheet-style formula engine written without `eval()`, with cell ranges and functions such as `SUM`, `AVERAGE`, `IF` and `ROUND`
- Three positive perspectives worth 100 points, and a compliance perspective that deducts up to 15
- Table designer, so an administrator can change indicators, weights, formulas and owners for a period

**Oversight**
- Institution dashboard for administrators and leadership, and a recap view for internal audit
- PDF and Excel reports
- Audit trail linked by an HMAC-SHA256 hash chain (backward-compatible with legacy SHA-256 entries), so a changed entry can be detected
- Live updates over Server-Sent Events, announcements and optional web push

## How it works

```mermaid
flowchart LR
  A["Administrator<br/>opens a period"] --> B["Work unit<br/>enters results and evidence"]
  B --> C["Submit"]
  C --> D{"Administrator<br/>reviews each line"}
  D -- "Needs revision" --> B
  D -- "Approved" --> E["Scored and locked"]
  E --> F["Internal audit recap"]
  E --> G["Leadership dashboard"]
  E --> H["PDF and Excel reports"]
```

```mermaid
flowchart TB
  UI["React and Vite single-page app"] -->|"REST /api/v1"| API["Node.js server"]
  API -->|"Server-Sent Events"| UI
  API --> AUTH["Auth, roles and rate limits"]
  AUTH --> DB[("SQLite, WAL mode")]
  API --> FILES["Private evidence storage"]
  DB -. "serverless hosting" .-> CLOUD["Upstash Redis or Turso"]
```

| Perspective | Points |
|---|---:|
| A. Sustainability | 25 |
| B. Students | 26 |
| C. Internal business, learning and development | 49 |
| D. Compliance | down to -15 |

## Tech stack

| Layer | Used for |
|---|---|
| React 19, React Router, Vite | Interface and routing |
| GSAP, Framer Motion, Lenis | Motion on the public pages |
| Node.js HTTP server | REST API, documented in [`backend/openapi.json`](backend/openapi.json) |
| SQLite through `node:sqlite` | Accounts, sessions, KPI data and audit trail |
| Node test runner, Oxlint | Tests and linting |

## Getting started

You need **Node.js 22.13 or newer**, because the API uses the built-in SQLite module.

```bash
git clone https://github.com/nadhil13/IKU-KPI.git
cd IKU-KPI
npm install
cp .env.example .env
```

Set these values in `.env` before the first run:

| Variable | Purpose |
|---|---|
| `APP_SECRET` | Signs session tokens. Production requires at least 32 random characters. |
| `PERFORMA_SEED_PASSWORD` | Password for the first accounts, read only while the database is empty. If it is blank, the accounts get random passwords that nobody knows. |
| `PERFORMA_DB_PATH` | Optional path of the SQLite file. |

Then start the app and the API together:

```bash
npm run dev        # http://localhost:5174
```

| Command | What it does |
|---|---|
| `npm run dev` | Development server with the API included |
| `npm run alpha` | Builds the site and serves it with the API from one process |
| `npm run db:check` | Checks the database |
| `npm run lint` | Runs Oxlint |
| `npm test` | Runs all tests |

Hosting options, including the storage needed on serverless platforms, are described in [`backend/README.md`](backend/README.md).

## Tests

```bash
npm test
```

The 87 tests cover the formula engine, scoring, access policy, submission workflow, evidence links, period governance, security controls and API responses.

## Project structure

```text
api/                Entry point for serverless hosting
backend/
  src/modules/      Auth, KPI, users and reports
  src/services/     Database, evidence storage, live updates, web push
  database/         Reference schemas for PostgreSQL and MySQL
src/
  features/kpi/     Input sheet, table designer, formula engine
  features/internal/ Dashboards, governance and user management
  features/landing/ Public pages
tests/              Automated tests
```

## Security

- Passwords are hashed with PBKDF2-HMAC-SHA512 (210,000 iterations).
- Access is checked on the server, so a unit cannot read or change another unit's data.
- Sign-in attempts and API requests are rate limited.
- No password is stored in the source code.

Please report problems privately. See [SECURITY.md](SECURITY.md).

## License

Copyright © 2026 Muhammad Nadhil Arsy Al-Wafi. All rights reserved. The code is public so it can be read and evaluated, not reused. The ITPLN name, logo, KPI structure and institutional data belong to Institut Teknologi PLN. See [LICENSE](LICENSE).

## Author

**Muhammad Nadhil Arsy Al-Wafi**, Informatics Engineering student at Institut Teknologi PLN

[Portfolio](https://nadhil-portfolio-five.vercel.app/) &nbsp;·&nbsp; [GitHub](https://github.com/nadhil13) &nbsp;·&nbsp; [LinkedIn](https://www.linkedin.com/in/muhammadnadhilarsy/) &nbsp;·&nbsp; [nadhilarsy@gmail.com](mailto:nadhilarsy@gmail.com)
