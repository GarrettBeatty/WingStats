"""
WingStats Discord Bot
Allows users to submit Wingspan scorecard screenshots via Discord.
Tag the bot with an image attachment to parse and record a game.
"""

import sys
import signal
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
        self.add_dynamic_items(QuickBetButton, LobbyButton, ChallengeButton)
        self.loop.create_task(announcements_loop())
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

            game_url = f"{SITE_BASE_URL}/games/{game_id}"
            response_lines.append(f"\n:link: {game_url}")

            await processing_msg.edit(content="\n".join(response_lines))
            if settled and settled.get("tableId"):
                if settled.get("bets") or settled.get("pots") or settled.get("challenges"):
                    await message.channel.send(format_settlement(settled)[:2000])
                # Posted here, so the announcements loop doesn't post it again
                await bot_api("POST", "/tables/settled", {"id": settled["tableId"]})
            duels = game_response.get("duels") or []
            if duels:
                await message.channel.send("\n".join(format_challenge_result({**d, "kind": "duel"}) for d in duels)[:2000])
                await bot_api("POST", "/challenges/settled", {"ids": [d["id"] for d in duels]})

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
_futures_cache: dict = {"at": 0.0, "board": None}


async def bettable_tables(force: bool = False) -> list:
    """Tables taking bets, newest first. Cached briefly for autocomplete."""
    if not force and time.time() - _tables_cache["at"] < 15:
        return _tables_cache["tables"]
    async with aiohttp.ClientSession() as session:
        async with session.get(f"{API_BASE_URL}/tables", timeout=aiohttp.ClientTimeout(total=15)) as resp:
            tables = (await resp.json()).get("tables", []) if resp.status == 200 else []
    _tables_cache.update(at=time.time(), tables=tables)
    return tables


async def futures_board(force: bool = False) -> Optional[dict]:
    """This month's futures board. Cached for a minute for autocomplete."""
    if not force and _futures_cache["board"] and time.time() - _futures_cache["at"] < 60:
        return _futures_cache["board"]
    async with aiohttp.ClientSession() as session:
        async with session.get(f"{API_BASE_URL}/futures", timeout=aiohttp.ClientTimeout(total=30)) as resp:
            board = await resp.json() if resp.status == 200 else None
    _futures_cache.update(at=time.time(), board=board)
    return board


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


async def public_api(path: str, params: Optional[dict] = None) -> dict:
    async with aiohttp.ClientSession() as session:
        async with session.get(f"{API_BASE_URL}{path}", params=params, timeout=aiohttp.ClientTimeout(total=30)) as resp:
            return await resp.json()


async def channel_by_id(channel_id: Optional[str]):
    if not channel_id:
        return None
    channel = bot.get_channel(int(channel_id))
    if channel is None:
        try:
            channel = await bot.fetch_channel(int(channel_id))
        except discord.HTTPException:
            return None
    return channel


def table_url(table_id: int) -> str:
    return f"{SITE_BASE_URL}/odds?table={table_id}"


def table_names(table: dict) -> str:
    return " vs ".join(p["name"] for p in table["board"]["players"])


def combined_probability(legs: list) -> float:
    p = 1.0
    for leg in legs:
        p *= min(max(leg["probability"], 0.01), 0.99)
    return p


def lock_of_the_night(board: dict) -> Optional[tuple[dict, dict]]:
    """The line the model likes most, skipping near-certainties (same rule as the site)."""
    best = None
    for m in board["markets"]:
        if m["group"] == "Winner":
            continue
        for s in m["selections"]:
            if 0.6 <= s["probability"] <= 0.85 and (best is None or s["probability"] > best[1]["probability"]):
                best = (m, s)
    return best


def format_challenge_result(c: dict) -> str:
    """One line for a settled duel or futures challenge."""
    pot = c["stake"] * 2
    if c.get("kind") == "duel":
        if not c.get("winner"):
            return f":handshake: **{c['challenger']}** and **{c['opponent']}** tied! Duel's a push, {c['stake']} seeds back each."
        loser = c["opponent"] if c["winner"] == c["challenger"] else c["challenger"]
        scores = c.get("scores") or {}
        score = f" ({scores[c['winner']]}-{scores[loser]})" if c["winner"] in scores and loser in scores else ""
        return f":crossed_swords: **{c['winner']}** won the duel with **{loser}**{score} and takes {pot} seeds"
    loser = c["opponent"] if c["winner"] == c["challenger"] else c["challenger"]
    return f":crystal_ball: **{c['winner']}** beat {loser} on {c['marketTitle']}: {c['label']} for {pot} seeds"


