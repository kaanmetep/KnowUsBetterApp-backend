import { readFileSync } from "fs";
import { createClient } from "@supabase/supabase-js";
import { games } from "./games.mts";
const s = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_KEY!);
const uid = process.argv[2];
const love = JSON.parse(readFileSync(new URL("./run_care1.json", import.meta.url), "utf8")).find((r: any) => r.key === "love_tr");
const g = games.love_tr;
const at = new Date().toISOString();
const { data, error } = await s.from("daily_analyses").insert({
  host_app_user_id: uid, participant_ids: [uid], topic_id: g.topic_id, chapter: 4, language: "tr",
  status: "ready", percentage: 0, rounds: g.rounds, report: love.report,
  players: [{ name: "Ece", avatar: "girl_avatar_3", isHost: true, appUserId: uid, aiConsentVersion: 2 },
            { name: "Mert", avatar: "boy_avatar_6", isHost: false, appUserId: null, aiConsentVersion: 2 }],
  started_at: at, finished_at: at, ready_at: at,
}).select("id").single();
if (error) throw error;
console.log("seeded", data.id); process.exit(0);
