"""
WingStats Discord Bot
Allows users to submit Wingspan scorecard screenshots via Discord.
Tag the bot with an image attachment to parse and record a game.
"""

import asyncio
import base64
import os
import time
import random
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional
from urllib.parse import quote

import aiohttp
import discord
from aiohttp import web
from discord import app_commands
from dotenv import load_dotenv

# Load environment variables from .env file
load_dotenv(Path(__file__).parent / ".env")

# Configuration from environment variables
DISCORD_TOKEN = os.getenv("DISCORD_BOT_TOKEN", "")
API_BASE_URL = os.getenv("API_BASE_URL", "http://localhost:3001/api")
# Shared secret for write endpoints such as /api/players/register.
BOT_API_KEY = os.getenv("BOT_API_KEY", "")
# Port for the health endpoint the Cloudflare Worker pings to keep this container awake.
HEALTH_PORT = int(os.getenv("HEALTH_PORT", "8080"))
# How long to cache the player list fetched from the API.
PLAYER_CACHE_SECONDS = 300
SITE_BASE_URL = os.getenv("SITE_BASE_URL", "https://wingstats.beatty.codes")
GIPHY_API_KEY = os.getenv("GIPHY_API_KEY", "")
# Slash commands are registered for this server only, so changes show up as
# soon as the bot restarts (global commands can take up to an hour).
GUILD_ID = int(os.getenv("DISCORD_GUILD_ID", "993961947483615433"))


def american_odds(probability: float) -> str:
    """American odds for a probability, e.g. 0.6 -> -150, 0.25 -> +300."""
    q = min(max(probability, 0.01), 0.99)
    return f"-{round(100 * q / (1 - q))}" if q >= 0.5 else f"+{round(100 * (1 - q) / q)}"

# Discord intents
intents = discord.Intents.default()
intents.message_content = True
intents.messages = True
intents.members = True  # Required to look up guild members for pings


class WingStatsBot(discord.Client):
    def __init__(self):
        super().__init__(intents=intents)
        self.tree = app_commands.CommandTree(self)
        # {discord_username: {"wingspan name": [...]}}, loaded from the WingStats API
        self.player_mappings: dict[str, dict] = {}
        self._mappings_loaded_at = 0.0

    async def refresh_player_mappings(self, force: bool = False):
        """Load Discord username to Wingspan name mappings from the API (cached)."""
        if not force and time.monotonic() - self._mappings_loaded_at < PLAYER_CACHE_SECONDS:
            return
        try:
            async with aiohttp.ClientSession() as session:
                async with session.get(
                    f"{API_BASE_URL}/players/names",
                    timeout=aiohttp.ClientTimeout(total=15)
                ) as resp:
                    resp.raise_for_status()
                    data = await resp.json()
            self.player_mappings = {
                p["discord"]: {"wingspan name": p["wingspanNames"]}
                for p in data.get("players", [])
            }
            self._mappings_loaded_at = time.monotonic()
            print(f"Loaded {len(self.player_mappings)} player mappings")
        except Exception as e:
            print(f"Failed to load player mappings: {e}")

    def get_wingspan_names(self, discord_username: str) -> list[str]:
        """Get Wingspan names for a Discord user."""
        # Normalize username (lowercase, no leading dots)
        normalized = discord_username.lower().lstrip(".")

        for key, value in self.player_mappings.items():
            if key.lower().lstrip(".") == normalized:
                return value.get("wingspan name", [])
        return []

    def find_best_player_match(self, parsed_name: str) -> Optional[str]:
        """
        Try to match a parsed player name to a known Wingspan name.
        Returns the canonical name if found, otherwise the original.
        """
        parsed_lower = parsed_name.lower().strip()

        for discord_user, data in self.player_mappings.items():
            wingspan_names = data.get("wingspan name", [])
            for ws_name in wingspan_names:
                if ws_name.lower() == parsed_lower:
                    # Return the first (canonical) Wingspan name
                    return wingspan_names[0]

        return parsed_name

    def get_discord_username_for_wingspan_name(self, wingspan_name: str) -> Optional[str]:
        """
        Reverse lookup: find Discord username from a Wingspan name.
        """
        ws_lower = wingspan_name.lower().strip()

        for discord_user, data in self.player_mappings.items():
            wingspan_names = data.get("wingspan name", [])
            for ws_name in wingspan_names:
                if ws_name.lower() == ws_lower:
                    return discord_user

        return None

    async def setup_hook(self):
        """Called when bot is ready, syncs slash commands."""
        await start_health_server()
        await self.refresh_player_mappings(force=True)
        self.loop.create_task(announce_locks_loop())
        guild = discord.Object(id=GUILD_ID)
        self.tree.copy_global_to(guild=guild)
        await self.tree.sync(guild=guild)
        # Remove the old global copies so each command shows up once
        self.tree.clear_commands(guild=None)
        await self.tree.sync()
        print("Slash commands synced!")


