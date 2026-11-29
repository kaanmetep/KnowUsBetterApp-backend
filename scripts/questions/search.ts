// Search every category's question text and answer options (all 4 languages) for a regex.
// Use it before adding a question to catch near-duplicates in other modes too.
//   npx tsx --env-file=.env scripts/questions/search.ts "tattoo|dövme"
//
// The question bank is kept in a local cache (node_modules/.cache) so a search
// doesn't download the whole table (~3 MB of Supabase egress each time):
//   1. Ask the DB for one fingerprint of every question row (a few bytes).
//      Unchanged → search the cache.
//   2. Changed (a question was added, edited or deleted) → ask for one
//      fingerprint per id bucket (256 buckets, ~13 KB) and download only the
//      rows of the buckets that differ (usually ~10 rows).
// Set SEARCH_DEBUG=1 to see on stderr which path was taken.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { listCategories } from "../../src/services/adminQuestionService.ts";
import { getAdminPool } from "../../src/utils/adminDb.ts";

const pattern = process.argv[2];
if (!pattern) throw new Error('Usage: search.ts "<regex>"');
const re = new RegExp(pattern, "i");

// Same columns as listQuestions(); the fingerprints cover all of them.
const COLUMNS =
  "id, category_id, texts, question_type, have_answers, answers, correct_answer, match_weight, order_index, created_at, updated_at";
const ROW_HASH = `md5(ROW(${COLUMNS})::text)`;
const BUCKET = "left(id::text, 2)";
const TOTAL_FP_SQL = `SELECT md5(COALESCE(string_agg(${ROW_HASH}, ',' ORDER BY id), '')) || ':' || COUNT(*) AS fp FROM questions`;
const BUCKET_FP_SQL = `SELECT ${BUCKET} AS b, md5(string_agg(${ROW_HASH}, ',' ORDER BY id)) AS h FROM questions GROUP BY 1`;
// _b: bucket, _ts: created_at in microseconds (JS Dates stop at milliseconds), both only for the cache.
const ROWS_SQL = `SELECT ${COLUMNS}, ${BUCKET} AS _b, (extract(epoch FROM created_at) * 1000000)::bigint::text AS _ts FROM questions`;

type Cache = { fp: string; buckets: Record<string, string>; rows: any[] };

const debug = (msg: string) => process.env.SEARCH_DEBUG && console.error(`[search] ${msg}`);

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "../..");
// One file per database, so dev and prod never share a cache.
const dbKey = createHash("sha256").update(process.env.DATABASE_URL ?? "").digest("hex").slice(0, 16);
const cachePath = join(repoRoot, "node_modules/.cache/question-search", `${dbKey}.v2.json`);

function readCache(): Cache | null {
  try {
    const cache = JSON.parse(readFileSync(cachePath, "utf8"));
    return typeof cache?.fp === "string" && cache.buckets && Array.isArray(cache.rows) ? cache : null;
  } catch {
    return null;
  }
}

function writeCache(cache: Cache) {
  try {
    mkdirSync(dirname(cachePath), { recursive: true });
    const tmp = `${cachePath}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(cache));
    renameSync(tmp, cachePath);
  } catch (error) {
    console.warn("⚠️ Could not write the question cache:", error);
  }
}

// Same order as listQuestions(): order_index DESC NULLS LAST, created_at DESC.
function sortRows(rows: any[]) {
  return rows.sort((a, b) => {
    if (a.order_index !== b.order_index) {
      if (a.order_index == null) return 1;
      if (b.order_index == null) return -1;
      return b.order_index - a.order_index;
    }
    const ta = BigInt(a._ts), tb = BigInt(b._ts);
    return ta === tb ? 0 : ta > tb ? -1 : 1;
  });
}

async function loadQuestions(): Promise<any[]> {
  const client = await getAdminPool().connect();
  try {
    // One snapshot for every query, so the cache always matches its fingerprints.
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const { rows: [{ fp }] } = await client.query(TOTAL_FP_SQL);
    const cached = readCache();
    if (cached?.fp === fp) {
      await client.query("COMMIT");
      debug("cache hit");
      return cached.rows;
    }

    const { rows: bucketRows } = await client.query(BUCKET_FP_SQL);
    const buckets: Record<string, string> = Object.fromEntries(bucketRows.map((r: any) => [r.b, r.h]));
    let rows: any[];
    if (!cached) {
      ({ rows } = await client.query(ROWS_SQL));
      debug(`full download, ${rows.length} rows`);
    } else {
      const changed = [...new Set([...Object.keys(buckets), ...Object.keys(cached.buckets)])].filter(
        (b) => buckets[b] !== cached.buckets[b],
      );
      const { rows: fresh } = await client.query(`${ROWS_SQL} WHERE ${BUCKET} = ANY($1)`, [changed]);
      const changedSet = new Set(changed);
      rows = [...cached.rows.filter((r) => !changedSet.has(r._b)), ...fresh];
      debug(`${changed.length} bucket(s) changed, downloaded ${fresh.length} rows`);
    }
    await client.query("COMMIT");
    sortRows(rows);
    writeCache({ fp, buckets, rows });
    return rows;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

const questionsByCategory = new Map<string, any[]>();
for (const q of await loadQuestions()) {
  const list = questionsByCategory.get(q.category_id);
  if (list) list.push(q);
  else questionsByCategory.set(q.category_id, [q]);
}

for (const c of await listCategories()) {
  for (const q of questionsByCategory.get(c.id) ?? []) {
    const haystack = [
      ...Object.values(q.texts ?? {}),
      ...(q.answers ? Object.values(q.answers).flat() : []),
    ].join(" | ");
    if (re.test(haystack)) {
      const answers = q.have_answers ? ` [${q.answers.answers_en.join(" / ")}]` : "";
      console.log(`${c.id} (${c.group_id}): ${q.texts.text_en}${answers}`);
    }
  }
}
await getAdminPool().end();
