import { pool } from "@workspace/db";
import type { Language } from "./i18n";

export type Gender = "woman" | "man" | "nonbinary";
export type VerificationStatus = "unverified" | "pending" | "approved" | "rejected";
export type FlowState = {
  step: string;
  photos?: string[];
  minAge?: number;
  text?: string;
  verificationSelfieMessageId?: number;
};

export interface DatingUser {
  telegram_id: string;
  username: string | null;
  language: Language;
  adult_confirmed: boolean;
  display_name: string | null;
  age: number | null;
  gender: Gender | null;
  interested_in: Gender[];
  city: string | null;
  latitude: number | null;
  longitude: number | null;
  bio: string;
  photos: string[];
  is_complete: boolean;
  is_paused: boolean;
  share_username: boolean;
  phone_number: string | null;
  share_phone: boolean;
  preferred_min_age: number;
  preferred_max_age: number;
  max_distance_km: number;
  is_banned: boolean;
  verification_status: VerificationStatus;
  verification_selfie_file_id: string | null;
  verification_id_file_id: string | null;
  verification_user_message_ids: number[];
  verification_admin_message_ids: number[];
  verification_submitted_at: Date | null;
  verification_reviewed_at: Date | null;
  verification_reviewed_by: string | null;
  vip_expires_at: Date | null;
  flow_state: FlowState | null;
}

export async function ensureUser(id: number, username?: string, language: Language = "en") {
  await pool.query(
    `INSERT INTO dating_users (telegram_id, username, language)
     VALUES ($1, $2, $3)
     ON CONFLICT (telegram_id) DO UPDATE
       SET username = EXCLUDED.username, updated_at = NOW()`,
    [id, username ?? null, language],
  );
}

export async function setUserLanguage(id: number | string, language: Language) {
  await pool.query(
    "UPDATE dating_users SET language = $2, updated_at = NOW() WHERE telegram_id = $1",
    [id, language],
  );
}

export async function getUser(id: number | string) {
  const result = await pool.query<DatingUser>(
    "SELECT * FROM dating_users WHERE telegram_id = $1",
    [id],
  );
  return result.rows[0] ?? null;
}

export async function setFlow(id: number | string, state: FlowState | null) {
  await pool.query(
    "UPDATE dating_users SET flow_state = $2::jsonb, updated_at = NOW() WHERE telegram_id = $1",
    [id, state ? JSON.stringify(state) : null],
  );
}

export async function updateProfileField(
  id: number | string,
  field:
    | "display_name"
    | "age"
    | "gender"
    | "interested_in"
    | "city"
    | "latitude"
    | "longitude"
    | "bio"
    | "photos"
    | "adult_confirmed"
    | "is_complete",
  value: string | number | boolean | string[] | null,
) {
  const allowed = new Set([
    "display_name", "age", "gender", "interested_in", "city", "latitude",
    "longitude", "bio", "photos", "adult_confirmed", "is_complete",
  ]);
  if (!allowed.has(field)) throw new Error("Unsupported profile field");
  await pool.query(
    `UPDATE dating_users SET ${field} = $2, updated_at = NOW() WHERE telegram_id = $1`,
    [id, value],
  );
}

export async function setPreference(id: number | string, genders: Gender[]) {
  await pool.query(
    "UPDATE dating_users SET interested_in = $2, updated_at = NOW() WHERE telegram_id = $1",
    [id, genders],
  );
}

export async function setPhotos(id: number | string, photos: string[]) {
  await pool.query(
    "UPDATE dating_users SET photos = $2, updated_at = NOW() WHERE telegram_id = $1",
    [id, photos],
  );
}

export async function setPaused(id: number | string, paused: boolean) {
  await pool.query(
    "UPDATE dating_users SET is_paused = $2, updated_at = NOW() WHERE telegram_id = $1",
    [id, paused],
  );
}

export async function setShareUsername(id: number | string, share: boolean) {
  await pool.query(
    "UPDATE dating_users SET share_username = $2, updated_at = NOW() WHERE telegram_id = $1",
    [id, share],
  );
}

export async function setPhoneSharing(id: number | string, phoneNumber: string | null) {
  await pool.query(
    `UPDATE dating_users
     SET phone_number = $2::text, share_phone = ($2::text IS NOT NULL), updated_at = NOW()
     WHERE telegram_id = $1`,
    [id, phoneNumber],
  );
}