async def start_health_server():
    """Tiny HTTP server so the Cloudflare Worker can check (and keep alive) this container."""
    async def health(_request):
        connected = bot.is_ready() and not bot.is_closed()
        return web.json_response({"status": "ok" if connected else "starting"})

    app = web.Application()
    app.router.add_get("/health", health)
    runner = web.AppRunner(app)
    await runner.setup()
    await web.TCPSite(runner, "0.0.0.0", HEALTH_PORT).start()
    print(f"Health server listening on :{HEALTH_PORT}")


bot = WingStatsBot()


@bot.event
async def on_ready():
    print(f"Logged in as {bot.user} (ID: {bot.user.id})")
    print(f"API Base URL: {API_BASE_URL}")
    print(f"Giphy API Key: {'configured' if GIPHY_API_KEY else 'NOT SET'}")
    print("------")


@bot.event
async def on_message(message: discord.Message):
    # Ignore messages from the bot itself
    if message.author == bot.user:
        return

    # Check if bot is mentioned
    if bot.user not in message.mentions:
        return

    # Check for image attachments in the current message
    image_attachments = [
        att for att in message.attachments
        if att.content_type and att.content_type.startswith("image/")
    ]

    # If no images in current message, check if replying to a message with images
    if not image_attachments and message.reference:
        try:
            # Fetch the referenced (replied-to) message
            referenced_msg = await message.channel.fetch_message(message.reference.message_id)
            image_attachments = [
                att for att in referenced_msg.attachments
                if att.content_type and att.content_type.startswith("image/")
            ]
        except discord.NotFound:
            pass  # Referenced message was deleted

    if not image_attachments:
        await message.reply(
            "Please attach a Wingspan scorecard image when tagging me!\n"
            "You can also reply to a message that has a scorecard image."
        )
        return

    # Process the first image
    attachment = image_attachments[0]

    # Send initial response
    processing_msg = await message.reply("Parsing scorecard... please wait.")

    try:
        async with aiohttp.ClientSession() as session:
            # Download the image
            async with session.get(attachment.url) as resp:
                if resp.status != 200:
                    await processing_msg.edit(content="Failed to download image.")
                    return
                image_bytes = await resp.read()

            # Convert to base64
            image_b64 = base64.b64encode(image_bytes).decode("utf-8")

            # Parse with ScoreBird through the WingStats API
            async with session.post(
                f"{API_BASE_URL}/parse",
                json={"image": image_b64},
                timeout=aiohttp.ClientTimeout(total=90)  # first parse after idle waits for the container to start
            ) as resp:
                if resp.status != 200:
                    error_text = await resp.text()
                    await processing_msg.edit(
                        content=f"ScoreBird parsing failed: {error_text}"
                    )
                    return
                parse_result = await resp.json()

            if not parse_result.get("success"):
                error_detail = parse_result.get("error") or "Unknown error"
                await processing_msg.edit(
                    content=f"Could not parse the scorecard: {error_detail}"
                )
                return

            # Player names come back already mapped to each player's canonical Wingspan name
            players = parse_result.get("players", [])
            winners = parse_result.get("winners", [])

            if not players:
                await processing_msg.edit(
                    content="No players found in the scorecard. Is this a valid Wingspan score screen?"
                )
                return

            await bot.refresh_player_mappings()

            score_keys = ["birds", "bonus", "endOfRound", "eggs", "cachedFood", "tuckedCards", "nectar", "duetTokens"]
            api_players = [
                {"name": player["name"], **{k: player.get(k) or 0 for k in score_keys}}
                for player in players
            ]

            # Check for players whose score details failed to parse
            manual_entry_players = []
            for player, api_player in zip(players, api_players):
                total = player.get("total", 0)
                detail_sum = sum(api_player[k] for k in score_keys)
                if total > 0 and detail_sum == 0:
                    manual_entry_players.append(player["name"])

            # Create the game via API
            game_data = {
                "playedAt": datetime.now(timezone.utc).isoformat(),
                "players": api_players,
                "uploadedBy": f"Discord:{message.author.name}",
            }

            async with session.post(
                f"{API_BASE_URL}/games",
                json=game_data,
                timeout=aiohttp.ClientTimeout(total=30)
            ) as resp:
                if resp.status not in (200, 201):
                    error_text = await resp.text()
                    await processing_msg.edit(
                        content=f"Failed to save game: {error_text}"
                    )
                    return
                game_response = await resp.json()

            game = game_response.get("game", {})
            game_id = game.get("id", "unknown")

            # Build response message
            response_lines = ["**Game Recorded!**\n"]

            # Sort players by total score descending
            sorted_players = sorted(
                players,
                key=lambda p: p.get("total", 0),
                reverse=True
            )

            # Calculate ranks with tie handling (competition ranking: 1, 1, 3)
            prev_score = None
            rank = 0
            for i, player in enumerate(sorted_players, 1):
                score = player.get('total', 0)
                if score != prev_score:
                    rank = i  # New rank when score differs
                prev_score = score

                medal = ""
                if rank == 1:
                    medal = " :first_place:"
                elif rank == 2:
                    medal = " :second_place:"
                elif rank == 3:
                    medal = " :third_place:"

                response_lines.append(
                    f"{rank}. **{player['name']}** - {score} pts{medal}"
                )

            # Ping players who scored under 100
            low_score_mentions = []
            for player in sorted_players:
                if player.get("total", 0) < 100:
                    print(f"Low score detected: {player['name']} with {player.get('total', 0)} pts")
                    discord_username = bot.get_discord_username_for_wingspan_name(player["name"])
                    if discord_username and message.guild:
                        member = discord.utils.find(
                            lambda m: m.name.lower().lstrip(".") == discord_username.lower().lstrip("."),
                            message.guild.members
                        )
                        if member:
                            low_score_mentions.append(member.mention)
                        else:
                            print(f"Could not find guild member for username: {discord_username}")
                    else:
                        print(f"No discord username mapping found for: {player['name']}")

            # Update winners list with mapped names
            mapped_winners = [bot.find_best_player_match(w) for w in winners]
            if mapped_winners:
                response_lines.append(f"\n:trophy: Winner: **{', '.join(mapped_winners)}**")

            # Elo changes from this game, biggest gain first
            rating_changes = sorted(
                game_response.get("ratingChanges") or [],
                key=lambda c: c.get("delta", 0),
                reverse=True,
            )
            if rating_changes:
                parts = [
                    f"{c['name']} {c['rating']} ({c['delta']:+d})"
                    for c in rating_changes
                ]
                response_lines.append(f":chart_with_upwards_trend: Rating: {' · '.join(parts)}")

            # Bets on this lineup's open table settle when the game is saved
            settled = game_response.get("bets")
            if settled and settled.get("bets"):
                bet_parts = []
                for b in settled["bets"]:
                    picks = " + ".join(b["legs"])
                    if b["status"] == "won":
                        bet_parts.append(f":moneybag: **{b['username']}** cashed {b['payout']} seeds ({picks})")
                    else:
                        bet_parts.append(f":x: **{b['username']}** lost {b['stake']} ({picks})")
                response_lines.append(f"\n**Table #{settled['tableId']} bets**\n" + "\n".join(bet_parts))

            game_url = f"{SITE_BASE_URL}/games/{game_id}"
            response_lines.append(f"\n:link: {game_url}")

            await processing_msg.edit(content="\n".join(response_lines))

            if manual_entry_players:
                names = ", ".join(f"**{n}**" for n in manual_entry_players)
                await message.channel.send(
                    f"\u26a0\ufe0f Score details could not be parsed for {names}. "
                    f"Please enter their scores manually: {game_url}"
                )

            print(f"Low score mentions: {len(low_score_mentions)}")
            if low_score_mentions:
                low_score_phrases = [
                    ("you almost had it buddy maybe next time", "clown"),
                    ("looks like early bird does not catch the worm", "clown"),
                    ("how disappointing!", "clown"),
                    ("did you even try?", "clown"),
                    ("the birds are crying for you", "clown"),
                    ("that's not flying, that's falling with style", "clown"),
                    ("even a penguin could score higher", "clown"),
                    ("skill issue", "clown"),
                    ("maybe try checkers instead", "clown"),
                    ("the nest egg is looking a little empty", "clown"),
                    ("were you playing with your eyes closed?", "clown"),
                    ("not your finest migration", "clown"),
                    ("even garrett could've scored better than this", "clown"),
                    ("honk honk", "clown"),
                ]
                phrase, search_term = random.choice(low_score_phrases)
                gif_url = ""
                print(f"Searching Giphy for: {search_term}")
                if GIPHY_API_KEY:
                    try:
                        async with aiohttp.ClientSession() as session:
                            params = {
                                "api_key": GIPHY_API_KEY,
                                "tag": search_term,
                                "rating": "pg-13",
                            }
                            async with session.get("https://api.giphy.com/v1/gifs/random", params=params) as resp:
                                if resp.status == 200:
                                    data = await resp.json()
                                    gif_url = data.get("data", {}).get("images", {}).get("original", {}).get("url", "")
                                else:
                                    print(f"Giphy API returned status {resp.status}: {await resp.text()}")
                    except Exception as e:
                        print(f"Error fetching GIF from Giphy: {e}")
                msg = f"{' '.join(low_score_mentions)} {phrase}"
                if gif_url:
                    msg += f"\n{gif_url}"
                    print(f"Sending GIF: {gif_url}")
                else:
                    print("No GIF URL obtained, sending message without GIF")
                await message.channel.send(msg)

    except asyncio.TimeoutError:
        await processing_msg.edit(content="Request timed out. Please try again.")
    except Exception as e:
        print(f"Error processing scorecard: {e}")
        await processing_msg.edit(content=f"An error occurred: {str(e)}")


