import express from "express";
import dotenv from "dotenv";

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;

const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID;
const SHEET_WEBAPP_URL = process.env.SHEET_WEBAPP_URL;

app.use(express.json());

app.get("/", (req, res) => {
  res.send("LotPulse server is running");
});

async function sendTelegramMessage(chatId, text) {
  const url = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`;

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      chat_id: chatId,
      text
    })
  });

  const data = await response.json();

  if (!data.ok) {
    throw new Error(data.description || "Telegram send failed");
  }

  return data;
}

async function upsertUserToSheet({ telegram_user_id, telegram_username, display_name }) {
  if (!SHEET_WEBAPP_URL) {
    throw new Error("SHEET_WEBAPP_URL is not set");
  }

  const response = await fetch(SHEET_WEBAPP_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      action: "upsert_user",
      telegram_user_id,
      telegram_username,
      display_name,
      now: new Date().toISOString()
    })
  });

  const data = await response.json();

  if (!data.ok) {
    throw new Error(data.error || "Failed to upsert user in sheet");
  }

  return data;
}

app.post("/telegram/webhook", async (req, res) => {
  try {
    const msg = req.body?.message;

    if (!msg || !msg.from) {
      return res.sendStatus(200);
    }

    const user = msg.from;
    const text = msg.text || "";

    const telegram_user_id = String(user.id);
    const telegram_username = user.username || "";
    const display_name =
      [user.first_name, user.last_name].filter(Boolean).join(" ") ||
      telegram_username ||
      `User ${telegram_user_id}`;

    await upsertUserToSheet({
      telegram_user_id,
      telegram_username,
      display_name
    });

    if (text.startsWith("/start")) {
      await sendTelegramMessage(
        user.id,
        "Welcome to LotPulse.\nYour account has been linked successfully."
      );
    }

    return res.sendStatus(200);
  } catch (error) {
    console.error("Webhook error:", error);
    return res.sendStatus(200);
  }
});

app.post("/api/events/departure", async (req, res) => {
  try {
    const {
      telegram_user_id,
      lot_id,
      lot_name,
      event_type,
      timestamp,
      source
    } = req.body;

    if (!telegram_user_id || !lot_id || !event_type || !timestamp || !source) {
      return res.status(400).json({
        ok: false,
        error: "Missing required fields"
      });
    }

    const message =
      `[LotPulse]\n` +
      `Departure confirmed\n` +
      `User: ${telegram_user_id}\n` +
      `Lot: ${lot_name || lot_id}\n` +
      `Time: ${timestamp}\n` +
      `Source: ${source}`;

    let telegramData = null;

    if (TELEGRAM_CHAT_ID) {
      telegramData = await sendTelegramMessage(TELEGRAM_CHAT_ID, message);
    }

    return res.json({
      ok: true,
      logged: true,
      telegram: telegramData
    });
  } catch (error) {
    console.error("Departure API error:", error);

    return res.status(500).json({
      ok: false,
      error: error.message,
      stack: error.stack
    });
  }
});

app.listen(PORT, () => {
  console.log(`LotPulse server running on port ${PORT}`);
});
