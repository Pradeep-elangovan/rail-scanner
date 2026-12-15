# RailScanner

A Skyscanner-style search for Indian Railways seat availability. Give it a train
(number or name) or a station code, and it checks every station the train goes on
to, across the classes and dates you pick. Tap a result to get the details and open
IRCTC in a new tab to book.

> **Status: prototype.** It runs on a mock data provider, so the availability shown
> is fake. Nothing here books tickets, and nothing scrapes IRCTC.

## Run it locally

Needs Node 20 or newer. There are no dependencies to install.

```bash
npm run dev      # http://localhost:3000
npm test
```

## Deploy to Vercel

1. Import this repo in Vercel. No build command or framework preset is needed:
   `public/` is served as static files and each file in `api/` becomes a function.
2. Optional but recommended: add an Upstash Redis database from the Vercel
   marketplace and set `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`
   (see `.env.example`). Serverless instances do not share memory, so without Redis
   the cache only helps within one warm instance.
3. `vercel.json` sets `maxDuration` for `api/search.js`. Check your plan's current
   function time limit and adjust it; a long search streams results as it goes, but
   it still has to finish inside that limit.

## How it works

```
public/        static frontend (form, results grid, detail sheet)
api/search.js  streams newline-delimited JSON: meta, then results, then done
lib/search.js  expands train x stops x classes x dates, runs checks with limited
               concurrency, reads and writes the cache
lib/cache.js   memory cache, or Upstash Redis when configured (10 minute TTL)
lib/providers/ where availability data comes from (mock, custom)
```

A search is capped at 14 days and 1,500 availability checks, and station searches
look at the first 5 trains, because every check is one provider call.

## Plugging in real data

IRCTC has no free public API, so a real version needs a third-party availability
API. Before choosing one: compare a handful of its results against the IRCTC site,
check its rate limits and price per call, and read its terms.

1. Implement the three functions in `lib/providers/custom.js`. Their return shapes
   are documented in the file.
2. Set `PROVIDER=custom`, `RAIL_API_BASE` and `RAIL_API_KEY`.

Nothing else in the app changes. Do not automate bookings or bypass IRCTC's
captchas.

## Known limits

- IRCTC cannot be prefilled from a link, so "Open IRCTC" just opens its search page
  and the detail sheet shows what to enter.
- Mock routes, distances and fares are illustrative only.
- The Redis cache code has not been tested against a live Upstash database.