# Slash Commands

@bot.tree.command(name="stats", description="Get stats for a player")
@app_commands.describe(
    user="Tag a Discord user to see their stats",
    player_name="Or type a player name (Discord username or Wingspan name)"
)
async def stats_command(
    interaction: discord.Interaction,
    user: Optional[discord.User] = None,
    player_name: Optional[str] = None
):
    await interaction.response.defer()

    # Determine lookup name from user mention, player_name string, or default to self
    if user:
        # Discord user was tagged - use their username
        lookup_name = user.name.lower()
    elif player_name:
        lookup_name = player_name
        # Strip @ prefix if someone typed it manually
        if lookup_name.startswith("@"):
            lookup_name = lookup_name[1:]
        # Handle Discord mention format <@123456789>
        if lookup_name.startswith("<@") and lookup_name.endswith(">"):
            # Can't resolve ID to username without API call, ask user to use the user parameter
            await interaction.followup.send(
                "Please use the `user` parameter to tag a Discord user, "
                "or type their username/Wingspan name directly."
            )
            return
    else:
        # Default to the command user's Discord username
        lookup_name = interaction.user.name.lower()

    try:
        async with aiohttp.ClientSession() as session:
            async with session.get(
                f"{API_BASE_URL}/players/{quote(lookup_name, safe='')}",
                timeout=aiohttp.ClientTimeout(total=30)
            ) as resp:
                if resp.status == 404:
                    if player_name:
                        await interaction.followup.send(f"Player '{player_name}' not found.")
                    else:
                        await interaction.followup.send(
                            "No stats found for your Discord account. "
                            "Use `/register <wingspan_name>` to link your Wingspan name."
                        )
                    return
                if resp.status != 200:
                    await interaction.followup.send("Failed to fetch player stats.")
                    return
                data = await resp.json()

        stats = data.get("stats", {})
        identity = data.get("identity", {})

        # Use Discord username if registered, otherwise the player name
        display_name = identity.get("discordUsername") or stats.get("playerName", lookup_name)
        aliases = identity.get("wingspanNames", [])

        embed = discord.Embed(
            title=f"Stats for {display_name}",
            color=discord.Color.blue()
        )

        # Show aliases if registered with multiple names
        if len(aliases) > 1:
            embed.description = f"*Accounts: {', '.join(aliases)}*"

        embed.add_field(name="Games Played", value=stats.get("gamesPlayed", 0), inline=True)
        embed.add_field(name="Wins", value=stats.get("totalWins", 0), inline=True)

        win_rate = stats.get("winRate", 0)
        # winRate comes as a decimal (0.0-1.0), convert to percentage
        win_rate_pct = win_rate * 100 if win_rate <= 1 else win_rate
        embed.add_field(name="Win Rate", value=f"{win_rate_pct:.1f}%", inline=True)

        embed.add_field(name="Avg Score", value=f"{stats.get('averageScore', 0):.1f}", inline=True)
        embed.add_field(name="High Score", value=stats.get("highScore", 0), inline=True)
        embed.add_field(name="Low Score", value=stats.get("lowScore", 0), inline=True)

        await interaction.followup.send(embed=embed)

    except Exception as e:
        await interaction.followup.send(f"Error fetching stats: {str(e)}")


