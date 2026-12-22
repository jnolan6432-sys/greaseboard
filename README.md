# Greaseboard

A texting-style work log for a fuel delivery driver. You type entries the way you'd text them; the app confirms each one, keeps working with no signal, and writes everything to the **Fuel work log** Google Sheet.

- **The app** (this repo, hosted on GitHub Pages) runs on the phone and saves entries there first.
- **The backend** (`apps-script/`) lives inside the Google Sheet and writes the rows.
- **Claude** reads only the entries the phone can't. Your API key stays in the Sheet's script settings, never in this repo.

## One-time setup

### 1. Put the backend in the Sheet (about 10 minutes, easiest on a computer)

1. Open the **Fuel work log** sheet. Menu: **Extensions → Apps Script**.
2. In the editor, click `Code.gs` and replace everything in it with the contents of [`apps-script/Code.gs`](apps-script/Code.gs).
3. Click **+** next to *Files* → **Script**, name it `Core`, and paste the contents of [`apps-script/Core.gs`](apps-script/Core.gs).
4. Click the gear (**Project Settings**) → scroll to **Script properties** → **Add script property** twice:
   - `PIN` = a number you'll type into the app (4–6 digits)
   - `ANTHROPIC_API_KEY` = your key from console.anthropic.com (starts with `sk-ant-`)
5. Back in the editor, pick `testSetup` in the function menu and click **Run**. Approve the permissions Google asks for (it's your own script). The log should show `PIN set: true` and `API key set: true`.
6. Click **Deploy → New deployment** → gear icon → **Web app**:
   - *Execute as*: **Me**
   - *Who has access*: **Anyone**
   - Click **Deploy**, then copy the **Web app URL** (ends in `/exec`).

"Anyone" means anyone with that URL *and* your PIN. The app never shows either one.

### 2. Turn on hosting (once)

On github.com, open the `greaseboard` repo → **Settings** → **Pages**. Under *Build and deployment*, set *Source* to **Deploy from a branch**, *Branch* to **main** and **/ (root)**, then **Save**. The site is live a minute or two later.

### 3. Install the app on your phone

1. In Chrome on your phone, open **https://jnolan6432-sys.github.io/greaseboard/**
2. Paste the Web app URL and your PIN, then tap **Save and connect**.
3. Chrome menu (⋮) → **Add to Home screen** → **Install**. It now opens like an app and works offline.

### 4. Before real use

Delete the rows marked `Example` in the sheet's Events, Clients and Client tanks tabs, then set your actual tank levels in the app, e.g. `set t1 to 0 or`, `set t2 to 0 unl`, `set t3 to 0 or`.

## The three pages

Left to right: **Fuel · Terminal · Itinerary**. Swipe to move between them; the page follows your finger.

- **Terminal:** one day at a time. The keyboard's return key starts a new line; only the orange Send button sends. Lines that each read on their own go in as separate entries; lines that belong together (a new client on one line, the address on the next) go in as one. The chip at the top opens the previous day. It only jumps to the newest entry after you send or answer something.
- **Fuel:** the wagon's three tanks (cab to rear) with the DS hose on the left and CS on the right, every price tier, and today's clock and mileage. **View day log** at the bottom opens the company's day log full screen (✕ top right to close): fuel before loading, each load, total to account for, retained, billed, total accounted for, and over / short per fuel, plus mileage start and end. Over / short is 0 when every gallon is accounted for; it only moves when a `set tN to …` reading doesn't match the log, or a hose cycle moves fuel between tanks of different fuels. Loads more than 45 minutes apart count as separate loads.
- **Itinerary:** the itinerary on top, then the search box and the client list. Tap a client to add a stop, › to open their card. Navigate goes to the client's plus code if there is one, otherwise their map pin, otherwise the address (the address stays on file for receipts). A stop drops off when you log a sale to that client; stops without a sale carry over. Stops are ordered as a counterclockwise loop from the shop (east of US-97 going north, west of it coming back), and you can drag ≡ to change the order.

A delivery through a hose that held another fuel never asks anything: the tank drops by the gallons sold, the hose takes the new fuel, and the confirmation notes that about 10 gal of the old fuel went into the client's tank. If you pumped it back instead, log that first with `cycle`.

Totals are rounded the company way: every decimal counts, then the cents round up only when the third decimal is 6–9.

## Updating the backend later

After changing `Code.gs` or `Core.gs`: paste both files in again, then **Deploy → Manage deployments → ✎ → Version: New version → Deploy**. The URL stays the same. If Google asks for permission again (the backend now looks up client addresses on the map), run `testSetup` once and approve it.

## What you can type

| Entry | Example |
|---|---|
| Clock in/out | `clock` |
| Mileage (start/end worked out from the day) | `188 mileage 263673.5` · `end 188 mileage 263720.1` |
| Load the wagon | `200 unl to t2` |
| Delivery | `cs 100 hf2 to haystack $678.90` (add `t3` to pick the tank yourself) |
| Delivery at a dispatch price | `cs 100 hf2 to haystack @5.10` (marked Custom price) |
| Cycle a hose (push what's in it back into its tank) | `cycle cs into t1 with t3` · `cycle cs t3 to t1` · `cycle cs to t1 from t3` (adds the hose's gallons to T1, draws them from T3; add a number for the meter reading) |
| New client | `new client Palmer - Shop` · `new client John Smith 38225 Merrill Rd, Brothers. phone 541-555-0100. charge to Big Foot Rentals` (address, phone, plus code, gate and billing are picked out; the rest goes in notes). Tap **Open … ›** to see the card. |
| Plus code | `haystack plus code: 84MXVJ89+J2` (or `haystack pin 84MXVJ89+J2`) |
| How much a hose holds | `ds holds 11` |
| Pin a client to where you're standing | `haystack pin here` (or 📍 on the client card) |
| Set a tank by hand (break in the chain) | `set t1 to 200 or` |
| Set a hose by hand | `set ds to k` |
| Note | `note haystack or tank is red` |
| Client details | `haystack address: 4410 Fivemile Rd, Terrebonne` · `haystack phone: …` (gate codes go in a note) |
| Tank details | `haystack or tank capacity: 500` · `haystack or tank status: keep fill` (every tank is will-call unless you say so) |
| Second tank, same product | `add tank haystack or` |
| Vehicles | `add vehicle pickup` · `pickup unit #: 214` |
| Work (pickup or one-ton, not a tank wagon) | `pickup drop off 2 cases DEF at the shop` · `one ton pick up oil order at the dalles` |
| Price update | `price hf1 6.019 5.979 5.939` · `unl prices 4.999, 4.959, 4.919` |

Anything else is read by Claude when you have signal, and the confirmation shows how it was read. If it still doesn't match one of these, you get **Line not recognized** and nothing is saved.

## Development

```
node test/core.test.js       # the parser on real example entries
node test/backend.test.js    # Code.gs against an in-memory sheet
node test/route.test.js      # itinerary stop order
node test/mockserver.js      # app + fake backend at http://localhost:8765 (URL …/exec, PIN 4321)
```

`apps-script/Core.gs` is a copy of `core.js`; run `cp core.js apps-script/Core.gs` after editing it.
