import { InlineKeyboard, type Context } from "grammy";
import { logger } from "../lib/logger";
import {
  banReportedUser,
  getAdminSummary,
  getBotSetting,
  getBroadcastRecipients,
  getPendingReports,
  getUser,
  reviewReport,
  setAdminPaused,
  setBanned,
  setBotSetting,
  setFlow,
  ensureUser,
  type FlowState,
} from "./store";

const isAdmin = (ctx: Context) =>
  Boolean(ctx.from && process.env.ADMIN_CHAT_ID && String(ctx.from.id) === process.env.ADMIN_CHAT_ID);

const escapeHtml = (value: string) =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

function adminKeyboard(discoveryPaused: boolean) {
  return new InlineKeyboard()
    .text("Review reports", "admin:reports")
    .text(discoveryPaused ? "Resume global discovery" : "Pause global discovery", "admin:toggle_discovery").row()
    .text("Start broadcast", "admin:broadcast_begin");
}

export async function adminDashboard(ctx: Context) {
  if (!ctx.from) return;
  if (!isAdmin(ctx)) {
    await ctx.reply("This command is only available to the configured administrator.");
    return;
  }
  const [summary, paused] = await Promise.all([
    getAdminSummary(),
    getBotSetting("discovery_paused"),
  ]);
  const isPaused = paused === "true";
  await ctx.reply(
    `<b>Admin controls</b>\nUsers: ${summary.users}\nActive profiles: ${summary.active_profiles}\nBanned accounts: ${summary.banned_users}\nPending reports: ${summary.pending_reports}\nDiscovery: ${isPaused ? "Paused" : "Active"}\n\nUse /adminuser &lt;Telegram ID&gt; to inspect an account.`,
    { parse_mode: "HTML", reply_markup: adminKeyboard(isPaused) },
  );
}

export async function adminReports(ctx: Context) {
  if (!isAdmin(ctx)) {
    await ctx.reply("This command is only available to the configured administrator.");
    return;
  }
  const reports = await getPendingReports();
  if (reports.length === 0) {
    await ctx.reply("There are no pending reports.");
    return;
  }
  await ctx.reply(`Showing ${reports.length} pending report${reports.length === 1 ? "" : "s"}.`);
  for (const report of reports) {
    await ctx.reply(
      `<b>Report #${report.id}</b>\nReason: ${escapeHtml(report.reason)}\nReported account: ${escapeHtml(report.display_name ?? "Incomplete profile")} (${report.reported_user_id})\nReporter: ${report.reporter_id}\nAge: ${report.age ?? "Not set"}\nStatus: ${report.is_banned ? "Banned" : "Active"}`,
      {
        parse_mode: "HTML",
        reply_markup: new InlineKeyboard()
          .text("Mark reviewed", `admin:report:${report.id}:review`)
          .text("Ban and review", `admin:report:${report.id}:ban`),
      },
    );
  }
}

export async function adminUserCommand(ctx: Context) {
  if (!isAdmin(ctx) || !ctx.from) {
    await ctx.reply("This command is only available to the configured administrator.");
    return;
  }
  const userId = String(ctx.match ?? "").trim();
  if (!/^\d{1,20}$/.test(userId)) {
    await ctx.reply("Usage: /adminuser <Telegram ID>");
    return;
  }
  const user = await getUser(userId);
  if (!user) {
    await ctx.reply("No account exists for that Telegram ID.");
    return;
  }
  const keyboard = new InlineKeyboard()
    .text(user.is_paused ? "Resume discovery" : "Pause discovery", `admin:user:${userId}:pause`)
    .text(user.is_banned ? "Unban account" : "Ban account", `admin:user:${userId}:ban`);
  await ctx.reply(
    `<b>${escapeHtml(user.display_name ?? "Incomplete account")}</b>\nID: ${user.telegram_id}\nAge: ${user.age ?? "Not set"}\nGender: ${user.gender ?? "Not set"}\nCity: ${escapeHtml(user.city ?? "Not set")}\nProfile: ${user.is_complete ? "Complete" : "Incomplete"}\nDiscovery: ${user.is_paused ? "Paused" : "Active"}\nAccount: ${user.is_banned ? "Banned" : "Active"}\nReports: ${user.is_banned ? "Account banned" : "Use /adminreports to review reports"}`,
    { parse_mode: "HTML", reply_markup: keyboard },
  );
}

export async function beginAdminBroadcast(ctx: Context) {
  if (!ctx.from || !isAdmin(ctx)) {
    await ctx.reply("This command is only available to the configured administrator.");
    return;
  }
  await ensureUser(ctx.from.id, ctx.from.username);
  await setFlow(ctx.from.id, { step: "admin:broadcast_message" });
  await ctx.reply("Send the announcement text. Nothing is sent until you confirm the preview.");
}