@bot.tree.command(name="odds", description="Who's favored tonight? Each player's chance to win")
@app_commands.describe(
    player1="First player",
    player2="Second player",
    player3="Third player (optional)",
    player4="Fourth player (optional)",
    player5="Fifth player (optional)",
    others="Or type names, comma-separated (Discord usernames or Wingspan names)",
)
async def odds_command(
    interaction: discord.Interaction,
    player1: Optional[discord.User] = None,
    player2: Optional[discord.User] = None,
    player3: Optional[discord.User] = None,
    player4: Optional[discord.User] = None,
    player5: Optional[discord.User] = None,
    others: Optional[str] = None,
):
    await interaction.response.defer()

    names = [u.name.lower() for u in (player1, player2, player3, player4, player5) if u]
    if others:
        names += [n.strip().lstrip("@") for n in others.split(",") if n.strip()]
    # Keep order, drop repeats
    names = list(dict.fromkeys(names))

    if len(names) < 2:
        await interaction.followup.send("Pick at least two players, e.g. `/odds player1:@alex player2:@sam`.")
        return
    if len(names) > 5:
        await interaction.followup.send("Wingspan seats at most 5 players.")
        return

    try:
        async with aiohttp.ClientSession() as session:
            async with session.get(
                f"{API_BASE_URL}/odds",
                params={"players": ",".join(names)},
                timeout=aiohttp.ClientTimeout(total=30),
            ) as resp:
                data = await resp.json()
                if resp.status != 200:
                    await interaction.followup.send(data.get("error", "Failed to compute odds."))
                    return

        players = data.get("players", [])
        medals = [":first_place:", ":second_place:", ":third_place:"]
        lines = []
        for i, p in enumerate(players):
            filled = round(p["winChance"] / 10)
            bar = "█" * filled + "░" * (10 - filled)
            if p["games"] == 0:
                note = "no games yet"
            else:
                note = f"{p['rating']}{'?' if p['provisional'] else ''}"
            prefix = medals[i] if i < len(medals) else "▫️"
            american = american_odds(p["winChance"] / 100)
            lines.append(f"{prefix} **{p['name']}** `{bar}` **{p['winChance']}%** · {american} ({note})")

        fav = players[0]
        embed = discord.Embed(
            title=f"Matchup odds: {fav['name']} is the favorite",
            description="\n".join(lines),
            color=discord.Color.gold(),
        )

        same = data.get("sameTableGames", 0)
        if same:
            record = " · ".join(f"{p['name']} {p['together']['wins']}" for p in players)
            embed.add_field(
                name=f"This exact table: {same} {'game' if same == 1 else 'games'}",
                value=f"Wins: {record}",
                inline=False,
            )
        else:
            embed.add_field(name="This exact table", value="First time with this lineup!", inline=False)

        footer = "Tap the title for the full betting board"
        if any(p["provisional"] for p in players):
            footer = "? = under 10 games, so that rating is still settling · " + footer
        embed.set_footer(text=footer)

        page_names = ",".join(quote(p["name"], safe="") for p in players)
        embed.url = f"{SITE_BASE_URL}/odds?players={page_names}"

        await interaction.followup.send(embed=embed)

    except Exception as e:
        await interaction.followup.send(f"Error computing odds: {str(e)}")



