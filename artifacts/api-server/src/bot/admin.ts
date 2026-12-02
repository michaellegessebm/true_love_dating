import { InlineKeyboard, type Context } from "grammy";
import { logger } from "../lib/logger";
import {
  banReportedUser,
  getAdminSummary,
  getAdminUsers,
  getBotSetting,
  getBroadcastRecipients,
  getPendingVerifications,
  getPendingReports,
  getUser,
  reviewVerification,
  reviewReport,
  setAdminPaused,
  setBanned,
  setBotSetting,
  setVerificationAdminMessages,
  setFlow,
  ensureUser,
  type FlowState,
} from "./store";
import { t, telegramLanguage, type Language } from "./i18n";

const isAdmin = (ctx: Context) =>
  Boolean(ctx.from && process.env.ADMIN_CHAT_ID && String(ctx.from.id) === process.env.ADMIN_CHAT_ID);

const escapeHtml = (value: string) =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

async function getAdminLanguage(ctx: Context): Promise<Language> {
  if (!ctx.from) return "en";
  await ensureUser(ctx.from.id, ctx.from.username, telegramLanguage(ctx.from.language_code));
  return (await getUser(ctx.from.id))?.language ?? "en";
}

function adminKeyboard(discoveryPaused: boolean, language: Language) {
  return new InlineKeyboard()
    .text(t(language, "admin.manageUsers"), "admin:users:0")
    .text(t(language, "admin.findUser"), "admin:user_search").row()
    .text(t(language, "admin.reviewReports"), "admin:reports")
    .text(t(language, "admin.pendingVerifications"), "admin:verifications").row()
    .text(t(language, discoveryPaused ? "admin.resumeDiscovery" : "admin.pauseDiscovery"), "admin:toggle_discovery")
    .text(t(language, "admin.startBroadcast"), "admin:broadcast_begin");
}

export async function adminDashboard(ctx: Context) {
  if (!ctx.from) return;
  if (!isAdmin(ctx)) {
    await ctx.reply(t("en", "admin.access"));
    return;
  }
  const language = await getAdminLanguage(ctx);
  const [summary, paused] = await Promise.all([
    getAdminSummary(),
    getBotSetting("discovery_paused"),
  ]);
  const isPaused = paused === "true";
  await ctx.reply(
    t(language, "admin.dashboard", {
      users: summary.users,
      active: summary.active_profiles,
      banned: summary.banned_users,
      reports: summary.pending_reports,
      verifications: summary.pending_verifications,
      discovery: t(language, isPaused ? "admin.discoveryPaused" : "admin.discoveryActive"),
    }),
    { parse_mode: "HTML", reply_markup: adminKeyboard(isPaused, language) },
  );
}

async function sendAdminUserDetails(ctx: Context, userId: string, language: Language) {
  const user = await getUser(userId);
  if (!user) {
    await ctx.reply(t(language, "admin.noAccount"));
    return;
  }
  const keyboard = new InlineKeyboard()
    .text(t(language, user.is_paused ? "admin.resumeUser" : "admin.pauseUser"), `admin:user:${userId}:pause`)
    .text(t(language, user.is_banned ? "admin.unbanUser" : "admin.banUser"), `admin:user:${userId}:ban`).row()
    .text(t(language, "admin.manageUsers"), "admin:users:0")
    .text(t(language, "admin.findUser"), "admin:user_search");
  const card = t(language, "admin.userCard", {
    name: escapeHtml(user.display_name ?? t(language, "admin.profileIncomplete")),
    userId: user.telegram_id,
    age: user.age ?? t(language, "status.notSet"),
    gender: user.gender ? t(language, `gender.${user.gender}`) : t(language, "status.notSet"),
    city: escapeHtml(user.city ?? t(language, "status.notSet")),
    profile: t(language, user.is_complete ? "admin.profileComplete" : "admin.profileIncomplete"),
    verification: t(language, `verification.status.${user.verification_status}`),
    discovery: t(language, user.is_paused ? "admin.discoveryPaused" : "admin.discoveryActive"),
    account: t(language, user.is_banned ? "admin.accountBanned" : "admin.discoveryActive"),
    reports: t(language, user.is_banned ? "admin.accountBanned" : "admin.reviewReportsHint"),
    phone: escapeHtml(user.share_phone && user.phone_number ? user.phone_number : t(language, "admin.phoneNotShared")),
  });
  if (user.photos[0]) {
    try {
      await ctx.replyWithPhoto(user.photos[0], {
        caption: card,
        parse_mode: "HTML",
        reply_markup: keyboard,
      });
      return;
    } catch (error) {
      logger.warn({ err: error, telegramId: user.telegram_id }, "Could not display user's profile photo to admin");
    }
  }
  await ctx.reply(card, { parse_mode: "HTML", reply_markup: keyboard });
}