def format_pot(pot: dict) -> str:
    """One line for a settled /play pot."""
    winners = pot["winners"]
    if len(winners) == 1:
        others = [p for p in pot["players"] if p != winners[0]["username"]]
        return f":crossed_swords: **{winners[0]['username']}** takes the {pot['total']}-seed pot from {', '.join(others)}"
    shares = ", ".join(f"**{w['username']}** {w['payout']}" for w in winners)
    return f":handshake: Tie at the top! The {pot['total']}-seed pot is split: {shares}"


def format_settlement(s: dict, names: Optional[str] = None) -> str:
    """The results post: pots, bets and challenges, then the highlights."""
    lines = [f"**Table #{s['tableId']} results**" + (f" ({names})" if names else "")]
    lines.extend(format_pot(pot) for pot in s.get("pots", []))
    bets = s.get("bets", [])
    for b in bets[:15]:
        picks = " + ".join(b["legs"])
        if b["status"] == "won":
            lines.append(f":moneybag: **{b['username']}** cashed {b['payout']} seeds ({picks})")
        else:
            lines.append(f":x: **{b['username']}** lost {b['stake']} ({picks})")
    if len(bets) > 15:
        lines.append(f"...and {len(bets) - 15} more")
    for c in s.get("challenges", []):
        loser = c["opponent"] if c["winner"] == c["challenger"] else c["challenger"]
        lines.append(f":crossed_swords: **{c['winner']}** beat {loser} for {c['stake'] * 2} seeds ({c['label']})")
    recap = s.get("recap") or {}
    highlights = []
    if recap.get("biggestWinner"):
        w = recap["biggestWinner"]
        highlights.append(f":trophy: Biggest winner: **{w['username']}** +{w['profit']}")
    if recap.get("longshot"):
        l = recap["longshot"]
        highlights.append(f":dart: Longshot: **{l['username']}** hit {american_odds(l['probability'])} for {l['payout']} ({' + '.join(l['legs'])})")
    if recap.get("worstBeat"):
        w = recap["worstBeat"]
        highlights.append(f":broken_heart: Worst beat: **{w['username']}**, {w['note']} ({' + '.join(w['legs'])})")
    if highlights:
        lines.append("")
        lines.extend(highlights)
    return "\n".join(lines)


async def send_bet_result(interaction: discord.Interaction, status: int, data: dict, stake: int):
    """Reply to a placed bet (from /bet or a quick-bet button)."""
    if status != 201:
        await interaction.followup.send(data.get("error", "Couldn't place that bet."), ephemeral=True)
        return
    who = interaction.user.name
    if data.get("future"):
        bet = data["bet"]
        ends = int(datetime.fromisoformat(data["endsAt"].replace("Z", "+00:00")).timestamp())
        embed = discord.Embed(
            title=":crystal_ball: Futures bet placed",
            url=f"{SITE_BASE_URL}/bets",
            description=(
                f"• {bet['marketTitle']}: **{bet['label']}** {american_odds(bet['probability'])}"
                f"\n\n**{stake}** seeds pays **{bet['payout']}** when the month ends <t:{ends}:R>"
                f"\n{who} has {data['balance']} seeds left"
            ),
            color=discord.Color.purple(),
        )
        await interaction.followup.send(embed=embed)
        return
    bet = data["bet"]
    tbl = data["table"]
    legs = "\n".join(f"• {l['marketTitle']}: **{l['label']}** {american_odds(l['probability'])}" for l in bet["legs"])
    kind = "Parlay" if len(bet["legs"]) > 1 else "Bet"
    embed = discord.Embed(
        title=f"{kind} placed on table #{tbl['id']}",
        url=table_url(tbl["id"]),
        description=(
            f"{legs}\n\n**{stake}** seeds at {american_odds(combined_probability(bet['legs']))} pays **{bet['payout']}**"
            f"\n{who} has {data['balance']} seeds left"
        ),
        color=discord.Color.blurple(),
    )
    await interaction.followup.send(embed=embed)


