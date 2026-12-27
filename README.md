# WingStats

A Wingspan board game score tracking application with OCR-powered scorecard parsing via Discord bot integration.

Everything runs on Cloudflare as one Worker project:

- **Website and API**: Next.js app running on a Worker via [vinext](https://github.com/cloudflare/vinext) (`src/`, entry in `worker/index.ts`)
- **Database**: Cloudflare D1 (SQLite) with schema in `migrations/`. Player name mappings live here too, in `player_aliases`.
- **ScoreBird**: Python OCR service for parsing scorecards (`scorebird-service/`). It runs as a Cloudflare Container that starts on demand and sleeps after 5 idle minutes.
- **Discord bot**: discord.py bot (`discord-bot/`) in a small always-on Container, kept awake by a 5-minute cron ping. It goes through the site's API for parsing, stats and registration.

```
Discord ──▶ Discord Bot container ──▶ /api/*  ◀── Browser
                                          │
                          Worker (vinext) ├──▶ D1
                                          └──▶ ScoreBird container (on demand)
```

## Local Development

### Prerequisites

- Node.js 22+
- Docker, only if you want to run the ScoreBird and bot containers locally

### Run the site

```bash
npm install
NO_CONTAINERS=1 npm run dev
```

The app runs at http://localhost:3001 against a local D1 database. Image parsing needs the ScoreBird container, so drop `NO_CONTAINERS=1` when Docker is running.

### Set up the local database

With the dev server running, apply the migrations through the local explorer:

```bash
for f in migrations/*.sql; do
  python3 -c "import json,sys;print(json.dumps({'sql':open(sys.argv[1]).read()}))" "$f" |
    curl -s -X POST http://localhost:3001/cdn-cgi/local/explorer/api/d1/database/DB-wingstats/raw \
      -H 'Content-Type: application/json' -d @- > /dev/null
done
```

### Local secrets

Create `.dev.vars` (git-ignored) for anything the bot or register endpoint needs locally:

```env
BOT_API_KEY=any-local-value
DISCORD_BOT_TOKEN=your-discord-bot-token
GIPHY_API_KEY=optional
```

## Deployment

Containers require the **Workers Paid** plan ($5/month). Expected total is about $6–7/month.

### First deploy

1. Log in and deploy. This creates the Worker, the D1 database and both containers:
   ```bash
   npx cf auth login
   npm run deploy
   ```
2. Get the D1 database ID (`npx cf d1 list`), then apply the schema and player seed:
   ```bash
   D1_DATABASE_ID=<id> npm run db:migrate
   ```
3. Set the secrets. `BOT_API_KEY` is any long random string shared by the Worker and the bot:
   ```bash
   npx cf workers secrets update DISCORD_BOT_TOKEN
   npx cf workers secrets update BOT_API_KEY
   npx cf workers secrets update GIPHY_API_KEY
   ```
4. Point `wingstats.beatty.codes` at the Worker as a custom domain.

### Import existing games from DynamoDB (one time)

```bash
AWS_REGION=us-east-1 npx tsx scripts/export-dynamo-to-d1.ts > dynamo-export.sql
npx cf d1 raw <D1_DATABASE_ID> --sql "$(cat dynamo-export.sql)"
```

The export only reads from DynamoDB and uses `INSERT OR IGNORE`, so it's safe to re-run.

### Automatic deploys (Workers Builds)

Cloudflare builds and deploys on every push to `main` through its GitHub integration. To set it up (once, after the first deploy):

1. In the Cloudflare dashboard, open **Workers & Pages → wingstats → Settings → Build** and connect this GitHub repository.
2. Use these settings:

   | Setting | Value |
   |---------|-------|
   | Production branch | `main` |
   | Build command | *(empty: the deploy command builds)* |
   | Deploy command | `npx cf d1 migrations apply $D1_DATABASE_ID && npm run deploy` |
   | Non-production branch builds | Off (Workers with Containers get no preview URLs) |
   | Build variable `D1_DATABASE_ID` | The D1 database ID |

The deploy command applies any new D1 migrations, then builds the site and the Discord bot's image and rolls them out.

#### Updating ScoreBird

The ScoreBird image isn't rebuilt on deploy; `cloudflare.config.ts` pins one that's already in Cloudflare's registry. After changing `scorebird-service/` or the ScoreBird repo, push a new image with Docker running, then put the digest it prints in `cloudflare.config.ts` and deploy:

```bash
docker build --platform linux/amd64 --no-cache -t wingstats-scorebird:$(date +%Y%m%d) scorebird-service
npx cf containers push -t wingstats-scorebird:$(date +%Y%m%d)
```

## Discord Bot Commands

- **@WingStats + image**: parse a Wingspan scorecard and record the game
- `/stats <player>`: get stats for a player
- `/leaderboard`: show the top 10 players
- `/odds @a @b [@c @d @e]`: each player's chance to win tonight (or type names in `others`)

Play-money betting (seeds). Each calendar month is a season: everyone starts with 1,000, the top bankroll at month's end is champion, and everyone resets.

- `/play [@a @b ...] [stake] [others] [minutes]`: get a game going. Tagged people can join or decline; tag nobody and anyone can join. Once two or more are in, anyone who's in can press Start game, which opens betting on whoever joined. Show bets lists the odds the game would open with, just to whoever pressed it. A lobby nobody starts closes after 15 minutes. With a `stake`, everyone who joins puts it in and the top scorer takes the pot (ties split it). Names typed in `others` are in automatically but not in the pot. The started post has a button per player for quick bets on the winner and a "lock of the night". Bets lock after 10 minutes (or `minutes`), and the bot posts when they do
- `/bet <stake> <pick1> [pick2-4]`: bet on any line from the board; start typing to search. Two or more picks make a parlay. Search "futures" for month-long bets (top rating, most games, most wins)
- `/futures`: this month's futures board
- `/lock`: close betting early
- `/mybets`: your seeds, stats, achievements and recent bets
- `/seeds`: this season's standings
- `/bailout`: back up to 100 seeds if you're broke, once a day

Lines move as bets come in. Players at a table can only bet on themselves (to win, their points over, their side of spreads and head-to-heads). Bets and pots settle automatically when that lineup's scoresheet is uploaded, and the bot posts the results with the biggest winner, longshot and worst beat. Tables with no game are voided after 12 hours and stakes refunded. The web board is at `/odds?table=N`, and standings, futures, champions and achievements are at `/bets`.
- `/recent [count]`: show recent games
- `/register <name>`: register your Discord username to a Wingspan name
- `/mynames`: show your registered Wingspan names
