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

Needs Node 20 or newer.

```bash
npm run dev      # http://localhost:3000, mock data, no install needed
npm test         # no install needed
```

For live data: `npm install`, copy `.env.example` to `.env`, set `RAILKIT_API_KEY`,
then `node --env-file=.env server.js`.

## Deploy to Vercel

1. Import this repo in Vercel. No build command or framework preset is needed:
   `public/` is served as static files and each file in `api/` becomes a function.
   Vercel installs the `railkit` SDK from `package.json`.
2. Add the environment variables from `.env.example`: `RAILKIT_API_KEY` (mark it
   sensitive), `MAX_REQUESTS` and `MAX_CHECKS`. Redeploy after changing them.
3. Strongly recommended: add an Upstash Redis database from the Vercel marketplace
   and set `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`. Serverless
   instances do not share memory, so without Redis the cache only helps inside one
   warm instance and repeat searches cost extra requests.
4. `vercel.json` sets `maxDuration` for `api/search.js`. Check your plan's current
   function time limit and adjust it.

## RailKit: what to know

[RailKit](https://railkit.in) is an unofficial IRCTC data API, not affiliated with
IRCTC, CRIS or Indian Railways. As of its pricing page when this was written:

| Plan | Price | Requests per month | REST API |
| --- | --- | --- | --- |
| Free | free | 50 | no, SDK only |
| Pro | Rs 59/month | 5,000 | listed inconsistently |
| Advance | Rs 89/month | 10,000 | yes |
| Scale | Rs 149/month | 20,000 | yes |

Prices and limits may have changed. The default provider, `railkit-sdk`, uses
RailKit's Node.js SDK, which every plan includes. The `railkit` provider calls the
REST API directly and only works on a plan with REST access; on the free plan it
fails with "Missing SDK signature headers". Upgrading the plan only raises the
request quota; no code change is needed.

**Requests are the thing to budget.** A train search uses one request for the route
(cached for a day) and one availability request per destination and class. The app
uses every date an availability response contains; RailKit's docs do not say how
many dates one request returns, so check this with a real key. To save requests:

- Search by 5-digit train number (a name costs an extra lookup).
- Pick one class.
- Tap "Load stops", then set a From station and an Up to station, so only that
  stretch of the route is checked. A long route can have 20 or more stops.
- Station searches look up several trains and use the most requests.

Results are cached for 10 minutes. `MAX_REQUESTS` refuses a search that would use
more requests than you allow, before spending them. When RailKit refuses a request
(bad key, plan, or limit reached) the search stops at once, and the page shows the
HTTP status and RailKit's own message.

**Things to verify with a real key** (the docs leave them open):
- How many dates one availability request returns.
- The exact wording of statuses. Unrecognised text is shown as "N/A", not guessed.
- The station timetable response, which the SDK docs do not show.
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
lib/providers/ railkit-sdk (default with a key), railkit (REST), mock (fake data),
               custom (skeleton for another API)
```

A search is capped at 14 days, and station searches look at the first 5 trains.

## Known limits

- IRCTC cannot be prefilled from a link, so "Open IRCTC" just opens its search page
  and the detail sheet shows what to enter.
- Do not automate bookings or bypass IRCTC's captchas.
- Mock routes, distances and fares are illustrative only.
- The RailKit providers and the Redis cache have been tested against fake responses
  built from RailKit's documentation, not against the live services.