export async function handleAdminMessage(ctx: Context) {
  if (!ctx.from || !ctx.message || !isAdmin(ctx)) return false;
  const user = await getUser(ctx.from.id);
  if (user?.flow_state?.step === "admin:broadcast_confirm") {
    await ctx.reply("Review the broadcast preview above, then confirm or cancel it.");
    return true;
  }
  if (user?.flow_state?.step !== "admin:broadcast_message") return false;
  const text = "text" in ctx.message ? (ctx.message.text ?? "").trim() : "";
  if (!text || text.startsWith("/") || text.length > 4000) {
    await ctx.reply("Send plain text between 1 and 4,000 characters, or use /cancel to stop.");
    return true;
  }
  const state: FlowState = { step: "admin:broadcast_confirm", text };
  await setFlow(ctx.from.id, state);
  await ctx.reply(`Broadcast preview:\n\n${text}`, {
    reply_markup: new InlineKeyboard()
      .text("Send to all eligible users", "admin:broadcast_confirm")
      .text("Cancel", "admin:broadcast_cancel"),
  });
  return true;
}

async function sendBroadcast(ctx: Context, adminId: number, text: string) {
  const recipients = await getBroadcastRecipients();
  let sent = 0;
  let failed = 0;
  for (let offset = 0; offset < recipients.length; offset += 20) {
    const batch = recipients.slice(offset, offset + 20);
    const results = await Promise.allSettled(
      batch.map((chatId) => ctx.api.sendMessage(chatId, text)),
    );
    for (const result of results) {
      if (result.status === "fulfilled") sent += 1;
      else failed += 1;
    }
    if (offset + 20 < recipients.length) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
  await ctx.api.sendMessage(adminId, `Broadcast finished.\nSent: ${sent}\nCould not deliver: ${failed}`);
}

export async function handleAdminCallback(ctx: Context) {
  if (!ctx.from || !ctx.callbackQuery || !("data" in ctx.callbackQuery) || typeof ctx.callbackQuery.data !== "string") return;
  if (!isAdmin(ctx)) {
    await ctx.answerCallbackQuery({ text: "Administrator only.", show_alert: true });
    return;
  }
  const data = ctx.callbackQuery.data;
  await ctx.answerCallbackQuery();
  const adminId = ctx.from.id;

  if (data === "admin:reports") {
    await adminReports(ctx);
    return;
  }
  if (data === "admin:toggle_discovery") {
    const paused = (await getBotSetting("discovery_paused")) === "true";
    await setBotSetting("discovery_paused", paused ? "false" : "true");
    await adminDashboard(ctx);
    return;
  }
  if (data === "admin:broadcast_begin") {
    await beginAdminBroadcast(ctx);
    return;
  }
  if (data === "admin:broadcast_cancel") {
    await setFlow(adminId, null);
    await ctx.reply("Broadcast cancelled; nothing was sent.");
    return;
  }
  if (data === "admin:broadcast_confirm") {
    const user = await getUser(adminId);
    if (user?.flow_state?.step !== "admin:broadcast_confirm" || !user.flow_state.text) {
      await ctx.reply("There is no pending broadcast to send.");
      return;
    }
    const text = user.flow_state.text;
    await setFlow(adminId, null);
    const recipients = await getBroadcastRecipients();
    await ctx.reply(`Broadcast queued for ${recipients.length} eligible users.`);
    void sendBroadcast(ctx, adminId, text).catch((error: unknown) => {
      logger.error({ err: error }, "Admin broadcast failed");
    });
    return;
  }

  const [, type, targetId, action] = data.split(":");
  if (type === "report" && targetId && action === "review") {
    const reportedId = await reviewReport(targetId, adminId);
    await ctx.reply(reportedId ? `Report #${targetId} marked reviewed.` : "That report was already reviewed.");
    return;
  }
  if (type === "report" && targetId && action === "ban") {
    const userId = await banReportedUser(targetId, adminId);
    await ctx.reply(userId ? `Account ${userId} banned and report #${targetId} reviewed.` : "That report was already reviewed.");
    return;
  }
  if (type === "user" && targetId && action === "ban") {
    const user = await getUser(targetId);
    if (!user) {
      await ctx.reply("No account exists for that Telegram ID.");
      return;
    }
    await setBanned(targetId, adminId, !user.is_banned);
    await ctx.reply(user.is_banned ? `Account ${targetId} unbanned.` : `Account ${targetId} banned and discovery paused.`);
    return;
  }
  if (type === "user" && targetId && action === "pause") {
    const user = await getUser(targetId);
    if (!user) {
      await ctx.reply("No account exists for that Telegram ID.");
      return;
    }
    await setAdminPaused(targetId, !user.is_paused);
    await ctx.reply(user.is_paused ? `Discovery resumed for ${targetId}.` : `Discovery paused for ${targetId}.`);
  }
}
