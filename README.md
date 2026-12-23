# Krikbuzz Live

A real-time cricket match centre. A demo match runs for ever, one ball every 2 seconds, and every fan who has the page open sees each ball in well under a second.

**Live link:** https://krikbuzz-live-production-4b4af5c6.up.railway.app

Built for the India AI Open, Round 2 (21–26 Dec 2026).

## What a fan can do

- **Live** – watch the score and a ball-by-ball feed with a commentary line on every ball.
- **Scorecard** – full batting and bowling tables for both innings. It still opens with no network.
- **Predict** – guess the runs in an over before it starts (0-5, 6-10 or 11+) and climb the leaderboard.
- **Chat** – talk to other fans. Abuse is blocked.
- **Ask** – ask the match a question in plain words, by typing or by voice. Every number in the answer comes from the ball-by-ball data.

If the network drops, the page reconnects by itself and fills in every ball it missed, in order.

## Test logins

Anyone can make an account on the page in a few seconds. These two are ready-made:

| Role | Email | Password |
|---|---|---|
| Fan | `fan@krikbuzz.test` | `fan-39zcmwrg` |
| Admin | `admin@krikbuzz.test` | `0L3g4eDZJquQnDy6cU` |

The admin can do one extra thing: `POST /api/matches/demo/simulate` bowls extra balls at once (at most 6 per call, 30 per minute).

## Run it on your computer

You need Node 24 and nothing else. There is no database to install: without a database address the app uses PGlite, which is Postgres running inside Node.

```bash
git clone https://github.com/harpreetgindha-afk/krikbuzz-live.git
cd krikbuzz-live
npm install
cp .env.example .env      # optional: every setting has a safe default
npm run build             # builds the page
npm start                 # http://localhost:4000
```

While changing code: `npm run dev` (server, restarts on save) and `npm run dev:web` (page, port 5173).

### Settings (`.env.example`)

| Name | What it is | If empty |
|---|---|---|
| `PORT` | Port to listen on | 4000 |
| `DATABASE_URL` | Postgres address | The built-in local database. On the host the app refuses to start without it |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | The admin account, created at start | No admin account |
| `DEMO_FAN_EMAIL`, `DEMO_FAN_PASSWORD` | A ready-made fan account | None |
| `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL` | The AI model. Any service with the OpenAI "chat completions" format | The app still works: template commentary, keyword questions, word-list moderation |
| `LLM_MODEL_SMART` | A stronger model for questions, moderation and summaries | Uses `LLM_MODEL` |
| `NODE_ENV` | `production` on the host | Local mode |

## Feature status

| # | Feature | Status | Where |
|---|---|---|---|
| M1 | Sign up, log in, fan and admin roles | Done | `server/auth.ts` |
| M2 | Demo match `demo`, always live, one ball every 2 seconds, loops for ever | Done | `server/simulator.ts`, `server/match.ts` |
| M3 | WebSocket hub: every ball to every fan, in order; missed balls after a reconnect | Done. Checked with 50 fans at once (`scripts/load.mjs`) | `server/hub.ts` |
| M4 | Predictions, locked when the over starts, scored when it ends; leaderboard | Done | `server/predictions.ts` |
| M5 | Fan chat, 5 messages per 10 seconds, moderation | Done | `server/chat.ts`, `server/moderation.ts` |
| M6 | AI commentary and "Ask the match" | Done. Works with or without an AI model | `server/commentary.ts`, `server/ask.ts`, `server/llm.ts` |
| M7 | Mobile-first page: states for loading, offline and errors; keyboard use and screen-reader labels | Done | `web/src/` |
| G1 | Scale out with Redis | Not built. One server is enough for this load; see ARCHITECTURE.md | – |
| G2 | AI summary at the end of each innings | Done | `server/summary.ts` |
| Bonus | Scorecard works offline (installable page) | Done | `web/public/sw.js`, `web/src/Scorecard.tsx` |
| Bonus | Ask by voice | Built, for browsers that have speech recognition (Chrome, Safari). The answer is also read aloud | `web/src/Ask.tsx` |
| Bonus | Push notifications | Not built | – |

`GET /api/status` on the live link shows the state right now: the match, the database and the AI model (`ok`, `failing`, `untested` or `off`).

## The API

| Call | What it does |
|---|---|
| `GET /api/health` | `{"status":"ok"}` |
| `POST /api/auth/signup` `{email, password, name}` | `{token, user}` |
| `POST /api/auth/login` `{email, password}` | `{token, user}`. Send the token as `Authorization: Bearer <token>` |
| `GET /api/matches` | The matches |
| `GET /api/matches/demo/balls?since=<seq>` | `{balls}`: every ball after `seq` |
| `WS /ws?matchId=demo&since=<seq>` | Missed balls first, then live ones. Each is `{"type":"ball","seq":…}` |
| `GET /api/matches/demo/scorecard` | Batting and bowling for both innings |
| `POST /api/matches/demo/predictions` `{innings, over, bucket}` | 201, or 409 if the over has started or you already predicted it |
| `GET /api/matches/demo/leaderboard` | `{leaderboard}` |
| `POST /api/matches/demo/chat` `{text}` | 201, 429 (too fast) or 422 (blocked) |
| `POST /api/matches/demo/ask` `{question}` | `{answer}` |
| `POST /api/matches/demo/simulate` `{balls}` | Admin only: bowls extra balls now |

## How it is tested