export async function notifyAdminOfPhoneShare(ctx: Context, userId: string | number) {
  const adminId = process.env.ADMIN_CHAT_ID;
  if (!adminId || !/^\d{1,20}$/.test(adminId)) return;
  const user = await getUser(userId);
  if (!user?.share_phone || !user.phone_number) return;
  const admin = await getUser(adminId);
  const language = admin?.language ?? "en";
  const caption = t(language, "admin.phoneSharedNotice", {
    name: escapeHtml(user.display_name ?? t(language, "admin.profileIncomplete")),
    userId: user.telegram_id,
    phone: escapeHtml(user.phone_number),
  });
  if (user.photos[0]) {
    try {
      await ctx.api.sendPhoto(adminId, user.photos[0], { caption, parse_mode: "HTML" });
      return;
    } catch (error) {
      logger.warn({ err: error, telegramId: user.telegram_id }, "Could not include profile photo in phone-share notification");
    }
  }
  await ctx.api.sendMessage(adminId, caption, { parse_mode: "HTML" });
}

async function sendAdminUserList(ctx: Context, language: Language, page: number) {
  const users = await getAdminUsers(page * 10, 11);
  if (users.length === 0 && page === 0) {
    await ctx.reply(t(language, "admin.usersEmpty"));
    return;
  }
  const keyboard = new InlineKeyboard();
  for (const user of users.slice(0, 10)) {
    const name = user.display_name?.slice(0, 24);
    keyboard.text(name ? `${name} · ${user.telegram_id}` : user.telegram_id, `admin:member:${user.telegram_id}:view`).row();
  }
  if (page > 0) keyboard.text(t(language, "admin.pagePrevious"), `admin:users:${page - 1}`);
  if (users.length > 10) keyboard.text(t(language, "admin.pageNext"), `admin:users:${page + 1}`);
  if (page > 0 || users.length > 10) keyboard.row();
  keyboard.text(t(language, "admin.findUser"), "admin:user_search")
    .text(t(language, "admin.dashboardHome"), "admin:home");
  await ctx.reply(
    `${t(language, "admin.usersHeading")}\n${t(language, "admin.pageLabel", { page: page + 1 })}`,
    { reply_markup: keyboard },
  );
}

export async function adminUsers(ctx: Context) {
  if (!isAdmin(ctx)) {
    await ctx.reply(t("en", "admin.access"));
    return;
  }
  await sendAdminUserList(ctx, await getAdminLanguage(ctx), 0);
}

export async function adminReports(ctx: Context) {
  if (!isAdmin(ctx)) {
    await ctx.reply(t("en", "admin.access"));
    return;
  }
  const language = await getAdminLanguage(ctx);
  const reports = await getPendingReports();
  if (reports.length === 0) {
    await ctx.reply(t(language, "admin.noReports"));
    return;
  }
  await ctx.reply(t(language, "admin.reportCount", { count: reports.length }));
  for (const report of reports) {
    const reasonKey = report.reason === "spam"
      ? "discovery.reportSpam"
      : report.reason === "fake" ? "discovery.reportFake"
      : report.reason === "underage" ? "discovery.reportUnderage"
      : "discovery.reportInappropriate";
    await ctx.reply(
      t(language, "admin.reportCard", {
        id: report.id,
        reason: t(language, reasonKey),
        name: escapeHtml(report.display_name ?? t(language, "admin.profileIncomplete")),
        userId: report.reported_user_id,
        reporter: report.reporter_id,
        age: report.age ?? t(language, "status.notSet"),
        status: t(language, report.is_banned ? "admin.accountBanned" : "admin.discoveryActive"),
      }),
      {
        parse_mode: "HTML",
        reply_markup: new InlineKeyboard()
          .text(t(language, "admin.markReviewed"), `admin:report:${report.id}:review`)
          .text(t(language, "admin.banAndReview"), `admin:report:${report.id}:ban`),
      },
    );
  }
}