export async function setAgeRange(
  id: number | string,
  minAge: number,
  maxAge: number,
) {
  await pool.query(
    `UPDATE dating_users
     SET preferred_min_age = $2, preferred_max_age = $3, updated_at = NOW()
     WHERE telegram_id = $1`,
    [id, minAge, maxAge],
  );
}

export async function setLocationRadius(
  id: number | string,
  radiusKm: number,
) {
  await pool.query(
    "UPDATE dating_users SET max_distance_km = $2, updated_at = NOW() WHERE telegram_id = $1",
    [id, radiusKm],
  );
}

export async function findNextCandidate(viewer: DatingUser) {
  if (!viewer.gender || viewer.interested_in.length === 0) return null;
  const result = await pool.query<DatingUser>(
    `SELECT candidate.*
     FROM dating_users candidate
     WHERE candidate.telegram_id <> $1
       AND candidate.is_complete = TRUE
       AND candidate.is_paused = FALSE
       AND candidate.is_banned = FALSE
       AND candidate.age BETWEEN $4 AND $5
       AND $6 BETWEEN candidate.preferred_min_age AND candidate.preferred_max_age
       AND candidate.gender = ANY($2::text[])
       AND $3 = ANY(candidate.interested_in)
       AND (
         (
           $7::double precision IS NOT NULL AND $8::double precision IS NOT NULL
           AND candidate.latitude IS NOT NULL AND candidate.longitude IS NOT NULL
           AND dating_distance_km($7, $8, candidate.latitude, candidate.longitude) <= $9
           AND dating_distance_km($7, $8, candidate.latitude, candidate.longitude) <= candidate.max_distance_km
         )
         OR (
           ($7::double precision IS NULL OR $8::double precision IS NULL
             OR candidate.latitude IS NULL OR candidate.longitude IS NULL)
           AND LOWER(TRIM(COALESCE(candidate.city, ''))) = LOWER(TRIM(COALESCE($10, '')))
         )
       )
       AND NOT EXISTS (
         SELECT 1 FROM profile_views v
         WHERE v.viewer_id = $1 AND v.candidate_id = candidate.telegram_id
       )
       AND NOT EXISTS (
         SELECT 1 FROM hidden_profiles h
         WHERE h.owner_id = $1 AND h.hidden_user_id = candidate.telegram_id
       )
     ORDER BY candidate.updated_at DESC
     LIMIT 1`,
    [
      viewer.telegram_id,
      viewer.interested_in,
      viewer.gender,
      viewer.preferred_min_age,
      viewer.preferred_max_age,
      viewer.age,
      viewer.latitude,
      viewer.longitude,
      viewer.max_distance_km,
      viewer.city,
    ],
  );
  return result.rows[0] ?? null;
}

export async function markViewed(viewerId: number | string, candidateId: string) {
  await pool.query(
    "INSERT INTO profile_views (viewer_id, candidate_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
    [viewerId, candidateId],
  );
}

