import express, { type Express } from "express";
import cors from "cors";
import pinoHttp from "pino-http";
import { timingSafeEqual } from "node:crypto";
import router from "./routes";
import { logger } from "./lib/logger";
import { bot } from "./bot";

const app: Express = express();

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
app.use(cors());
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true }));

// Keep the uptime endpoint independent of PostgreSQL and bot API calls.
app.get(["/health", "/api/health"], (_req, res) => {
  res.status(200).type("text/plain").send("OK");
});

const webhookUrl = process.env.WEBHOOK_URL;
const webhookSecret = process.env.WEBHOOK_SECRET;
let webhookPath = "/telegram/webhook";
if (webhookUrl) {
  try {
    const parsed = new URL(webhookUrl);
    if (parsed.protocol !== "https:" || parsed.pathname === "/") {
      throw new Error("Webhook URL must use HTTPS and include its endpoint path.");
    }
    webhookPath = parsed.pathname;
  } catch {
    throw new Error("WEBHOOK_URL must be a valid HTTPS URL with a path such as /telegram/webhook.");
  }
  if (!webhookSecret || webhookSecret.length < 32 || webhookSecret.length > 256 || !/^[A-Za-z0-9_-]+$/.test(webhookSecret)) {
    throw new Error("WEBHOOK_SECRET must be 32–256 characters using only letters, numbers, underscores, or hyphens.");
  }
}
const webhookPaths = [...new Set([webhookPath, "/telegram/webhook", "/api/telegram/webhook"])];

app.post(webhookPaths, async (req, res) => {
  if (webhookSecret) {
    const supplied = req.header("x-telegram-bot-api-secret-token") ?? "";
    const expected = Buffer.from(webhookSecret);
    const received = Buffer.from(supplied);
    if (expected.length !== received.length || !timingSafeEqual(expected, received)) {
      res.status(401).send("Unauthorized");
      return;
    }
  }
  if (!bot.isInited()) {
    res.setHeader("Retry-After", "1");
    res.sendStatus(503);
    return;
  }
  try {
    await bot.handleUpdate(req.body);
    res.sendStatus(200);
  } catch (error) {
    logger.error({ err: error }, "Failed to process Telegram webhook update");
    res.sendStatus(500);
  }
});

app.use("/api", router);

export default app;
