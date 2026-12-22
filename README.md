<div align="center">

# Tolara Scout

### Product Manager and US software engineering jobs from nearly 1,600 companies. Two boards, one map, the real pay.

**Updated daily, straight from 1,592 companies' own careers sites. Free.**

<a href="https://gabethegeek.github.io/tolara-atlas/"><img src="https://img.shields.io/badge/%E2%86%92%20Open%20the%20live%20board-0b8a6e?style=for-the-badge" alt="Open the live board"></a>
&nbsp;
<a href="#run-it-yourself"><img src="https://img.shields.io/badge/Run%20it%20yourself-0f1f33?style=for-the-badge" alt="Run it yourself"></a>

[![Daily jobs sync](https://github.com/GabeTHEGeek/tolara-atlas/actions/workflows/sync.yml/badge.svg)](https://github.com/GabeTHEGeek/tolara-atlas/actions/workflows/sync.yml)
![Open PM roles](https://img.shields.io/badge/open%20PM%20roles-3%2C2%2063-0b8a6e)
![Open eng roles](https://img.shields.io/badge/open%20eng%20roles-15%2C734-0b8a6e)
![Companies hiring](https://img.shields.io/badge/companies%20hiring-959-0b8a6e)
![With salary](https://img.shields.io/badge/with%20salary-73%25-0b8a6e)
![Median pay](https://img.shields.io/badge/median%20PM%20pay-%24209K-0b8a6e)
![Paid data](https://img.shields.io/badge/paid%20data-none-0b8a6e)

<a href="https://gabethegeek.github.io/tolara-atlas/"><img src="docs/screenshots/landing.png" alt="Tolara Scout's landing page: live counts of open Senior PM roles, new roles this week, median pay and possible ghost jobs, with a free signup" width="100%"></a>

| **3,263** | **15,734** | **959** | **73%** | **$209K** |
|:---:|:---:|:---:|:---:|:---:|
| open PM roles | open eng roles | companies hiring | with the real pay band | median PM pay |

</div>

> ⭐ **If this saves you an afternoon of tab-hopping, star the repo** and send
> it to a PM friend who's looking. That's how other PMs find it.

---

## A 60-second tour

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/job-board.png" alt="The job board sorted by best match, each role with its pay band, freshness tag and a match score ring">
      <p align="center"><b>📋 The board, sorted by fit.</b><br><sub>Every role with its pay band, how fresh it is, and your match score.</sub></p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/quiz.png" alt="The match quiz, step 2 of 3: what kinds of products you've worked on">
      <p align="center"><b>🎯 A one-minute match quiz.</b><br><sub>No resume needed. Answers never leave your browser.</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/map.png" alt="The map of the US with one pin per office, sized by open PM roles">
      <p align="center"><b>🗺️ Who's hiring near you.</b><br><sub>One pin per office, sized by open PM roles.</sub></p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/role-prep.png" alt="A role page: posted pay band and how it ranks, leadership and company snapshot">
      <p align="center"><b>🧠 Prep for every role.</b><br><sub>Posted pay and how it ranks, leadership, company snapshot, news.</sub></p>
    </td>
  </tr>
</table>

<p align="center">
  <img src="docs/screenshots/hiring-pulse.gif" alt="Animated hiring pulse: Stripe's open PM roles by week, rising from 22 to 30, labelled Hiring up 36%" width="420"><br>
  <sub><b>📈 The hiring pulse.</b> Every company's open PM roles, week by week, so you can see who's hiring <i>up</i>.</sub>
</p>

## What's new

**December 2026: an engineering board.** Tolara Scout now tracks US software,
data, ML, research and forward-deployed engineering roles alongside PM roles,
on the same nightly read of the same companies' careers sites: **~15,700 open
eng roles at ~960 companies in 288 cities**, at
[the /eng/ board](https://gabethegeek.github.io/tolara-atlas/eng/) with its
own pay medians by level, ghost flags and crawlable company and city pages.
Ages come from the posting's own date when the board gives one; when it
doesn't, the role is aged only if it first appeared after that board started
being read for engineering (a board's first eng search is never "news").
The MCP server searches it too (`family: "eng"`), and its database ships as
a nightly GitHub Release asset rather than a repo file, so the repo doesn't grow.

**Late November 2026: a match quiz, ghost-job flags and a landing page.**
The board now covers **3,352 roles at 884 companies in 167 cities.**

- 👋 **A landing page** with live numbers. Everything on it (roles opened and
  closed this week, possible ghosts, pay by level, the newest roles for your
  level and city) is worked out from the same data file the board loads, so
  it updates with the daily sync. Signing up (first name, last name, email,
  sent straight to Kit) opens the board and adds you to the Monday email.
- 🎯 **A one-minute match quiz.** No resume needed: answer a few questions
  about your experience and what you want, and every role gets a match score.
  An animated ring next to each role shows how strong the match is.
- 👻 **Ghost-job flags.** Roles open 90+ days, or taken down, reposted and
  open 45+ days, are tagged *Possible ghost job*. One filter hides them all.
- 📈 **The hiring pulse** on every role page: the company's open PM roles by
  week, drawn like a heart monitor.
- 📋 **The job board is the home page.** The map is one click away at
  `#/map`, and old map links still work.
- 🌗 **A new light design,** with a switch for dark mode.
- 🏢 **170 more companies** from VC portfolio job boards (Accel, General
  Catalyst, Khosla, Insight, Thrive and 8VC), found with `npm run discover:vc`.
- 🎙️ **The voice copilot is now hidden by default.** Set `VITE_ENABLE_VOICE=1`
  in `.env.local` to turn it back on.

## Why this exists

Looking for a PM job means checking LinkedIn, Indeed and fifty careers pages,
and still not knowing:

- **Is this role still open?** Aggregators keep dead listings for months.
- **What does it pay?** Usually "competitive".
- **Who else is hiring in my city?** No job board shows you a map.
- **Am I a fit?** Keyword matching says yes to everything.

Tolara Scout answers all four. It reads 1,592 companies' own hiring pages
every day, so a role is here only while it's actually open, at the office
where it's actually based, with the pay band the company published. And when
a posting has been up so long it probably isn't a live search, it says so.

## Who's on it

**Big Tech:** Amazon · Google · Microsoft · Apple · Meta · NVIDIA · Netflix ·
TikTok · Oracle · Salesforce · Adobe · Workday · ServiceNow · HPE · Intel

**AI:** OpenAI · Anthropic · Perplexity · Scale AI · Glean · Sierra · Harvey ·
Mercor · Runway

**Fintech & banks:** JPMorgan Chase · Capital One · American Express ·
Mastercard · FanDuel · Stripe · Coinbase · Robinhood · Plaid · Ramp · Brex · Affirm

**Consumer:** Airbnb · Pinterest · Reddit · Roblox · Discord ·
Duolingo · DoorDash · Instacart · Lyft · Zillow · Expedia

**Software & data:** Snowflake · Databricks · Datadog · ServiceNow · Workday ·
Figma · Notion · Linear · Vercel · GitLab

…and 1,500 more. Don't see your company?
[Add it in one line](#add-a-company-in-one-line).

## PM pay, from real postings

Middle of the posted pay band, for the roles that publish a yearly
band in USD:

| Level | Median |
|---|---|
| Associate / APM | **$106K** |
| Product Manager | **$200K** |
| Senior PM | **$209K** |
| Principal / Group PM | **$231K** |
| Director and above | **$239K** |

58% of banded roles pay $200K or more at the midpoint, and 150 pay $300K or
more. These are posted bands, not self-reported surveys.

**This week:** the header shows what moved, role by role.

## What you get

📋 **A job board first.** Search by title, company or city. Filter by level,
pay, industry, remote and posting date. Every role is tagged 🔥 Hot, ✨ New,
🧊 Aging or 🥶 Stale, so you apply while it's fresh.

🗺️ **And a map.** One pin per office, sized by open roles. See who's hiring
PMs in Seattle, Austin or New York at a glance.

👻 **Ghost-job flags.** Roles open 90+ days, or reposted and still open after
45, are flagged, with the reason. Hide them with one filter.

🏷️ **18 industries.** AI labs, fintech, banks, health, gaming, devtools,
security and more. Narrow the whole board to the space you want.

🎯 **Match scores.** Take the one-minute quiz, or score every role against
your resume, on domain, company stage, level, hard requirements, location
and pay. Each score comes with one line of evidence, so you can see why.
Sort by *Best match* and start at the top. Quiz answers and resumes stay on
your machine.

🧠 **Interview prep for every role.** Company snapshot, leadership, recent
news, hiring trend, and what the role will actually focus on, quoted from
the posting.

🤝 **People to reach.** Find the hiring manager and team for a role, ranked
by how close they are to it. Runs locally, only when you ask.

📈 **A change feed.** Every role opened and closed in the last week, so you
spot a team's hiring push before everyone else does.

👋 **A landing page** with live numbers. A free signup opens the board and
adds you to the Monday email.

🎙️ **Talk to the map (optional, off by default).** *"Take me to New York."*
*"Only senior roles over $200K."* Answers come from the posting's own text,
not the model's memory.

## Ask your AI assistant

Tolara Scout has an [MCP server](mcp/), so Claude, OpenAI's Codex, Cursor or any MCP client
can search the board for you: *"Senior PM roles in New York over $200K,
newest first"*, *"What's Stripe hiring for?"*, *"What opened yesterday in
fintech?"*. It runs on your machine and reads the same public data as the
site, so there's no key and nothing to pay for.

| Tool | What it does |
|---|---|
| `search_roles` | Search by keywords, company, city, level, salary, remote, industry and posting age — on the PM board (default) or the eng board (`family: "eng"`, ~15k US roles incl. forward deployed engineers) |
| `get_role` | One PM role: pay band and its rank for the level, days open, ghost-job flag, focus |
| `get_company` | A company's roles (either board), weekly hiring trend, leaders and news |
| `whats_new` | Roles opened and closed in the last 1–7 days, for a daily digest |
| `tolara_overview` | Market totals, top cities and the industry list, for either board |

Setup is one line:

```bash
claude mcp add tolara-scout -s user -- npx -y tolara-scout-mcp   # Claude Code
codex mcp add tolara-scout -- npx -y tolara-scout-mcp            # OpenAI Codex
```

Claude Desktop, Cursor, VS Code and others: see the
[setup page](https://gabethegeek.github.io/tolara-atlas/mcp/). The ChatGPT
app only connects to MCP servers hosted at a web address, so it isn't
supported yet.

## Built to be trusted

- **Straight from the source.** Every role links to the company's own
  posting. No middlemen, no reposts, no sponsored listings.
- **Pay is parsed, never guessed.** `$257K – $335K`, `208,000 USD - 327,750
  USD`, `$57–$70 per hour`. A 401(k) match is never mistaken for salary.
- **A blank beats a guess.** If a posting doesn't say it, neither do we.
- **Free data only.** The daily sync has no paid dependencies.
- **Your data stays local.** Resumes, quiz answers, match scores and
  contacts stay on your machine (in the browser or a gitignored folder) and
  are never committed.
- **No keys in the page.** AI provider keys are read only by the local dev
  server and never reach the browser.

## Run it yourself

Requires **Node 22**.

```bash
git clone https://github.com/GabeTHEGeek/tolara-atlas.git
cd tolara-atlas
npm install
npm run dev         # http://localhost:5173
```

The repo ships with the latest data, so the board and map work immediately:
no API keys and no sync needed.

**Fork it for your own search.** Take the match quiz in the app, or point the
matcher at your resume and the board sorts itself by fit:

```bash
npx tsx scripts/match-resume.ts .local/resume.txt
```

**Optional settings.** Copy `.env.example` to `.env` for server-side keys,
and put browser settings in `.env.local` (both are gitignored):

- `VITE_KIT_FORM_ID`: the Kit form that landing-page signups go to. It's a
  public form ID, not a secret. Never put an API key in a `VITE_` variable:
  Vite copies every one of them into the public page.
- `VITE_ENABLE_VOICE=1`: shows the voice copilot.
- A model key in `.env` (Gemini's free tier works) powers the voice copilot
  and People to reach. Six providers are supported, and switching is one line.

<details>
<summary>All scripts</summary>

| Command | What it does |
|---|---|
| `npm run dev` | Dev server with the local APIs |
| `npm run sync` | Refresh every company's open roles |
| `npm run descriptions -- --minutes=20` | Fill in posting text and pay, time-budgeted |
| `npm run geocode` | Place each role on the map |
| `npm run prewarm` | Build company dossiers, time-budgeted |
| `npm run export` | Write the JSON the frontend reads |
| `npm run export:eng` | Write the eng board's JSON (pins-first, per-city chunks) |
| `npm run build` | Typecheck and build for production |
| `npm run discover` | Find more companies' job boards from community-maintained board lists |
| `npm run discover:a16z` | Find job boards from a16z's portfolio list |
| `npm run discover:vc` | Find job boards from VC portfolio job boards |
| `npm run find-people -- <role ids>` | Find people to reach for the roles you list |
| `npm run db:maintain:eng` | Prune closed eng roles older than 60 days, then checkpoint and VACUUM |
| `npm run test:filters` | Pin the title filters' behavior with real titles (288 tests) |
| `npx tsx scripts/match-resume.ts <resume>` | Score every role against a resume |
| `npx tsx scripts/analyze-roles.ts` | Analyse new roles for the match quiz (run by hand) |

`scripts/analyze-roles.ts` calls DeepSeek, a paid model, so it's run by hand
and never as part of the daily sync, which stays free. Add `--dry-run` to see
what it would do without calling the model.

</details>

## Add a company in one line

Every tracked company is one row in
[`data/companies.csv`](data/companies.csv). If yours is on Greenhouse, Ashby,
Lever or Workday, it's a one-line pull request:

```csv
Your Company,yourcompany,greenhouse,verified,2026-11-14T00:00:00.000Z,Added by @you
```

The daily sync picks it up, and it's on the board the next morning.

## Roadmap

- [x] Hosted version, no clone needed: [the live board](https://gabethegeek.github.io/tolara-atlas/)
- [x] Email signup on the landing page
- [x] Search the board from Claude, Cursor or any MCP client
- [x] More role families: engineering is live ([/eng/](https://gabethegeek.github.io/tolara-atlas/eng/)); design and data to come
- [ ] The Monday email: new roles that match your level and city
- [ ] Hiring trends by company and city over time
- [ ] One-click resume upload for match scores

Ideas and pull requests are welcome. [Open an issue](https://github.com/GabeTHEGeek/tolara-atlas/issues).

## Under the hood

React, TypeScript and MapLibre on the front end; Node and SQLite behind it.
A GitHub Action refreshes the data every day and commits the result, so the
site itself is just static files.

```
server/
  ingestion/    careers-site connectors, pay parsing, geocoding, daily sync, company discovery
  enrichment/   company dossiers, leadership, news
  export/       static JSON the frontend reads (exportMapData for PM, exportEngData for /eng/)
  agent/        voice copilot (hidden by default)
  match/        resume and quiz matching, scoring rubric
  contacts/     People to reach
src/
  components/   job board, map, filters, role pages, landing page, match quiz, change feed
  eng/          the /eng/ board's app (pins-first data, its own role drawer)
```

Two role families share one nightly read: PM roles land in `data/tolara.db`
(committed), engineering roles in `data/tolara-eng.db` (shipped as the
nightly `eng-db` GitHub Release asset — GitHub rejects files over 100 MB and
the repo shouldn't grow). The Pages build fetches that asset at deploy time
and exports the eng data alongside the PM data.

---

<sub>Coverage figures are from the sync of December 21, 2026, and change every day.</sub>