export async function saveLike(
  fromId: number | string,
  toId: number | string,
  kind: "like" | "super",
  unlimited = false,
) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const sender = await client.query<{ vip: boolean }>(
      `SELECT (vip_expires_at IS NOT NULL AND vip_expires_at > NOW()) AS vip
       FROM dating_users WHERE telegram_id = $1 FOR UPDATE`,
      [fromId],
    );
    if (!unlimited && !sender.rows[0]?.vip) {
      const count = await client.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM likes
         WHERE from_user_id = $1 AND created_at > NOW() - INTERVAL '24 hours'`,
        [fromId],
      );
      if (Number(count.rows[0]?.count ?? 0) >= 30) {
        await client.query("ROLLBACK");
        return "limit" as const;
      }
    }
    await client.query(
      `INSERT INTO likes (from_user_id, to_user_id, kind)
       VALUES ($1, $2, $3) ON CONFLICT (from_user_id, to_user_id)
       DO UPDATE SET kind = EXCLUDED.kind`,
      [fromId, toId, kind],
    );
    const mutual = await client.query(
      "SELECT 1 FROM likes WHERE from_user_id = $1 AND to_user_id = $2",
      [toId, fromId],
    );
    let matched = false;
    if (mutual.rowCount) {
      const [a, b] = [String(fromId), String(toId)].sort((x, y) =>
        BigInt(x) < BigInt(y) ? -1 : 1,
      );
      await client.query(
        "INSERT INTO matches (user_a, user_b) VALUES ($1, $2) ON CONFLICT DO NOTHING",
        [a, b],
      );
      matched = true;
    }
    await client.query("COMMIT");
    return matched ? "matched" as const : "sent" as const;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function getMatches(id: number | string) {
  const result = await pool.query<DatingUser>(
    `SELECT u.*
     FROM matches m
     JOIN dating_users u
       ON u.telegram_id = CASE WHEN m.user_a = $1 THEN m.user_b ELSE m.user_a END
     WHERE m.user_a = $1 OR m.user_b = $1
     ORDER BY m.created_at DESC`,
    [id],
  );
  return result.rows;
}

export async function getIncomingLikes(id: number | string) {
  const result = await pool.query<DatingUser>(
    `SELECT u.*
     FROM likes l JOIN dating_users u ON u.telegram_id = l.from_user_id
     WHERE l.to_user_id = $1
       AND u.is_complete = TRUE AND u.is_paused = FALSE
       AND NOT EXISTS (
         SELECT 1 FROM hidden_profiles h
         WHERE h.owner_id = $1 AND h.hidden_user_id = u.telegram_id
       )
     ORDER BY l.created_at DESC LIMIT 20`,
    [id],
  );
  return result.rows;
}

export async function hideProfile(ownerId: number | string, hiddenId: string) {
  await pool.query(
    "INSERT INTO hidden_profiles (owner_id, hidden_user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
    [ownerId, hiddenId],
  );
}

export async function createReport(
  reporterId: number | string,
  reportedId: string,
  reason: string,
) {
  await pool.query(
    "INSERT INTO reports (reporter_id, reported_user_id, reason) VALUES ($1, $2, $3)",
    [reporterId, reportedId, reason],
  );
  await hideProfile(reporterId, reportedId);
}

export async function activeRelay(id: number | string) {
  const result = await pool.query<{ id: string; user_a: string; user_b: string }>(
    `SELECT id::text, user_a::text, user_b::text
     FROM relay_sessions
     WHERE active = TRUE AND (user_a = $1 OR user_b = $1)
     LIMIT 1`,
    [id],
  );
  return result.rows[0] ?? null;
}

export async function startRelay(id: number | string, otherId: string) {
  const [a, b] = [String(id), otherId].sort((x, y) =>
    BigInt(x) < BigInt(y) ? -1 : 1,
  );
  const already = await pool.query(
    `SELECT 1 FROM matches
     WHERE user_a = $1 AND user_b = $2`,
    [a, b],
  );
  if (!already.rowCount) return "not_matched" as const;
  try {
    await pool.query(
      "INSERT INTO relay_sessions (user_a, user_b, active) VALUES ($1, $2, TRUE)",
      [a, b],
    );
    return "started" as const;
  } catch (error) {
    if ((error as { code?: string }).code === "23505") return "busy" as const;
    throw error;
  }
}

export async function endRelay(id: number | string, otherId: string) {
  const result = await pool.query(
    `UPDATE relay_sessions SET active = FALSE, ended_at = NOW()
     WHERE active = TRUE
       AND ((user_a = $1 AND user_b = $2) OR (user_a = $2 AND user_b = $1))`,
    [id, otherId],
  );
  return Boolean(result.rowCount);
}

export async function relayMessageCountLastHour(id: number | string) {
  const result = await pool.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM activity_events
     WHERE user_id = $1 AND event_type = 'relay_message'
       AND created_at > NOW() - INTERVAL '1 hour'`,
    [id],
  );
  return Number(result.rows[0]?.count ?? 0);
}

export async function recordRelayMessage(id: number | string) {
  await pool.query(
    "INSERT INTO activity_events (user_id, event_type) VALUES ($1, 'relay_message')",
    [id],
  );
}

