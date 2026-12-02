import "dotenv/config";
import app from "./app";
import { logger } from "./lib/logger";
import { pool } from "@workspace/db";
import { bot, registerCommands } from "./bot";

const port = Number(process.env["PORT"] ?? "3000");

if (!Number.isInteger(port) || port <= 0 || port > 65535) {
  throw new Error(`Invalid PORT value: "${process.env["PORT"]}"`);
}

const server = app.listen(port, () => {
  logger.info({ port }, "Server listening");
  void startBotService();
});

async function startBotService() {
  try {
    await bot.init();
    await registerCommands();
    const webhookUrl = process.env.WEBHOOK_URL;
    if (webhookUrl) {
      await bot.api.setWebhook(webhookUrl, {
        secret_token: process.env.WEBHOOK_SECRET,
        allowed_updates: ["message", "callback_query", "pre_checkout_query"],
      });
      logger.info("Telegram webhook registered");
      return;
    }
    await bot.api.deleteWebhook();
    logger.info("Starting Telegram long polling for local development");
    void bot.start().catch((err: unknown) => {
      logger.error({ err }, "Telegram long polling stopped unexpectedly");
      process.exitCode = 1;
    });
  } catch (err) {
    logger.error({ err }, "Unable to start Telegram bot");
    server.close(() => {
      process.exitCode = 1;
    });
  }
}

async function shutdown(signal: string) {
  logger.info({ signal }, "Shutting down");
  server.close();
  try {
    await bot.stop();
  } catch {
    // Long polling may not have started in webhook mode.
  }
  await pool.end();
}

process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));