# ============================================
# Betting: play-money seeds on the sportsbook board
# ============================================

_tables_cache: dict = {"at": 0.0, "tables": []}


async def bettable_tables(force: bool = False) -> list:
    """Tables taking bets, newest first. Cached briefly for autocomplete."""
    if not force and time.time() - _tables_cache["at"] < 15:
        return _tables_cache["tables"]
    async with aiohttp.ClientSession() as session:
        async with session.get(f"{API_BASE_URL}/tables", timeout=aiohttp.ClientTimeout(total=15)) as resp:
            tables = (await resp.json()).get("tables", []) if resp.status == 200 else []
    _tables_cache.update(at=time.time(), tables=tables)
    return tables


async def bot_api(method: str, path: str, payload: Optional[dict] = None) -> tuple[int, dict]:
    """Call an API route that requires the bot's key."""
    async with aiohttp.ClientSession() as session:
        async with session.request(
            method,
            f"{API_BASE_URL}{path}",
            json=payload,
            headers={"Authorization": f"Bearer {BOT_API_KEY}"},
            timeout=aiohttp.ClientTimeout(total=30),
        ) as resp:
            try:
                data = await resp.json()
            except Exception:
                data = {"error": await resp.text()}
            return resp.status, data


def table_url(table_id: int) -> str:
    return f"{SITE_BASE_URL}/odds?table={table_id}"


def table_names(table: dict) -> str:
    return " vs ".join(p["name"] for p in table["board"]["players"])


@bot.tree.command(name="startgame", description="Starting a game? Open betting so everyone can get their bets in")
@app_commands.describe(
    player1="First player",
    player2="Second player",
    player3="Third player (optional)",
    player4="Fourth player (optional)",
    player5="Fifth player (optional)",
    others="Or type names, comma-separated",
    minutes="Minutes until bets lock (default 10)",
)
async def startgame_command(
    interaction: discord.Interaction,
    player1: Optional[discord.User] = None,
    player2: Optional[discord.User] = None,
    player3: Optional[discord.User] = None,
    player4: Optional[discord.User] = None,
    player5: Optional[discord.User] = None,
    others: Optional[str] = None,
    minutes: Optional[app_commands.Range[int, 1, 120]] = None,
):
    await interaction.response.defer()
    names = [u.name.lower() for u in (player1, player2, player3, player4, player5) if u]
    if others:
        names += [n.strip().lstrip("@") for n in others.split(",") if n.strip()]
    names = list(dict.fromkeys(names))

    status, data = await bot_api("POST", "/tables", {
        "createdBy": interaction.user.name,
        "players": names,
        "lockMinutes": minutes or 10,
        "channelId": str(interaction.channel_id) if interaction.channel_id else None,
    })
    if status not in (200, 201):
        await interaction.followup.send(data.get("error", "Couldn't open the table."))
        return
    _tables_cache["at"] = 0  # new table: refresh autocomplete

    table = data["table"]
    board = table["board"]
    locks = int(datetime.fromisoformat(table["locksAt"].replace("Z", "+00:00")).timestamp())
    winner = next(m for m in board["markets"] if m["id"] == "winner")
    lines = [f"**{s['label']}** {american_odds(s['probability'])}" for s in winner["selections"]]

    def first(market_id: str):
        return next((m for m in board["markets"] if m["id"] == market_id), None)

    extras = []
    for market_id in ("table-total", "top-score", "any-150"):
        m = first(market_id)
        if m:
            s0 = m["selections"][0]
            extras.append(f"{m['title']}: {s0['label']} {american_odds(s0['probability'])}")

    embed = discord.Embed(
        title=f":game_die: Game starting! Table #{table['id']}: {table_names(table)}",
        url=table_url(table["id"]),
        description=(
            ("This lineup already had a table open, so bet on this one.\n\n" if data.get("existing") else "")
            + "**To win**\n" + "\n".join(lines)
            + "\n\n" + "\n".join(extras)
            + f"\n\nBets lock <t:{locks}:R>. Use `/bet` to get yours in, or tap the title for the full board."
        ),
        color=discord.Color.green(),
    )
    embed.set_footer(text="Play money only. Everyone starts with 1,000 seeds.")
    # Ping the players who were tagged so they see it
    mentions = " ".join(u.mention for u in (player1, player2, player3, player4, player5) if u)
    await interaction.followup.send(content=mentions or None, embed=embed)


