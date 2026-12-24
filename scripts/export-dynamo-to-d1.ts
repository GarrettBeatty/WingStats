/**
 * One-time export: DynamoDB (wingstats-games) -> SQL file for Cloudflare D1.
 *
 * Usage:
 *   AWS_REGION=us-east-1 npx tsx scripts/export-dynamo-to-d1.ts > dynamo-export.sql
 *   npx cf d1 raw <DATABASE_ID> --sql "$(cat dynamo-export.sql)"
 *
 * Read-only against DynamoDB. The SQL uses INSERT OR IGNORE, so it is safe to re-run.
 */
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, QueryCommand } from "@aws-sdk/lib-dynamodb";

const GAMES_TABLE = process.env.GAMES_TABLE || "wingstats-games";
const dynamo = DynamoDBDocumentClient.from(new DynamoDBClient({ region: process.env.AWS_REGION || "us-east-1" }));

const sql = (v: unknown): string => {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "0";
  if (typeof v === "boolean") return v ? "1" : "0";
  return `'${String(v).replace(/'/g, "''")}'`;
};
const iso = (v: unknown) => (v ? new Date(String(v)).toISOString() : null);

async function getAllGameIds(): Promise<string[]> {
  const ids: string[] = [];
  let lastKey: Record<string, unknown> | undefined;
  do {
    const result = await dynamo.send(new QueryCommand({
      TableName: GAMES_TABLE,
      IndexName: "GSI1-ByDate",
      KeyConditionExpression: "GSI1PK = :pk",
      ExpressionAttributeValues: { ":pk": "GAMES" },
      ProjectionExpression: "gameId",
      ExclusiveStartKey: lastKey,
    }));
    for (const item of result.Items ?? []) if (item.gameId) ids.push(item.gameId as string);
    lastKey = result.LastEvaluatedKey as Record<string, unknown> | undefined;
  } while (lastKey);
  return ids;
}

async function getGameItems(gameId: string) {
  const result = await dynamo.send(new QueryCommand({
    TableName: GAMES_TABLE,
    KeyConditionExpression: "PK = :pk",
    ExpressionAttributeValues: { ":pk": `GAME#${gameId}` },
  }));
  const items = result.Items ?? [];
  return {
    metadata: items.find((i) => i.SK === "METADATA"),
    players: items.filter((i) => String(i.SK).startsWith("PLAYER#")).sort((a, b) => Number(a.position) - Number(b.position)),
  };
}

async function main() {
  const ids = await getAllGameIds();
  console.error(`Exporting ${ids.length} games from ${GAMES_TABLE}...`);
  const out: string[] = ["-- Exported from DynamoDB by scripts/export-dynamo-to-d1.ts"];
  let exported = 0;
  for (const id of ids) {
    const { metadata: m, players } = await getGameItems(id);
    if (!m) { console.error(`  skipping ${id}: no metadata`); continue; }
    const playedAt = iso(m.playedAt);
    out.push(`INSERT OR IGNORE INTO games (id, played_at, player_count, uploaded_by, image_url, created_at, winning_score) VALUES (${[
      id, playedAt, m.playerCount, m.uploadedBy ?? "anonymous", m.imageUrl ?? null, iso(m.createdAt) ?? playedAt, m.winningScore ?? 0,
    ].map(sql).join(", ")});`);
    for (const p of players) {
      const s = (p.scores ?? {}) as Record<string, number>;
      out.push(`INSERT OR IGNORE INTO player_scores (id, game_id, player_name, discord_username, position, birds, bonus, end_of_round, eggs, cached_food, tucked_cards, nectar, duet_tokens, total_score, is_winner, played_at) VALUES (${[
        p.playerId, id, p.playerName, p.discordUsername ?? null, p.position,
        s.birds ?? 0, s.bonus ?? 0, s.endOfRound ?? 0, s.eggs ?? 0, s.cachedFood ?? 0, s.tuckedCards ?? 0, s.nectar ?? 0, s.duetTokens ?? 0,
        p.totalScore ?? 0, !!p.isWinner, playedAt,
      ].map(sql).join(", ")});`);
    }
    exported++;
  }
  console.log(out.join("\n"));
  console.error(`Done: ${exported} games written.`);
}

main().catch((err) => { console.error(err); process.exit(1); });
