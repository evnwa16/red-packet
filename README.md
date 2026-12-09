# 🧧 Red packet

A little website with a Chinese red packet (红包). Tap it: it shakes, the gold seal spins off, the flap opens, a letter rises out with a New Year greeting, and gold 招財進寶 coins rain across the whole screen.

Every time someone opens it, **you get a push notification on your phone** with the time, their device, and an approximate location.

- No database, no npm dependencies. Static page + one tiny serverless function (`api/open.js`).
- Anyone can open it, as many times as they like. Refreshing a lot won't spam you (one notification per device per 15 seconds), and repeat opens say "opened again (3×)".

## Notifications (ntfy, free)

1. Install **ntfy** on your phone ([iOS](https://apps.apple.com/app/ntfy/id1625396347) / [Android](https://play.google.com/store/apps/details?id=io.heckel.ntfy)).
2. Tap **+** and subscribe to a topic with a long random name, e.g. `redpacket-7f3k9q2m8x`. Anyone who knows the name can read it, so don't use something guessable.
3. Set `NOTIFY_URL=https://ntfy.sh/<that topic>`.

A Discord webhook URL works as `NOTIFY_URL` too.

## Run locally

```bash
cp .env.example .env    # set NOTIFY_URL
npm start
```

Open http://localhost:3000.

## Deploy (Vercel, free)

```bash
npx vercel            # first time: sign in, accept defaults
npx vercel env add NOTIFY_URL production
npx vercel env add NOTIFY_TIMEZONE production
npx vercel --prod
```

Or import the GitHub repo at <https://vercel.com/new> and add the variables there. No build settings needed: `public/` is served as the site and `api/open.js` becomes `/api/open`.

## Customize

The greeting is in `public/index.html` (search for `祝您和家人`).