```bash
npm test                                              # 68 tests
npm run typecheck
node scripts/contract-check.mjs <address>             # the whole contract, the way a judge's test would call it
node scripts/load.mjs <address>                       # 50 fans at once: every ball, in order, within a second
node scripts/eval-ai.mjs <address>                    # AI answers against the scorecard, tricks, moderation
```

`<address>` is `http://localhost:4000` if left out, or the live link. GitHub runs the tests on every upload, once on the built-in database and once on real Postgres (`.github/workflows/ci.yml`).

The AI check on the live link with the real models (22 Dec): questions 10 of 10, refusals 5 of 5, tricks 4 of 4, moderation 10 of 10. With no AI model at all the same check gives questions 8 of 10 and the rest unchanged.

**What the live host taught me (22 Dec).** On my computer a save takes a few milliseconds. On the free host the database now and then needs a second or two to confirm one, and a ball was sent only after its save. I measured it against the time stamp on every ball: in 7 minutes 21 of 210 balls left a quarter of a second or more late, the worst by 2.03 seconds, and one gap between two balls was 4.0 seconds. The brief allows 3. The fix is in `server/match.ts`: the match clock bowls and saves each ball as soon as the one before it has gone out, and sends it at its planned moment, 2 seconds after the last. A prediction is locked only by balls the fans already have (`server/predictions.ts`). With the same slow saves made on purpose on my computer, a fan saw gaps of up to 4.0 seconds the old way and 1.99 to 2.01 seconds the new way.

## AI usage log

The brief allows any AI tool and asks where and why it was used.

**To build it.** I used Claude Code, an AI coding assistant, through the whole build. Most of the code and tests were written by it from my instructions. My standing rules were: the simplest code that is still robust, and free services only.

| Step | What the AI did | How its work was checked |
|---|---|---|
| Plan and first code | Wrote a plan from the brief, and the first version: scoring, simulator, hub, login | Five separate AI reviewers (architecture, security, reliability, AI, requirements) read both. The plan was rewritten once. They found 14 faults in the code, for example: one odd request could stop the server, and a failed save could stop the match for ever. All 14 were fixed |
| Features | Wrote predictions, chat, Ask, commentary, summary and the page | 65 automated tests, also run on real Postgres; the contract, load and AI check scripts above; a real browser driven through every tab at phone size. Another AI reviewer then read the new code and found 15 more faults, for example: the commentary check let invented facts through, and the keyword fallback answered questions about players who are not in the match. All were fixed, each with a test where a test was possible |
| Hosting | Compared free hosts and set up the deployment | Drills on real Postgres: a database restart, a 15-second database outage, two copies of the server at once, a hard kill. 50 fans checked from outside |

**Inside the app.** The AI model has four small jobs, and in each one it is not trusted with facts:

| Job | What the AI does | What it is not allowed to do |
|---|---|---|
| Commentary | Writes one short line per ball. It is told only the bowler, the batter and what happened, in words. It never sees a score | Its line is thrown away if it does not start with one of those two names, or has a digit, a statistic word, any other player, or an event word (four, six, wicket, wide…) that is not what happened. The ready-made line stays |
| Ask the match | Chooses which of 15 fixed kinds of question the fan means | It never writes the answer. Code works out every number from the saved balls |
| Moderation | Says ALLOW or BLOCK for a chat message | A word list runs first, and decides alone if the AI is down |
| Innings summary | Picks 3 of 6 sentences that code wrote, and a headline with no numbers | It cannot add a sentence or a number |

If the AI model is slow, down or over its free daily limit, every one of these falls back to plain code and the app carries on.

**The models on the live link.** Cloudflare Workers AI, free plan, no card. Commentary uses a small, cheap model (`@cf/ibm-granite/granite-4.0-h-micro`) because it is called for every ball. Questions, moderation and the summary use a stronger one (`@cf/mistralai/mistral-small-3.1-24b-instruct`) because they are called far less often. Both are settings, not code.

**What the real model taught me (22 Dec).** Everything before was tested with a pretend AI. The first hours with a real one found four things:

| What happened | What changed |
|---|---|
| The small model blocked friendly Hindi chat such as "Kya ball thi yaar, maza aa gaya". Of 7 test lines it got 5 right; three larger models got 7 | Moderation and questions moved to the stronger model (`LLM_MODEL_SMART`) |
| Commentary was clumsy and repeated itself: three dot balls in a row got the same sentence, and a single became "single-mindedly sprinting" | New, plainer instructions, and each ball is described from a different angle (the bowler, the batter, the shot, or very short) |
| A line may start with a name the AI was never given. The check finds names by their capital letter, and the first word of a sentence always has one | A line must now start with the bowler's or the batter's name, and the summary headline is checked against every name of the innings |
| On the live page a four went "into the stands", a bowler "strikes!" while he was hit for six, a batter and a bowler had a "partnership", and a batter "defends" a ball he scored from | Four more words on the check's list: "stands" only for a six, "strikes" only for a wicket, "defends" only when the batter scored nothing, and "partnership" never |

**Where AI was not used.** Scoring, the ball order, prediction locks and points, the leaderboard, rate limits and logins are plain code with tests. A wrong answer there would be a wrong score, so nothing is left to a model.

## Known limits

- One server. Its memory holds the last two games; the database holds everything.
- Old games are deleted after two games, and chat keeps the newest 500 messages, so the free database never fills up.
- The free AI plan has a daily limit. When it runs out, commentary and questions use the fallbacks until the next day.
- The commentary check stops numbers, names and events the AI was not given. It does not stop colour: the small model may still call a ball a "full toss" or a "yorker", which the data cannot confirm.