export async function extendVip(
  id: number | string,
  chargeId: string,
  amount: number,
) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const inserted = await client.query(
      `INSERT INTO vip_purchases (telegram_payment_charge_id, user_id, amount_stars)
       VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING user_id`,
      [chargeId, id, amount],
    );
    if (inserted.rowCount) {
      await client.query(
        `UPDATE dating_users SET vip_expires_at =
           GREATEST(COALESCE(vip_expires_at, NOW()), NOW()) + INTERVAL '30 days',
           updated_at = NOW()
         WHERE telegram_id = $1`,
        [id],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export function isVip(user: DatingUser) {
  return Boolean(user.vip_expires_at && user.vip_expires_at > new Date());
}

export async function getAdminSummary() {
  const result = await pool.query<{
    users: string;
    active_profiles: string;
    banned_users: string;
    pending_reports: string;
    pending_verifications: string;
  }>(
    `SELECT
       (SELECT COUNT(*) FROM dating_users)::text AS users,
       (SELECT COUNT(*) FROM dating_users WHERE is_complete AND NOT is_paused AND NOT is_banned)::text AS active_profiles,
       (SELECT COUNT(*) FROM dating_users WHERE is_banned)::text AS banned_users,
       (SELECT COUNT(*) FROM reports WHERE reviewed_at IS NULL)::text AS pending_reports,
       (SELECT COUNT(*) FROM dating_users WHERE verification_status = 'pending')::text AS pending_verifications`,
  );
  return result.rows[0]!;
}

export async function getAdminUsers(offset: number, limit = 11) {
  const result = await pool.query<{
    telegram_id: string;
    display_name: string | null;
  }>(
    `SELECT telegram_id::text, display_name
     FROM dating_users
     ORDER BY created_at DESC, telegram_id DESC
     LIMIT $1 OFFSET $2`,
    [limit, offset],
  );
  return result.rows;
}

export async function submitVerification(
  userId: number | string,
  selfieFileId: string,
  idFileId: string,
  userMessageIds: number[],
) {
  const result = await pool.query(
    `UPDATE dating_users
     SET verification_status = 'pending',
         verification_selfie_file_id = $2,
         verification_id_file_id = $3,
         verification_user_message_ids = $4,
         verification_admin_message_ids = '{}',
         verification_submitted_at = NOW(),
         verification_reviewed_at = NULL,
         verification_reviewed_by = NULL,
         flow_state = NULL,
         updated_at = NOW()
     WHERE telegram_id = $1 AND is_complete = TRUE
       AND verification_status IN ('unverified', 'rejected')
     RETURNING telegram_id`,
    [userId, selfieFileId, idFileId, userMessageIds],
  );
  return Boolean(result.rowCount);
}

export async function getPendingVerifications() {
  const result = await pool.query<{
    telegram_id: string;
    language: Language;
    display_name: string | null;
    age: number | null;
    verification_selfie_file_id: string;
    verification_id_file_id: string;
    verification_admin_message_ids: number[];
  }>(
    `SELECT telegram_id::text, language, display_name, age,
            verification_selfie_file_id, verification_id_file_id,
            verification_admin_message_ids
     FROM dating_users
     WHERE verification_status = 'pending'
       AND verification_selfie_file_id IS NOT NULL
       AND verification_id_file_id IS NOT NULL
     ORDER BY verification_submitted_at ASC`,
  );
  return result.rows;
}

export async function setVerificationAdminMessages(userId: string, messageIds: number[]) {
  const result = await pool.query(
    `UPDATE dating_users SET verification_admin_message_ids = $2, updated_at = NOW()
     WHERE telegram_id = $1 AND verification_status = 'pending'`,
    [userId, messageIds],
  );
  return Boolean(result.rowCount);
}

export async function reviewVerification(
  userId: string,
  adminId: number,
  decision: "approved" | "rejected",
) {
  const result = await pool.query<{
    telegram_id: string;
    language: Language;
    verification_user_message_ids: number[];
    verification_admin_message_ids: number[];
  }>(
    `WITH old_media AS MATERIALIZED (
       SELECT verification_user_message_ids, verification_admin_message_ids
       FROM dating_users
       WHERE telegram_id = $1 AND verification_status = 'pending'
     ),
     reviewed AS (
       UPDATE dating_users
       SET verification_status = $2,
           verification_selfie_file_id = NULL,
           verification_id_file_id = NULL,
           verification_user_message_ids = '{}',
           verification_admin_message_ids = '{}',
           verification_reviewed_at = NOW(),
           verification_reviewed_by = $3,
           updated_at = NOW()
       WHERE telegram_id = $1 AND verification_status = 'pending'
       RETURNING telegram_id::text, language
     )
     SELECT reviewed.telegram_id, reviewed.language,
            old_media.verification_user_message_ids,
            old_media.verification_admin_message_ids
     FROM reviewed CROSS JOIN old_media`,
    [userId, decision, adminId],
  );
  return result.rows[0] ?? null;
}

export async function getPendingReports() {
  const result = await pool.query<{
    id: string;
    reporter_id: string;
    reported_user_id: string;
    reason: string;
    created_at: Date;
    display_name: string | null;
    age: number | null;
    is_banned: boolean;
  }>(
    `SELECT r.id::text, r.reporter_id::text, r.reported_user_id::text,
            r.reason, r.created_at, u.display_name, u.age, u.is_banned
     FROM reports r
     JOIN dating_users u ON u.telegram_id = r.reported_user_id
     WHERE r.reviewed_at IS NULL
     ORDER BY r.created_at ASC
     LIMIT 20`,
  );
  return result.rows;
}

export async function reviewReport(reportId: string, adminId: number) {
  const result = await pool.query<{ reported_user_id: string }>(
    `UPDATE reports SET reviewed_at = NOW(), reviewed_by = $2
     WHERE id = $1 AND reviewed_at IS NULL
     RETURNING reported_user_id::text`,
    [reportId, adminId],
  );
  return result.rows[0]?.reported_user_id ?? null;
}

export async function setBanned(
  userId: string,
  adminId: number,
  banned: boolean,
) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `UPDATE dating_users SET is_banned = $2,
         is_paused = CASE WHEN $2 THEN TRUE ELSE is_paused END,
         banned_at = CASE WHEN $2 THEN NOW() ELSE NULL END,
         banned_by = CASE WHEN $2 THEN $3 ELSE NULL END,
         updated_at = NOW()
       WHERE telegram_id = $1`,
      [userId, banned, adminId],
    );
    if (banned) {
      await client.query(
        `UPDATE relay_sessions SET active = FALSE, ended_at = NOW()
         WHERE active = TRUE AND (user_a = $1 OR user_b = $1)`,
        [userId],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function setAdminPaused(userId: string, paused: boolean) {
  await pool.query(
    "UPDATE dating_users SET is_paused = $2, updated_at = NOW() WHERE telegram_id = $1",
    [userId, paused],
  );
}

export async function isUserBanned(id: number | string) {
  const result = await pool.query<{ is_banned: boolean }>(
    "SELECT is_banned FROM dating_users WHERE telegram_id = $1",
    [id],
  );
  return Boolean(result.rows[0]?.is_banned);
}

export async function banReportedUser(reportId: string, adminId: number) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const report = await client.query<{ reported_user_id: string }>(
      `UPDATE reports SET reviewed_at = NOW(), reviewed_by = $2
       WHERE id = $1 AND reviewed_at IS NULL
       RETURNING reported_user_id::text`,
      [reportId, adminId],
    );
    const userId = report.rows[0]?.reported_user_id;
    if (!userId) {
      await client.query("ROLLBACK");
      return null;
    }
    await client.query(
      `UPDATE dating_users SET is_banned = TRUE, is_paused = TRUE,
         banned_at = NOW(), banned_by = $2, updated_at = NOW()
       WHERE telegram_id = $1`,
      [userId, adminId],
    );
    await client.query("COMMIT");
    return userId;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function getBotSetting(key: string) {
  const result = await pool.query<{ value: string }>(
    "SELECT value FROM bot_settings WHERE key = $1",
    [key],
  );
  return result.rows[0]?.value ?? null;
}

export async function setBotSetting(key: string, value: string) {
  await pool.query(
    `INSERT INTO bot_settings (key, value, updated_at)
     VALUES ($1, $2, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [key, value],
  );
}

export async function getBroadcastRecipients() {
  const result = await pool.query<{ telegram_id: string }>(
    `SELECT telegram_id::text FROM dating_users
     WHERE adult_confirmed = TRUE AND is_banned = FALSE
     ORDER BY telegram_id`,
  );
  return result.rows.map((row) => row.telegram_id);
}
