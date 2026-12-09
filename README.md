# 🧧 One-time red packet

A tiny website with a Chinese red packet (红包). Tap it, it opens, and the **first person** to claim it gets the money in PayPal. After that it's gone for everyone: refreshing, reopening, another device or incognito all show "already opened".

- No dependencies. Just Node 18+.
- One-time use is enforced **on the server**: the claim is checked and saved to disk in one step before any money moves. Two people tapping at the same moment can't both win.
- Two payout modes:
  - `manual` (default): the winner enters their PayPal email, you get notified, and you send the money yourself.
  - `paypal`: the server sends the money automatically through the [PayPal Payouts API](https://developer.paypal.com/docs/payouts/).
- `/admin` page (password-protected): see who claimed, mark as sent, reset for a new packet.

## Run it locally

```bash
cp .env.example .env    # then edit .env
npm start
```

Open http://localhost:3000. Admin is at http://localhost:3000/admin.

To test again, reset from `/admin` or delete `data/packet.json`.

## Automatic PayPal payouts

1. You need a **PayPal Business** account (upgrading a personal one is free) with **Payouts** enabled. PayPal may ask you to apply for it.
2. Go to <https://developer.paypal.com/dashboard/applications>, create an app, and copy the **Client ID** and **Secret**.
3. In `.env`: `PAYOUT_MODE=paypal`, `PAYPAL_ENV=sandbox`, and your sandbox credentials. Test with a sandbox personal account email.
4. When it works, switch to `PAYPAL_ENV=live` with your **live** credentials, and make sure your PayPal balance covers the amount plus fees.

If a payout fails (e.g. low balance), the packet stays claimed and `/admin` shows the error and the winner's email, so you can send it by hand.

## Deploy

It needs a host that runs a persistent Node server **with a persistent disk**, because the "claimed" state is stored in `data/packet.json`. Examples: Render (add a disk, set `DATA_DIR` to its mount path), Railway (add a volume), Fly.io (volume), or any VPS. Set the variables from `.env.example` in the host's environment settings.

Serverless hosts without a disk (Vercel, Netlify functions) will **forget** the claim and let it be claimed again. Don't use them as-is.

## Things to know

- Whoever opens the link first wins, including anyone it gets forwarded to.
- PayPal payouts can't be undone. The page asks for the email twice to catch typos.
- Keep `.env` secret. It's in `.gitignore`.