class StakeModal(discord.ui.Modal):
    """Asks for a stake after someone taps a quick-bet button."""

    def __init__(self, table_id: int, selection_id: str, label: str):
        super().__init__(title=f"Bet on {label}"[:45])
        self.table_id = table_id
        self.selection_id = selection_id
        self.stake = discord.ui.TextInput(label="Seeds to bet", placeholder="100", max_length=7)
        self.add_item(self.stake)

    async def on_submit(self, interaction: discord.Interaction):
        try:
            stake = int(str(self.stake.value).replace(",", "").strip())
        except ValueError:
            await interaction.response.send_message("The stake has to be a whole number of seeds.", ephemeral=True)
            return
        await interaction.response.defer()
        status, data = await bot_api("POST", "/bets", {
            "username": interaction.user.name,
            "tableId": self.table_id,
            "selections": [self.selection_id],
            "stake": stake,
        })
        await send_bet_result(interaction, status, data, stake)


class QuickBetButton(discord.ui.DynamicItem[discord.ui.Button], template=r"qb:(?P<table>\d+):(?P<sel>.+)"):
    """A 'to win' button on a started game's post. Survives bot restarts."""

    def __init__(self, table_id: int, selection_id: str, label: str = "Bet"):
        super().__init__(discord.ui.Button(
            label=label[:80], style=discord.ButtonStyle.primary, custom_id=f"qb:{table_id}:{selection_id}"[:100],
        ))
        self.table_id = table_id
        self.selection_id = selection_id

    @classmethod
    async def from_custom_id(cls, interaction: discord.Interaction, item: discord.ui.Button, match):
        return cls(int(match["table"]), match["sel"], item.label or "Bet")

    async def callback(self, interaction: discord.Interaction):
        name = (self.item.label or "this").rsplit(" ", 1)[0]
        await interaction.response.send_modal(StakeModal(self.table_id, self.selection_id, name))


class ChallengeButton(discord.ui.DynamicItem[discord.ui.Button], template=r"ch:(?P<id>\d+):(?P<action>accept|decline)"):
    """Accept or decline on an old /challenge post (/play replaced the command)."""

    def __init__(self, challenge_id: int, action: str):
        accept = action == "accept"
        super().__init__(discord.ui.Button(
            label="Accept" if accept else "Decline",
            style=discord.ButtonStyle.success if accept else discord.ButtonStyle.secondary,
            custom_id=f"ch:{challenge_id}:{action}",
        ))
        self.challenge_id = challenge_id
        self.action = action

    @classmethod
    async def from_custom_id(cls, interaction: discord.Interaction, item: discord.ui.Button, match):
        return cls(int(match["id"]), match["action"])

    async def callback(self, interaction: discord.Interaction):
        accept = self.action == "accept"
        status, data = await bot_api("POST", f"/challenges/{self.challenge_id}", {
            "username": interaction.user.name,
            "accept": accept,
        })
        if status != 200:
            await interaction.response.send_message(data.get("error", "Couldn't answer that challenge."), ephemeral=True)
            return
        c = data["challenge"]
        verdict = (
            f":handshake: **{c['opponent']}** accepted! {c['stake'] * 2} seeds on the line"
            + {"duel": ". Settles on your next game together.", "future": ". Settles when the month ends."}.get(c.get("kind"), ".")
            if accept else f":no_entry_sign: **{c['opponent']}** declined. {c['challenger']} got their {c['stake']} seeds back."
        )
        await interaction.response.edit_message(view=None)
        await interaction.followup.send(verdict)


def unix_time(iso: str) -> int:
    return int(datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp())


