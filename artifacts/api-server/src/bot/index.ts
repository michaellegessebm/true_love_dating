import { Bot } from "grammy";
import { logger } from "../lib/logger";
import {
  adminDashboard,
  adminReports,
  adminUserCommand,
  adminUsers,
  adminVerifications,
  beginAdminBroadcast,
  handleAdminCallback,
  handleAdminMessage,
} from "./admin";
import {
  beginProfile,
  beginStart,
  cancelFlow,
  cancelRelay,
  confirmAdultStart,
  handleCallback,
  handleMessageFlow,
  mainKeyboard,
  relayIncomingMessage,
  resolvePayment,
  requestVerification,
  showLanguagePicker,
  sendVipInvoice,
  showHome,
  showLikedBy,
  showMatches,
  showNextCandidate,
} from "./flows";
import { activeRelay, getUser, isUserBanned } from "./store";
import { getMenuAction, t } from "./i18n";

const token = process.env.BOT_TOKEN;
if (!token) {
  throw new Error("BOT_TOKEN is required. Set it in the deployment environment.");
}

export const bot = new Bot(token);

bot.use(async (ctx, next) => {
  if (!ctx.from || String(ctx.from.id) === process.env.ADMIN_CHAT_ID) {
    await next();
    return;
  }
  if (await isUserBanned(ctx.from.id)) {
    const user = await getUser(ctx.from.id);
    const message = t(user?.language ?? "en", "account.restricted");
    if (ctx.callbackQuery) await ctx.answerCallbackQuery({ text: message, show_alert: true });
    else if (ctx.message) await ctx.reply(message);
    return;
  }
  await next();
});

bot.command("start", beginStart);
bot.command("profile", beginProfile);
bot.command("browse", showNextCandidate);
bot.command("matches", showMatches);
bot.command("vip", sendVipInvoice);
bot.command("language", showLanguagePicker);
bot.command("verify", requestVerification);
bot.command("paysupport", async (ctx) => {
  const user = ctx.from ? await getUser(ctx.from.id) : null;
  await ctx.reply(t(user?.language ?? "en", "support.payment"));
});
bot.command("cancel", cancelFlow);
bot.command("endchat", async (ctx) => {
  const ended = await cancelRelay(ctx);
  if (!ended) {
    const user = ctx.from ? await getUser(ctx.from.id) : null;
    await ctx.reply(t(user?.language ?? "en", "match.noActive"));
  }
});
bot.command("help", async (ctx) => {
  const user = ctx.from ? await getUser(ctx.from.id) : null;
  const language = user?.language ?? "en";
  await ctx.reply(t(language, "help.commands"), { reply_markup: mainKeyboard(language) });
});
bot.command("admin", adminDashboard);
bot.command("adminreports", adminReports);
bot.command("adminverifications", adminVerifications);
bot.command("adminusers", adminUsers);
bot.command("adminuser", adminUserCommand);
bot.command("adminbroadcast", beginAdminBroadcast);

bot.on("pre_checkout_query", async (ctx) => {
  const query = ctx.preCheckoutQuery;
  const expected = Number(process.env.VIP_PRICE_STARS ?? "200");
  const valid =
    query.currency === "XTR" &&
    query.total_amount === expected &&
    query.invoice_payload === `vip:30:${query.from.id}`;
  const user = await getUser(query.from.id);
  await ctx.answerPreCheckoutQuery(valid, valid ? undefined : t(user?.language ?? "en", "support.checkoutInvalid"));
});

bot.on("message:successful_payment", resolvePayment);

bot.on("callback_query:data", async (ctx) => {
  if (ctx.callbackQuery.data.startsWith("admin:")) {
    await handleAdminCallback(ctx);
    return;
  }
  await handleCallback(ctx);
});

bot.on("message", async (ctx) => {
  if (!ctx.from) return;
  if (await handleAdminMessage(ctx)) return;
  const user = await getUser(ctx.from.id);
  if (user?.flow_state && await handleMessageFlow(ctx)) return;

  const text = "text" in ctx.message ? ctx.message.text : "";
  const action = getMenuAction(text);
  if (action === "find") return showNextCandidate(ctx);
  if (action === "profile") return beginProfile(ctx);
  if (action === "matches") return showMatches(ctx);
  if (action === "likes") return showLikedBy(ctx);
  if (action === "vip") return sendVipInvoice(ctx);
  if (action === "language") return showLanguagePicker(ctx);

  const relay = await activeRelay(ctx.from.id);
  if (relay) {
    await relayIncomingMessage(ctx);
    return;
  }
  if (text && !text.startsWith("/")) {
    const profile = await getUser(ctx.from.id);
    if (!profile?.is_complete) {
      await confirmAdultStart(ctx);
    } else {
      await showHome(ctx, "home.buttonHelp");
    }
  }
});

bot.catch((error) => {
  logger.error({ err: error.error, updateId: error.ctx.update.update_id }, "Telegram update failed");
  throw error.error;
});

export async function registerCommands() {
  const commands = [
    { command: "start", description: "Create or open your profile" },
    { command: "profile", description: "Edit your profile" },
    { command: "browse", description: "Find profiles" },
    { command: "matches", description: "View your matches" },
    { command: "vip", description: "See VIP options" },
    { command: "language", description: "Change bot language" },
    { command: "verify", description: "Request profile verification" },
    { command: "paysupport", description: "Get payment support" },
    { command: "endchat", description: "End your anonymous chat" },
    { command: "cancel", description: "Cancel profile editing" },
  ];
  await bot.api.setMyCommands(commands);
  const adminChatId = process.env.ADMIN_CHAT_ID;
  if (adminChatId && /^\d{1,20}$/.test(adminChatId)) {
    await bot.api.setMyCommands(
      [
        ...commands,
        { command: "admin", description: "Open admin controls" },
        { command: "adminreports", description: "Review pending reports" },
        { command: "adminverifications", description: "Review selfie and ID verification requests" },
        { command: "adminusers", description: "Browse and manage user accounts" },
        { command: "adminuser", description: "Inspect a user by Telegram ID" },
        { command: "adminbroadcast", description: "Prepare a broadcast" },
      ],
      { scope: { type: "chat", chat_id: Number(adminChatId) } },
    );
  }
}

export async function stopBot() {
  await bot.stop();
}