async def announce_locks_loop():
    """Post in the table's channel when betting closes on its own timer."""
    await bot.wait_until_ready()
    while not bot.is_closed():
        try:
            status, data = await bot_api("GET", "/tables/locked")
            for table in data.get("tables", []) if status == 200 else []:
                channel = None
                if table.get("channelId"):
                    channel = bot.get_channel(int(table["channelId"]))
                    if channel is None:
                        try:
                            channel = await bot.fetch_channel(int(table["channelId"]))
                        except discord.HTTPException:
                            channel = None
                if channel is not None:
                    bets = table["bets"]
                    staked = sum(b["stake"] for b in bets)
                    await channel.send(
                        f":lock: Bets are locked on table #{table['id']} ({table_names(table)}): "
                        f"{len(bets)} {'bet' if len(bets) == 1 else 'bets'}, {staked} seeds riding. "
                        f"Good luck! Everything settles when the scoresheet is uploaded."
                    )
                await bot_api("POST", "/tables/locked", {"id": table["id"]})
                _tables_cache["at"] = 0
        except Exception as e:  # keep the loop alive through API hiccups
            print(f"announce_locks_loop error: {e}")
        await asyncio.sleep(30)


async def selection_autocomplete(interaction: discord.Interaction, current: str) -> list[app_commands.Choice[str]]:
    """Lines from the table being bet on, filtered by what's typed."""
    try:
        tables = await bettable_tables()
    except Exception:
        return []
    table_id = getattr(interaction.namespace, "table", None)
    table = next((t for t in tables if t["id"] == table_id), None) if table_id else (tables[0] if tables else None)
    if not table:
        return []
    needle = current.lower().strip()
    choices = []
    for m in table["board"]["markets"]:
        for s in m["selections"]:
            name = f"{m['title']}: {s['label']} ({american_odds(s['probability'])})"
            if needle and needle not in name.lower():
                continue
            choices.append(app_commands.Choice(name=name[:100], value=s["id"][:100]))
            if len(choices) == 25:
                return choices
    return choices


@bot.tree.command(name="bet", description="Bet seeds on the open table (add picks 2-4 for a parlay)")
@app_commands.describe(
    stake="Seeds to bet",
    pick1="A line to bet on (start typing to search)",
    pick2="Parlay leg (optional)",
    pick3="Parlay leg (optional)",
    pick4="Parlay leg (optional)",
    table="Table number, if more than one is open",
)
@app_commands.autocomplete(pick1=selection_autocomplete, pick2=selection_autocomplete, pick3=selection_autocomplete, pick4=selection_autocomplete)
async def bet_command(
    interaction: discord.Interaction,
    stake: app_commands.Range[int, 1, 1_000_000],
    pick1: str,
    pick2: Optional[str] = None,
    pick3: Optional[str] = None,
    pick4: Optional[str] = None,
    table: Optional[int] = None,
):
    await interaction.response.defer()
    picks = [p for p in (pick1, pick2, pick3, pick4) if p]
    status, data = await bot_api("POST", "/bets", {
        "username": interaction.user.name,
        "tableId": table,
        "selections": picks,
        "stake": stake,
    })
    if status != 201:
        await interaction.followup.send(data.get("error", "Couldn't place that bet."))
        return

    bet = data["bet"]
    tbl = data["table"]
    combined = 1.0
    for leg in bet["legs"]:
        combined *= min(max(leg["probability"], 0.01), 0.99)
    legs = "\n".join(f"• {l['marketTitle']}: **{l['label']}** {american_odds(l['probability'])}" for l in bet["legs"])
    kind = "Parlay" if len(bet["legs"]) > 1 else "Bet"
    embed = discord.Embed(
        title=f"{kind} placed on table #{tbl['id']}",
        url=table_url(tbl["id"]),
        description=(
            f"{legs}\n\n**{stake}** seeds at {american_odds(combined)} pays **{bet['payout']}**"
            f"\n{interaction.user.name} has {data['balance']} seeds left"
        ),
        color=discord.Color.blurple(),
    )
    await interaction.followup.send(embed=embed)