def lobby_embed(lobby: dict) -> discord.Embed:
    """The /play post: who's in, who's out, and what happens next."""
    players = lobby["players"]
    stake = lobby["stake"]
    icons = {"joined": ":white_check_mark:", "invited": ":hourglass:", "declined": ":x:"}
    lines = [
        f"{icons[p['state']]} **{p['name']}**" + (" (not in the pot)" if p["guest"] and stake else "")
        for p in players
    ]
    joined = [p for p in players if p["state"] == "joined"]
    pot = stake * sum(not p["guest"] for p in joined)

    status = lobby["status"]
    if status == "open":
        title = f":crossed_swords: {lobby['host']} wants to play for {stake} seeds each!" if stake else f":game_die: {lobby['host']} wants to play!"
        color = discord.Color.red() if stake else discord.Color.green()
        parts = ["\n".join(lines)]
        if stake:
            parts.append(f"Joining puts in {stake} seeds, and the top scorer takes the pot (**{pot}** so far).")
        who = "Only the people invited can join." if lobby["inviteOnly"] else "Anyone can join."
        parts.append(f"{who} Once at least two are in, anyone who's in can start the game. Closes <t:{unix_time(lobby['expiresAt'])}:R>.")
        unregistered = [p["name"] for p in joined if not p["registered"]]
        if unregistered:
            parts.append(
                f":warning: {', '.join(unregistered)}: `/register` your Wingspan name before starting, "
                "or the scoresheet won't match and bets will be refunded."
            )
    else:
        refund = " Stakes were refunded." if stake else ""
        color = discord.Color.greyple()
        if status == "cancelled":
            title, note = ":no_entry_sign: Game called off", f"{lobby['host']} called it off.{refund}"
        elif status in ("expired", "void"):
            title, note = ":hourglass: Lobby closed", f"Nobody started the game in time. Please do `/play` to make a new game.{refund}"
        else:
            title, color = ":game_die: Game on!", discord.Color.green()
            note = f"**{pot}** seeds in the pot. Top scorer takes it." if stake else "Bets are open below."
            lines = [line for line, p in zip(lines, players) if p["state"] == "joined"]
        parts = ["\n".join(lines), note]
    return discord.Embed(title=title, description="\n\n".join(parts), color=color)


def lobby_view(lobby: dict) -> Optional[discord.ui.View]:
    if lobby["status"] != "open":
        return None
    view = discord.ui.View(timeout=None)
    for action in ("join", "leave", "start", "bets"):
        view.add_item(LobbyButton(lobby["id"], action, lobby["stake"]))
    return view


def preview_embed(lobby: dict, board: dict) -> discord.Embed:
    """Every line a pending game would open with, grouped like the odds page."""
    waiting = [p["name"] for p in lobby["players"] if p["state"] == "invited"]
    embed = discord.Embed(
        title=":bar_chart: Bets for this game",
        description=(
            "Betting opens when someone presses **Start game**. The odds change if the players do."
            + (f"\nThese assume {', '.join(waiting)} will join." if waiting else "")
        ),
        color=discord.Color.blurple(),
    )
    embed.set_footer(text="Play money only. Players can only bet on themselves.")

    groups: dict[str, list[str]] = {}
    for m in board["markets"]:
        picks = " · ".join(f"{s['label']} **{american_odds(s['probability'])}**" for s in m["selections"])
        line = picks.replace(" · ", "\n") if m["id"] == "winner" else f"{m['title']}: {picks}"
        groups.setdefault(m["group"], []).append(line[:1024])

    # Discord allows 1,024 characters a field and 6,000 in total
    for group, lines in groups.items():
        name, chunk = group, ""
        for line in lines + [None]:
            if line is not None and len(chunk) + len(line) + 1 <= 1024:
                chunk = f"{chunk}\n{line}" if chunk else line
                continue
            if len(embed) + len(name) + len(chunk) > 5900 or len(embed.fields) == 25:
                return embed
            embed.add_field(name=name, value=chunk, inline=False)
            name, chunk = f"{group} (continued)", line or ""
    return embed