export async function adminUserCommand(ctx: Context) {
  if (!isAdmin(ctx) || !ctx.from) {
    await ctx.reply(t("en", "admin.access"));
    return;
  }
  const language = await getAdminLanguage(ctx);
  const userId = String(ctx.match ?? "").trim();
  if (!/^\d{1,20}$/.test(userId)) {
    await ctx.reply(t(language, "admin.usage"));
    return;
  }
  await sendAdminUserDetails(ctx, userId, language);
}

async function deleteVerificationMessages(
  ctx: Context,
  userId: string,
  userMessageIds: number[],
  adminMessageIds: number[],
) {
  const adminId = process.env.ADMIN_CHAT_ID;
  const deletions = [
    ...userMessageIds.map((messageId) => ctx.api.deleteMessage(userId, messageId)),
    ...(adminId
      ? adminMessageIds.map((messageId) => ctx.api.deleteMessage(adminId, messageId))
      : []),
  ];
  const results = await Promise.allSettled(deletions);
  const failed = results.filter((result) => result.status === "rejected").length;
  if (failed) {
    logger.warn({ failed }, "Some verification messages could not be deleted by Telegram");
  }
}

async function sendVerificationForReview(
  ctx: Context,
  request: Awaited<ReturnType<typeof getPendingVerifications>>[number],
) {
  const adminId = process.env.ADMIN_CHAT_ID;
  if (!adminId || !/^\d{1,20}$/.test(adminId)) {
    throw new Error("A valid ADMIN_CHAT_ID is required to review verification requests");
  }
  const admin = await getUser(adminId);
  const language = admin?.language ?? "en";
  const name = escapeHtml(request.display_name ?? t(language, "admin.profileIncomplete"));
  const captionValues = { name, userId: request.telegram_id };
  const sentMessages: number[] = [];
  try {
    const selfie = await ctx.api.sendPhoto(adminId, request.verification_selfie_file_id, {
      caption: t(language, "admin.verificationSelfieCaption", captionValues),
      parse_mode: "HTML",
    });
    sentMessages.push(selfie.message_id);
    const idPhoto = await ctx.api.sendPhoto(adminId, request.verification_id_file_id, {
      caption: t(language, "admin.verificationIdCaption", captionValues),
      parse_mode: "HTML",
    });
    sentMessages.push(idPhoto.message_id);
    const saved = await setVerificationAdminMessages(request.telegram_id, sentMessages);
    if (!saved) {
      await deleteVerificationMessages(ctx, request.telegram_id, [], sentMessages);
      return;
    }
    await ctx.api.editMessageReplyMarkup(adminId, idPhoto.message_id, {
      reply_markup: new InlineKeyboard()
        .text(t(language, "admin.approveVerification"), `admin:verification:${request.telegram_id}:approve`)
        .text(t(language, "admin.rejectVerification"), `admin:verification:${request.telegram_id}:reject`),
    });
  } catch (error) {
    await setVerificationAdminMessages(request.telegram_id, []);
    await deleteVerificationMessages(ctx, request.telegram_id, [], sentMessages);
    throw error;
  }
}