@bot.tree.command(name="lock", description="Close betting early (it closes on its own when the timer runs out)")
@app_commands.describe(table="Table number, if more than one is open")
async def lock_command(interaction: discord.Interaction, table: Optional[int] = None):
    await interaction.response.defer()
    tables = await bettable_tables(force=True)
    target = next((t for t in tables if t["id"] == table), None) if table else (tables[0] if tables else None)
    if not target:
        await interaction.followup.send("No table is taking bets.")
        return
    status, data = await bot_api("POST", f"/tables/{target['id']}/lock")
    if status != 200:
        await interaction.followup.send(data.get("error", "Couldn't lock the table."))
        return
    _tables_cache["at"] = 0
    count = len(data["table"]["bets"])
    await interaction.followup.send(
        f":lock: Betting on table #{target['id']} ({table_names(target)}) is locked with {count} "
        f"{'bet' if count == 1 else 'bets'}. Good luck! Bets settle when the scoresheet is uploaded."
    )


@bot.tree.command(name="mybets", description="Your seeds and recent bets")
async def mybets_command(interaction: discord.Interaction):
    await interaction.response.defer(ephemeral=True)
    async with aiohttp.ClientSession() as session:
        async with session.get(
            f"{API_BASE_URL}/bets", params={"username": interaction.user.name}, timeout=aiohttp.ClientTimeout(total=30)
        ) as resp:
            data = await resp.json()
    icons = {"won": ":moneybag:", "lost": ":x:", "open": ":hourglass:", "void": ":leftwards_arrow_with_hook:"}
    lines = []
    for b in data.get("bets", [])[:8]:
        picks = " + ".join(l["label"] for l in b["legs"])
        result = {"won": f"+{b['payout'] - b['stake']}", "lost": f"-{b['stake']}", "open": f"{b['stake']} to win {b['payout']}", "void": "refunded"}[b["status"]]
        lines.append(f"{icons[b['status']]} #{b['tableId']} {picks}: {result}")
    embed = discord.Embed(
        title=f"{data.get('balance', 0)} seeds",
        description="\n".join(lines) or "No bets yet. Start a game with `/startgame`, then `/bet`.",
        color=discord.Color.gold(),
    )
    await interaction.followup.send(embed=embed, ephemeral=True)


@bot.tree.command(name="seeds", description="Who's up and who's down in seeds")
async def seeds_command(interaction: discord.Interaction):
    await interaction.response.defer()
    async with aiohttp.ClientSession() as session:
        async with session.get(f"{API_BASE_URL}/bets", timeout=aiohttp.ClientTimeout(total=30)) as resp:
            data = await resp.json()
    rows = data.get("standings", [])
    if not rows:
        await interaction.followup.send("Nobody has bet yet. Start a game with `/startgame`.")
        return
    medals = [":first_place:", ":second_place:", ":third_place:"]
    lines = []
    for i, r in enumerate(rows[:10]):
        rank = medals[i] if i < 3 else f"{i + 1}."
        lines.append(f"{rank} **{r['username']}** {r['balance']} seeds · {r['won']}-{r['lost']}")
    embed = discord.Embed(title="Seed standings", url=f"{SITE_BASE_URL}/bets", description="\n".join(lines), color=discord.Color.gold())
    await interaction.followup.send(embed=embed)


@bot.tree.command(name="bailout", description="Broke? Get back up to 100 seeds (once a day)")
async def bailout_command(interaction: discord.Interaction):
    await interaction.response.defer()
    status, data = await bot_api("POST", "/bets/bailout", {"username": interaction.user.name})
    if status != 200:
        await interaction.followup.send(data.get("error", "No bailout today."))
        return
    await interaction.followup.send(f":ambulance: {interaction.user.name} got bailed out to {data['balance']} seeds.")


@bot.tree.command(name="leaderboard", description="Show the WingStats leaderboard")
async def leaderboard_command(interaction: discord.Interaction):
    await interaction.response.defer()

    try:
        async with aiohttp.ClientSession() as session:
            async with session.get(
                f"{API_BASE_URL}/players",
                timeout=aiohttp.ClientTimeout(total=30)
            ) as resp:
                if resp.status != 200:
                    await interaction.followup.send("Failed to fetch leaderboard.")
                    return
                data = await resp.json()

        players = data.get("players", [])[:10]  # Top 10

        if not players:
            await interaction.followup.send("No players found in the leaderboard.")
            return

        embed = discord.Embed(
            title="WingStats Leaderboard",
            description="Top 10 players by average score",
            color=discord.Color.gold()
        )

        leaderboard_text = []
        prev_avg = None
        rank = 0
        for i, player in enumerate(players, 1):
            # Handle new format: player stats are at top level, not nested in 'stats'
            # Use Discord username if available, otherwise playerName
            display_name = player.get("discordUsername") or player.get("playerName", "Unknown")
            avg_score = player.get("averageScore", 0)
            games_played = player.get("gamesPlayed", 0)
            total_wins = player.get("totalWins", 0)
            aliases = player.get("aliases", [])

            # Calculate rank with tie handling
            if avg_score != prev_avg:
                rank = i
            prev_avg = avg_score

            medal = ""
            if rank == 1:
                medal = ":first_place: "
            elif rank == 2:
                medal = ":second_place: "
            elif rank == 3:
                medal = ":third_place: "

            # Show account count if multiple
            account_info = f" ({len(aliases)} accounts)" if len(aliases) > 1 else ""

            leaderboard_text.append(
                f"{medal}**{rank}. {display_name}**{account_info} - "
                f"Avg: {avg_score:.1f} | "
                f"Games: {games_played} | "
                f"Wins: {total_wins}"
            )

        embed.description = "\n".join(leaderboard_text)
        await interaction.followup.send(embed=embed)

    except Exception as e:
        await interaction.followup.send(f"Error fetching leaderboard: {str(e)}")