class LobbyButton(discord.ui.DynamicItem[discord.ui.Button], template=r"lb:(?P<id>\d+):(?P<action>join|leave|start|bets)"):
    """Join, decline, start or see the bets on a /play post. Survives bot restarts."""

    def __init__(self, lobby_id: int, action: str, stake: int = 0):
        label, style = {
            "join": (f"Join ({stake} seeds)" if stake else "Join", discord.ButtonStyle.success),
            "leave": ("Decline", discord.ButtonStyle.secondary),
            "start": ("Start game", discord.ButtonStyle.primary),
            "bets": ("Show bets", discord.ButtonStyle.secondary),
        }[action]
        super().__init__(discord.ui.Button(label=label, style=style, custom_id=f"lb:{lobby_id}:{action}"))
        self.lobby_id = lobby_id
        self.action = action

    @classmethod
    async def from_custom_id(cls, interaction: discord.Interaction, item: discord.ui.Button, match):
        return cls(int(match["id"]), match["action"])

    async def callback(self, interaction: discord.Interaction):
        if self.action == "bets":
            # Only the person who pressed it sees the odds; the post stays as it is
            await interaction.response.defer(ephemeral=True, thinking=True)
            status, data = await bot_api("GET", f"/lobbies/{self.lobby_id}")
            if status != 200:
                await interaction.followup.send(data.get("error", "Couldn't load the odds. Try again."), ephemeral=True)
                return
            await interaction.followup.send(embed=preview_embed(data["lobby"], data["board"]), ephemeral=True)
            return
        await interaction.response.defer()
        status, data = await bot_api("POST", f"/lobbies/{self.lobby_id}", {
            "username": interaction.user.name,
            "action": self.action,
        })
        if status != 200:
            await interaction.followup.send(data.get("error", "That didn't work. Try again."), ephemeral=True)
            return
        lobby = data["lobby"]
        await interaction.edit_original_response(content=None, embed=lobby_embed(lobby), view=lobby_view(lobby))
        if self.action == "start":
            _tables_cache["at"] = 0  # new table: refresh autocomplete
            await send_table(interaction, data["table"], data.get("existing", False))


async def send_table(interaction: discord.Interaction, table: dict, existing: bool):
    """Post a started game's odds, with a quick-bet button per player."""
    board = table["board"]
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
    pick = lock_of_the_night(board)
    if pick:
        m, s = pick
        extras.append(f"\n:lock: **Lock of the night:** {m['title']}: **{s['label']}** {american_odds(s['probability'])}")

    if table["locked"]:
        betting = "Betting on this table has already closed."
    else:
        betting = f"Bets lock <t:{unix_time(table['locksAt'])}:R>. Tap a name to bet on them to win, or use `/bet` for everything else."
    embed = discord.Embed(
        title=f":game_die: Game starting! Table #{table['id']}: {table_names(table)}",
        url=table_url(table["id"]),
        description=(
            ("This lineup already had a table open, so it carries on here.\n\n" if existing else "")
            + "**To win**\n" + "\n".join(lines)
            + "\n\n" + "\n".join(extras)
            + f"\n\n{betting}"
        ),
        color=discord.Color.green(),
    )
    embed.set_footer(text="Play money only. Players can only bet on themselves. Lines move as bets come in.")
    if table["locked"]:
        await interaction.followup.send(embed=embed)
        return
    view = discord.ui.View(timeout=None)
    for s in winner["selections"]:
        view.add_item(QuickBetButton(table["id"], s["id"], f"{s['label']} {american_odds(s['probability'])}"))
    await interaction.followup.send(embed=embed, view=view)


@bot.tree.command(name="play", description="Get a game going. Tag people to invite them, or nobody to let anyone join")
@app_commands.describe(
    player1="Someone to invite (leave everyone empty for an open invite)",
    player2="Someone to invite (optional)",
    player3="Someone to invite (optional)",
    player4="Someone to invite (optional)",
    stake="Optional: seeds each player puts in. The top scorer takes the pot",
    others="Players who aren't on Discord, comma-separated. They're in automatically",
    minutes="Minutes betting stays open once the game starts (default 10)",
)
async def play_command(
    interaction: discord.Interaction,
    player1: Optional[discord.User] = None,
    player2: Optional[discord.User] = None,
    player3: Optional[discord.User] = None,
    player4: Optional[discord.User] = None,
    stake: Optional[app_commands.Range[int, 1, 1_000_000]] = None,
    others: Optional[str] = None,
    minutes: Optional[app_commands.Range[int, 1, 120]] = None,
):
    invited = [u for u in dict.fromkeys((player1, player2, player3, player4)) if u and u != interaction.user]
    if any(u.bot for u in invited):
        await interaction.response.send_message("Bots don't play Wingspan.", ephemeral=True)
        return
    await interaction.response.defer()
    status, data = await bot_api("POST", "/lobbies", {
        "host": interaction.user.name,
        "invited": [u.name for u in invited],
        "guests": others.split(",") if others else [],
        "stake": stake or 0,
        "lockMinutes": minutes,
        "channelId": str(interaction.channel_id) if interaction.channel_id else None,
    })
    if status != 201:
        await interaction.followup.send(data.get("error", "Couldn't set up the game."))
        return
    lobby = data["lobby"]
    # Ping the people who were invited so they see it
    message = await interaction.followup.send(
        content=" ".join(u.mention for u in invited) or None,
        embed=lobby_embed(lobby),
        view=lobby_view(lobby),
        wait=True,
    )
    # So the post can be closed if nobody starts the game
    await bot_api("PATCH", f"/lobbies/{lobby['id']}", {"messageId": str(message.id)})