export async function adminVerifications(ctx: Context) {
  if (!isAdmin(ctx)) {
    await ctx.reply(t("en", "admin.access"));
    return;
  }
  const language = await getAdminLanguage(ctx);
  const pending = await getPendingVerifications();
  if (pending.length === 0) {
    await ctx.reply(t(language, "admin.verificationsEmpty"));
    return;
  }
  await ctx.reply(t(language, "admin.verificationQueueCount", { count: pending.length }));
  for (const request of pending) {
    if (request.verification_admin_message_ids.length >= 2) continue;
    try {
      await sendVerificationForReview(ctx, request);
    } catch {
      logger.error("Could not send verification photos to the configured admin");
    }
  }
}

export async function notifyAdminOfVerification(
  ctx: Context,
  userId: string,
) {
  const request = (await getPendingVerifications()).find((item) => item.telegram_id === userId);
  if (!request) return;
  await sendVerificationForReview(ctx, request);
}

export async function beginAdminBroadcast(ctx: Context) {
  if (!ctx.from || !isAdmin(ctx)) {
    await ctx.reply(t("en", "admin.access"));
    return;
  }
  const language = await getAdminLanguage(ctx);
  await setFlow(ctx.from.id, { step: "admin:broadcast_message" });
  await ctx.reply(t(language, "admin.sendAnnouncement"));
}

export async function handleAdminMessage(ctx: Context) {
  if (!ctx.from || !ctx.message || !isAdmin(ctx)) return false;
  const user = await getUser(ctx.from.id);
  const language = user?.language ?? "en";
  if (user?.flow_state?.step === "admin:user_lookup") {
    const userId = "text" in ctx.message ? (ctx.message.text ?? "").trim() : "";
    if (!/^\d{1,20}$/.test(userId)) {
      await ctx.reply(t(language, "admin.lookupInvalid"), {
        reply_markup: new InlineKeyboard().text(t(language, "admin.cancel"), "admin:user_search_cancel"),
      });
      return true;
    }
    await setFlow(ctx.from.id, null);
    await sendAdminUserDetails(ctx, userId, language);
    return true;
  }
  if (user?.flow_state?.step === "admin:broadcast_confirm") {
    await ctx.reply(t(language, "admin.confirmPreview"));
    return true;
  }
  if (user?.flow_state?.step !== "admin:broadcast_message") return false;
  const text = "text" in ctx.message ? (ctx.message.text ?? "").trim() : "";
  if (!text || text.startsWith("/") || text.length > 4000) {
    await ctx.reply(t(language, "admin.broadcastInvalid"));
    return true;
  }
  const state: FlowState = { step: "admin:broadcast_confirm", text };
  await setFlow(ctx.from.id, state);
  await ctx.reply(t(language, "admin.broadcastPreview", { text }), {
    reply_markup: new InlineKeyboard()
      .text(t(language, "admin.sendAll"), "admin:broadcast_confirm")
      .text(t(language, "admin.cancel"), "admin:broadcast_cancel"),
  });
  return true;
}

async function sendBroadcast(ctx: Context, adminId: number, text: string, language: Language) {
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
  await ctx.api.sendMessage(adminId, t(language, "admin.broadcastFinished", { sent, failed }));
}