@bot.tree.command(name="register", description="Register your Discord username to a Wingspan name")
@app_commands.describe(wingspan_name="Your in-game Wingspan name")
async def register_command(interaction: discord.Interaction, wingspan_name: str):
    discord_username = interaction.user.name.lower()
    wingspan_name = wingspan_name.strip()

    try:
        async with aiohttp.ClientSession() as session:
            async with session.post(
                f"{API_BASE_URL}/players/register",
                json={"discordUsername": discord_username, "wingspanName": wingspan_name},
                headers={"Authorization": f"Bearer {BOT_API_KEY}"},
                timeout=aiohttp.ClientTimeout(total=15)
            ) as resp:
                data = await resp.json(content_type=None)
                if resp.status == 409:
                    await interaction.response.send_message(
                        f"'{wingspan_name}' is already registered to another player.",
                        ephemeral=True
                    )
                    return
                if resp.status != 200:
                    raise RuntimeError(data.get("error") or f"API returned {resp.status}")
    except Exception as e:
        await interaction.response.send_message(f"Registration failed: {e}", ephemeral=True)
        return

    await bot.refresh_player_mappings(force=True)
    all_names = data.get("names", [])
    await interaction.response.send_message(
        f"Registered '{wingspan_name}' to your Discord account!\n"
        f"Your registered names: {', '.join(all_names)}",
        ephemeral=True
    )


@bot.tree.command(name="mynames", description="Show your registered Wingspan names")
async def mynames_command(interaction: discord.Interaction):
    discord_username = interaction.user.name.lower()
    await bot.refresh_player_mappings(force=True)
    names = bot.get_wingspan_names(discord_username)

    if not names:
        await interaction.response.send_message(
            "You haven't registered any Wingspan names yet.\n"
            "Use `/register <wingspan_name>` to register your name.",
            ephemeral=True
        )
    else:
        await interaction.response.send_message(
            f"Your registered Wingspan names: {', '.join(names)}",
            ephemeral=True
        )


@bot.tree.command(name="recent", description="Show recent games")
@app_commands.describe(count="Number of games to show (default: 5, max: 10)")
async def recent_command(interaction: discord.Interaction, count: int = 5):
    await interaction.response.defer()

    count = min(max(1, count), 10)  # Clamp between 1 and 10

    try:
        async with aiohttp.ClientSession() as session:
            async with session.get(
                f"{API_BASE_URL}/games?limit={count}",
                timeout=aiohttp.ClientTimeout(total=30)
            ) as resp:
                if resp.status != 200:
                    await interaction.followup.send("Failed to fetch recent games.")
                    return
                data = await resp.json()

        games = data.get("games", [])

        if not games:
            await interaction.followup.send("No games found.")
            return

        embed = discord.Embed(
            title=f"Recent Games (Last {len(games)})",
            color=discord.Color.green()
        )

        for game in games:
            players = game.get("players", [])
            # Sort by score
            players_sorted = sorted(
                players,
                key=lambda p: p.get("totalScore", 0),
                reverse=True
            )

            player_lines = []
            for p in players_sorted:
                winner_mark = " :trophy:" if p.get("isWinner") else ""
                player_lines.append(
                    f"{p.get('playerName', 'Unknown')}: {p.get('totalScore', 0)}{winner_mark}"
                )

            played_at = game.get("playedAt", "Unknown date")
            # Parse and format date
            try:
                dt = datetime.fromisoformat(played_at.replace("Z", "+00:00"))
                date_str = dt.strftime("%b %d, %Y")
            except:
                date_str = played_at[:10] if len(played_at) >= 10 else played_at

            embed.add_field(
                name=date_str,
                value="\n".join(player_lines) if player_lines else "No players",
                inline=False
            )

        await interaction.followup.send(embed=embed)

    except Exception as e:
        await interaction.followup.send(f"Error fetching games: {str(e)}")


def main():
    if not DISCORD_TOKEN:
        print("ERROR: DISCORD_BOT_TOKEN environment variable not set!")
        print("Set it with: export DISCORD_BOT_TOKEN='your-token-here'")
        return

    print("Starting WingStats Discord Bot...")
    bot.run(DISCORD_TOKEN)


if __name__ == "__main__":
    main()