async def close_expired_lobbies():
    """Take the buttons off lobbies nobody started in time."""
    status, data = await bot_api("GET", "/lobbies/closed")
    for lobby in data.get("lobbies", []) if status == 200 else []:
        channel = await channel_by_id(lobby.get("channelId"))
        if channel is not None and lobby.get("messageId"):
            try:
                await channel.get_partial_message(int(lobby["messageId"])).edit(content=None, embed=lobby_embed(lobby), view=None)
            except discord.HTTPException as e:  # deleted, or no access: nothing left to close
                print(f"Couldn't close lobby #{lobby['id']}'s post: {e}")
        await bot_api("POST", "/lobbies/closed", {"id": lobby["id"]})


async def announcements_loop():
    """Close expired lobbies, and post when betting closes on its timer, results of website uploads, and season champions."""
    await bot.wait_until_ready()
    while not bot.is_closed():
        try:
            await close_expired_lobbies()

            status, data = await bot_api("GET", "/tables/locked")
            for table in data.get("tables", []) if status == 200 else []:
                channel = await channel_by_id(table.get("channelId"))
                if channel is not None:
                    bets = table["bets"]
                    staked = sum(b["stake"] for b in bets)
                    pot = sum(p["total"] for p in table.get("pots", []) if p["status"] == "started")
                    accepted = [c for c in table.get("challenges", []) if c["status"] == "accepted"]
                    duels = f", {len(accepted)} {'challenge' if len(accepted) == 1 else 'challenges'}" if accepted else ""
                    await channel.send(
                        f":lock: Bets are locked on table #{table['id']} ({table_names(table)}): "
                        f"{len(bets)} {'bet' if len(bets) == 1 else 'bets'}{duels}, {staked} seeds riding"
                        f"{f', plus a {pot}-seed pot' if pot else ''}. "
                        f"Good luck! Everything settles when the scoresheet is uploaded."
                    )
                await bot_api("POST", "/tables/locked", {"id": table["id"]})
                _tables_cache["at"] = 0

            status, data = await bot_api("GET", "/tables/settled")
            for s in data.get("tables", []) if status == 200 else []:
                channel = await channel_by_id(s.get("channelId"))
                if channel is not None and (s["bets"] or s.get("pots") or s["challenges"]):
                    await channel.send(format_settlement(s, s.get("names")))
                await bot_api("POST", "/tables/settled", {"id": s["tableId"]})

            status, data = await bot_api("GET", "/challenges/settled")
            results = data.get("challenges", []) if status == 200 else []
            by_channel: dict = {}
            for c in results:
                by_channel.setdefault(c.get("channelId"), []).append(c)
            for channel_id, items in by_channel.items():
                channel = await channel_by_id(channel_id)
                if channel is not None:
                    await channel.send("\n".join(format_challenge_result(c) for c in items)[:2000])
            if results:
                await bot_api("POST", "/challenges/settled", {"ids": [c["id"] for c in results]})

            status, data = await bot_api("GET", "/seasons/announce")
            for season in data.get("seasons", []) if status == 200 else []:
                channel = await channel_by_id(data.get("channelId"))
                if channel is not None:
                    rows = season["standings"]
                    if season["champion"]:
                        podium = "\n".join(
                            f"{[':first_place:', ':second_place:', ':third_place:'][i]} **{r['username']}** {r['balance']:,} seeds"
                            for i, r in enumerate(rows[:3])
                        )
                        text = (
                            f":crown: **The {season['label']} season is over!** **{season['champion']}** is champion "
                            f"with {season['balance']:,} seeds.\n\n{podium}\n\nEveryone is back to 1,000 seeds. New month, new season. Good luck!"
                        )
                    else:
                        text = f":calendar: The {season['label']} season is over. Nobody bet, so no champion. Everyone starts the new month at 1,000 seeds."
                    await channel.send(text)
                await bot_api("POST", "/seasons/announce", {"season": season["season"]})
        except Exception as e:  # keep the loop alive through API hiccups
            print(f"announcements_loop error: {e}")
        await asyncio.sleep(30)