export async function handleAdminCallback(ctx: Context) {
  if (!ctx.from || !ctx.callbackQuery || !("data" in ctx.callbackQuery) || typeof ctx.callbackQuery.data !== "string") return;
  if (!isAdmin(ctx)) {
    await ctx.answerCallbackQuery({ text: t("en", "admin.only"), show_alert: true });
    return;
  }
  const data = ctx.callbackQuery.data;
  await ctx.answerCallbackQuery();
  const adminId = ctx.from.id;
  const language = await getAdminLanguage(ctx);

  if (data === "admin:home") {
    await adminDashboard(ctx);
    return;
  }
  if (data.startsWith("admin:users:")) {
    const page = Number(data.slice("admin:users:".length));
    if (!Number.isSafeInteger(page) || page < 0 || page > 10000) return;
    await sendAdminUserList(ctx, language, page);
    return;
  }
  if (data === "admin:user_search") {
    await setFlow(adminId, { step: "admin:user_lookup" });
    await ctx.reply(t(language, "admin.lookupPrompt"), {
      reply_markup: new InlineKeyboard().text(t(language, "admin.cancel"), "admin:user_search_cancel"),
    });
    return;
  }
  if (data === "admin:user_search_cancel") {
    await setFlow(adminId, null);
    await ctx.reply(t(language, "admin.lookupCancelled"));
    return;
  }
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
  if (data === "admin:verifications") {
    await adminVerifications(ctx);
    return;
  }
  if (data === "admin:broadcast_begin") {
    await beginAdminBroadcast(ctx);
    return;
  }
  if (data === "admin:broadcast_cancel") {
    await setFlow(adminId, null);
    await ctx.reply(t(language, "admin.broadcastCancelled"));
    return;
  }
  if (data === "admin:broadcast_confirm") {
    const user = await getUser(adminId);
    if (user?.flow_state?.step !== "admin:broadcast_confirm" || !user.flow_state.text) {
      await ctx.reply(t(language, "admin.noPendingBroadcast"));
      return;
    }
    const text = user.flow_state.text;
    await setFlow(adminId, null);
    const recipients = await getBroadcastRecipients();
    await ctx.reply(t(language, "admin.broadcastQueued", { count: recipients.length }));
    void sendBroadcast(ctx, adminId, text, language).catch((error: unknown) => {
      logger.error({ err: error }, "Admin broadcast failed");
    });
    return;
  }

  const [, type, targetId, action] = data.split(":");
  if (type === "member" && targetId && action === "view") {
    await sendAdminUserDetails(ctx, targetId, language);
    return;
  }
  if (type === "report" && targetId && action === "review") {
    const reportedId = await reviewReport(targetId, adminId);
    await ctx.reply(t(language, reportedId ? "admin.reportReviewed" : "admin.reportAlreadyReviewed", { id: targetId }));
    return;
  }
  if (type === "report" && targetId && action === "ban") {
    const userId = await banReportedUser(targetId, adminId);
    await ctx.reply(t(language, userId ? "admin.accountBannedReviewed" : "admin.reportAlreadyReviewed", { userId: userId ?? "", id: targetId }));
    return;
  }
  if (type === "verification" && targetId && (action === "approve" || action === "reject")) {
    const decision = action === "approve" ? "approved" : "rejected";
    const review = await reviewVerification(targetId, adminId, decision);
    if (!review) {
      await ctx.reply(t(language, "admin.verificationAlreadyHandled"));
      return;
    }
    await deleteVerificationMessages(
      ctx,
      review.telegram_id,
      review.verification_user_message_ids,
      review.verification_admin_message_ids,
    );
    try {
      await ctx.api.sendMessage(
        review.telegram_id,
        t(review.language, decision === "approved" ? "verification.approved" : "verification.rejected"),
      );
    } catch (error) {
      logger.warn({ err: error, userId: review.telegram_id }, "Could not notify user of verification decision");
    }
    await ctx.reply(t(language, decision === "approved" ? "admin.verificationApproved" : "admin.verificationRejected", {
      userId: review.telegram_id,
    }));
    return;
  }
  if (type === "user" && targetId && action === "ban") {
    const user = await getUser(targetId);
    if (!user) {
      await ctx.reply(t(language, "admin.noAccount"));
      return;
    }
    await setBanned(targetId, adminId, !user.is_banned);
    await ctx.reply(t(language, user.is_banned ? "admin.accountUnbanned" : "admin.accountBannedDiscovery", { userId: targetId }));
    await sendAdminUserDetails(ctx, targetId, language);
    return;
  }
  if (type === "user" && targetId && action === "pause") {
    const user = await getUser(targetId);
    if (!user) {
      await ctx.reply(t(language, "admin.noAccount"));
      return;
    }
    await setAdminPaused(targetId, !user.is_paused);
    await ctx.reply(t(language, user.is_paused ? "admin.userDiscoveryResumed" : "admin.userDiscoveryPaused", { userId: targetId }));
    await sendAdminUserDetails(ctx, targetId, language);
  }
}
