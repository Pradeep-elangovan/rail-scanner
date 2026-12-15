# RailScanner

A Skyscanner-style search for Indian Railways seat availability. Give it a train
(number or name) or a station code, and it checks every station the train goes on
to, across the classes and dates you pick. Tap a result to get the details and open
IRCTC in a new tab to book.

> **Status: prototype.** Without an API key it runs on a mock provider and the
> availability shown is fake (the page says so). With a RailKit key it shows live
> data from RailKit, an unofficial source. Nothing here books tickets, and nothing
> scrapes IRCTC.

## Run it locally

Needs Node 20 or newer. There are no dependencies to install.

```bash
npm run dev      # http://localhost:3000, mock data
npm test
```

To use real data, copy `.env.example` to `.env`, set `RAILKIT_API_KEY`, and start
with your environment loaded, for example `RAILKIT_API_KEY=... npm run dev`.

## Deploy to Vercel

1. Import this repo in Vercel. No build command or framework preset is needed:
   `public/` is served as static files and each file in `api/` becomes a function.
2. Add the environment variables from `.env.example`: `RAILKIT_API_KEY` (mark it
   sensitive) and `MAX_CHECKS`.
3. Strongly recommended: add an Upstash Redis database from the Vercel marketplace
   and set `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`. Serverless
   instances do not share memory, so without Redis the cache only helps inside one
   warm instance and repeat searches cost extra RailKit requests.
4. `vercel.json` sets `maxDuration` for `api/search.js`. Check your plan's current
   function time limit and adjust it.

## RailKit: what to know before you rely on it

[RailKit](https://railkit.in) is an unofficial IRCTC data API, not affiliated with
IRCTC, CRIS or Indian Railways. As of its pricing page when this was written:

| Plan | Price | Requests per month | REST access |
| --- | --- | --- | --- |
| Free | free | 50 | SDK only |
| Pro | Rs 59/month | 5,000 | listed inconsistently |
| Advance | Rs 89/month | 10,000 | yes |
| Scale | Rs 149/month | 20,000 | yes |

This app calls RailKit's REST API directly, so the free plan will not work and the
exact cheapest plan that includes REST access should be confirmed with RailKit
before you pay. Prices and limits may have changed.

**Requests are the thing to budget.** Per train search the app makes one request
for the route, plus one availability request per destination and class. RailKit's
availability response is an array of dates, and the app uses every date a response
contains. The docs do not say how many dates one request returns, so check this
with a real key; if it is one, a 7-day search costs 7 times more. Results are
cached for 10 minutes, and `MAX_CHECKS` caps how many cells one search may cover.
When RailKit answers 429 (limit reached) or rejects the key, the search stops at
once instead of retrying.

**Things to verify with a real key** (the docs leave them open):
- How many dates one availability call returns.
- The exact wording of statuses. Unrecognised text is shown as "N/A", not guessed.
- Whether the station timetable lists the trains you expect.
- Whether results match what the IRCTC site shows. RailKit's own wording is that
  waitlist predictions are estimates.

## How it works

```
public/        static frontend (form, results grid, detail sheet)
api/search.js  streams newline-delimited JSON: meta, then results, then done
api/info.js    tells the frontend which provider is active
lib/search.js  expands train x stops x classes x dates, runs checks with limited
               concurrency, batches by date when the provider allows, caches
lib/cache.js   memory cache, or Upstash Redis when configured (10 minute TTL)
lib/providers/ railkit (live), mock (fake data), custom (skeleton for another API)
```

A search is capped at 14 days, and station searches look at the first 5 trains.

## Known limits

- IRCTC cannot be prefilled from a link, so "Open IRCTC" just opens its search page
  and the detail sheet shows what to enter.
- Do not automate bookings or bypass IRCTC's captchas.
- Mock routes, distances and fares are illustrative only.
- The Redis cache code and the RailKit provider have been tested against fake
  responses built from RailKit's documentation, not against the live service.