async def selection_autocomplete(interaction: discord.Interaction, current: str) -> list[app_commands.Choice[str]]:
    """Lines from the open table, then this month's futures, filtered by what's typed."""
    try:
        tables = await bettable_tables()
    except Exception:
        tables = []
    table_id = getattr(interaction.namespace, "table", None)
    table = next((t for t in tables if t["id"] == table_id), None) if table_id else (tables[0] if tables else None)
    needle = current.lower().strip()
    choices = []

    def add(name: str, value: str) -> bool:
        if needle and needle not in name.lower():
            return False
        choices.append(app_commands.Choice(name=name[:100], value=value[:100]))
        return len(choices) == 25

    if table:
        for m in table["board"]["markets"]:
            for s in m["selections"]:
                if add(f"{m['title']}: {s['label']} ({american_odds(s['probability'])})", s["id"]):
                    return choices
    # Futures show when there's no table or you search for them
    if not table or needle:
        try:
            board = await futures_board()
        except Exception:
            board = None
        for m in (board or {}).get("markets", []):
            for s in m["selections"]:
                if add(f"Futures · {m['title']}: {s['label']} ({american_odds(s['probability'])})", s["id"]):
                    return choices
    return choices


@bot.tree.command(name="bet", description="Bet seeds on the open game (picks 2-4 make a parlay) or on this month's futures")
@app_commands.describe(
    stake="Seeds to bet",
    pick1="A line to bet on (start typing to search; type 'futures' for month-long bets)",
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
    _futures_cache["at"] = 0
    await send_bet_result(interaction, status, data, stake)


@bot.tree.command(name="futures", description="This month's futures: top rating, most games, most wins")
async def futures_command(interaction: discord.Interaction):
    await interaction.response.defer()
    board = await futures_board(force=True)
    if not board or not board.get("markets"):
        await interaction.followup.send("No futures right now. Not enough people have played recently.")
        return
    ends = int(datetime.fromisoformat(board["endsAt"].replace("Z", "+00:00")).timestamp())
    embed = discord.Embed(
        title=f":crystal_ball: {board['label']} futures",
        url=f"{SITE_BASE_URL}/bets",
        description=f"Settles when the month ends <t:{ends}:R>. Bet with `/bet` and type the player's name or 'futures'.",
        color=discord.Color.purple(),
    )
    for m in board["markets"]:
        embed.add_field(
            name=m["title"],
            value="\n".join(f"{s['label']} **{american_odds(s['probability'])}**" for s in m["selections"][:6]),
            inline=False,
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


def badges(standing: Optional[dict], achievements: list) -> str:
    if not standing:
        return ""
    emoji = {a["id"]: a["emoji"] for a in achievements}
    return "".join(emoji.get(a, "") for a in standing.get("achievements", []))


@bot.tree.command(name="mybets", description="Your seeds, stats, achievements and recent bets")
async def mybets_command(interaction: discord.Interaction):
    await interaction.response.defer(ephemeral=True)
    data = await public_api("/bets", {"username": interaction.user.name})
    me = interaction.user.name.lower()
    icons = {"won": ":moneybag:", "lost": ":x:", "open": ":hourglass:", "void": ":leftwards_arrow_with_hook:"}
    lines = []
    for b in data.get("bets", [])[:6]:
        picks = " + ".join(l["label"] for l in b["legs"])
        result = {"won": f"+{b['payout'] - b['stake']}", "lost": f"-{b['stake']}", "open": f"{b['stake']} to win {b['payout']}", "void": "refunded"}[b["status"]]
        lines.append(f"{icons[b['status']]} #{b['tableId']} {picks}: {result}")
    for f in data.get("futures", [])[:3]:
        result = {"won": f"+{f['payout'] - f['stake']}", "lost": f"-{f['stake']}", "open": f"{f['stake']} to win {f['payout']}"}[f["status"]]
        lines.append(f":crystal_ball: {f['marketTitle']}: {f['label']}: {result}")
    for p in data.get("pots", [])[:3]:
        rivals = ", ".join(x["username"] for x in p["players"] if x["username"].lower() != me)
        payout = next(x["payout"] for x in p["players"] if x["username"].lower() == me)
        if p["status"] == "settled":
            result = f"+{payout - p['stake']}" if payout else f"-{p['stake']}"
        else:
            result = "refunded" if p["status"] == "void" else f"{p['stake']} in, {p['total']} in the pot"
        lines.append(f":crossed_swords: #{p['tableId']} pot vs {rivals}: {result}")
    for c in data.get("challenges", [])[:3]:
        other = c["opponent"] if c["challenger"] == me else c["challenger"]
        if c["status"] == "settled":
            result = f"won {c['stake'] * 2}" if c["winner"] == me else f"lost {c['stake']}"
        elif c["status"] == "void":
            result = "tied, refunded" if c.get("gameId") else "called off, refunded"
        elif c["status"] == "accepted" and c.get("kind") == "duel":
            result = "on, next game together"
        else:
            result = c["status"]
        lines.append(f":crossed_swords: vs {other} ({c['label']}): {result}")

    s = data.get("standing")
    stats = []
    if s:
        if s.get("winRate") is not None:
            stats.append(f"{s['won']}-{s['lost']} ({round(s['winRate'] * 100)}%)")
        stats.append(f"all-time {'+' if s['profit'] >= 0 else ''}{s['profit']}")
        if s.get("currentStreak", 0) >= 2:
            stats.append(f":fire: {s['currentStreak']} straight")
        if s.get("style"):
            stats.append(s["style"])
    unlocked = {a for a in (s or {}).get("achievements", [])}
    trophies = " ".join(f"{a['emoji']} {a['name']}" for a in data.get("achievements", []) if a["id"] in unlocked)

    season = data.get("season", {})
    embed = discord.Embed(
        title=f"{data.get('balance', 0):,} seeds",
        description=(" · ".join(stats) + "\n\n" if stats else "") + ("\n".join(lines) or "No bets yet. Start a game with `/play`, then `/bet`."),
        color=discord.Color.gold(),
    )
    if trophies:
        embed.add_field(name="Achievements", value=trophies, inline=False)
    if season.get("label"):
        embed.set_footer(text=f"{season['label']} season")
    await interaction.followup.send(embed=embed, ephemeral=True)


@bot.tree.command(name="seeds", description="This month's seed standings")
async def seeds_command(interaction: discord.Interaction):
    await interaction.response.defer()
    data = await public_api("/bets")
    rows = [r for r in data.get("standings", []) if r["bets"] or r["balance"] != 1000]
    season = data.get("season", {})
    if not rows:
        await interaction.followup.send("Nobody has bet this month. Start a game with `/play`.")
        return
    medals = [":first_place:", ":second_place:", ":third_place:"]
    lines = []
    for i, r in enumerate(rows[:10]):
        rank = medals[i] if i < 3 else f"{i + 1}."
        streak = f" :fire:{r['currentStreak']}" if r.get("currentStreak", 0) >= 3 else ""
        lines.append(f"{rank} **{r['username']}** {r['balance']:,} seeds · {r['won']}-{r['lost']}{streak} {badges(r, data.get('achievements', []))}")
    ends = season.get("endsAt")
    footer = ""
    if ends:
        footer = f"\n\nSeason ends <t:{int(datetime.fromisoformat(ends.replace('Z', '+00:00')).timestamp())}:R>; everyone resets to 1,000."
    embed = discord.Embed(
        title=f"{season.get('label', 'Seed')} standings",
        url=f"{SITE_BASE_URL}/bets",
        description="\n".join(lines) + footer,
        color=discord.Color.gold(),
    )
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
    # In the container this process is PID 1, which ignores SIGTERM unless it installs a handler.
    # Without this, Cloudflare waits 15 minutes before force-stopping the old bot on every deploy.
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    bot.run(DISCORD_TOKEN)


if __name__ == "__main__":
    main()
