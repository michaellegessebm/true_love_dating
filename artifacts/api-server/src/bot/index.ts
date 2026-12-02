import { Bot } from "grammy";
import { logger } from "../lib/logger";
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
  sendVipInvoice,
  showHome,
  showLikedBy,
  showMatches,
  showNextCandidate,
} from "./flows";
import { activeRelay, getUser } from "./store";

const token = process.env.BOT_TOKEN;
if (!token) {
  throw new Error("BOT_TOKEN is required. Set it in the deployment environment.");
}

export const bot = new Bot(token);

bot.command("start", beginStart);
bot.command("profile", beginProfile);
bot.command("browse", showNextCandidate);
bot.command("matches", showMatches);
bot.command("vip", sendVipInvoice);
bot.command("paysupport", async (ctx) => {
  await ctx.reply("For Telegram Stars payment support, include your Telegram charge ID and contact the bot administrator.");
});
bot.command("cancel", cancelFlow);
bot.command("endchat", async (ctx) => {
  const ended = await cancelRelay(ctx);
  if (!ended) await ctx.reply("You don’t have an active anonymous chat.");
});
bot.command("help", async (ctx) => {
  await ctx.reply(
    "Commands:\n/start — create or open your profile\n/profile — edit your profile\n/browse — find matches\n/matches — view matches and chat options\n/vip — unlock VIP\n/endchat — stop an anonymous relay\n/cancel — cancel profile editing",
    { reply_markup: mainKeyboard() },
  );
});

bot.on("pre_checkout_query", async (ctx) => {
  const query = ctx.preCheckoutQuery;
  const expected = Number(process.env.VIP_PRICE_STARS ?? "200");
  const valid =
    query.currency === "XTR" &&
    query.total_amount === expected &&
    query.invoice_payload === `vip:30:${query.from.id}`;
  await ctx.answerPreCheckoutQuery(valid, valid ? undefined : "This VIP invoice is invalid or expired.");
});

bot.on("message:successful_payment", resolvePayment);

bot.on("callback_query:data", async (ctx) => {
  await handleCallback(ctx);
});

bot.on("message", async (ctx) => {
  if (!ctx.from) return;
  const user = await getUser(ctx.from.id);
  if (user?.flow_state && await handleMessageFlow(ctx)) return;

  const text = "text" in ctx.message ? ctx.message.text : "";
  if (text === "🔥 Find Matches") return showNextCandidate(ctx);
  if (text === "👤 My Profile") return beginProfile(ctx);
  if (text === "💞 My Matches") return showMatches(ctx);
  if (text === "👀 Who liked me") return showLikedBy(ctx);
  if (text === "⭐ VIP") return sendVipInvoice(ctx);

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
      await showHome(ctx, "Use the buttons below or a command.");
    }
  }
});

bot.catch((error) => {
  logger.error({ err: error.error, updateId: error.ctx.update.update_id }, "Telegram update failed");
  throw error.error;
});

export async function registerCommands() {
  await bot.api.setMyCommands([
    { command: "start", description: "Create or open your profile" },
    { command: "profile", description: "Edit your profile" },
    { command: "browse", description: "Find profiles" },
    { command: "matches", description: "View your matches" },
    { command: "vip", description: "See VIP options" },
    { command: "paysupport", description: "Get payment support" },
    { command: "endchat", description: "End your anonymous chat" },
    { command: "cancel", description: "Cancel profile editing" },
  ]);
}

export async function stopBot() {
  await bot.stop();
}
