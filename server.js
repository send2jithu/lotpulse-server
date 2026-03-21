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
  if (!TELEGRAM_BOT_TOKEN) {
    throw new Error("TELEGRAM_BOT_TOKEN is not set");
  }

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

  const rawText = await response.text();

  let data;
  try {
    data = JSON.parse(rawText);
  } catch {
    throw new Error(`Telegram did not return JSON. Raw response: ${rawText.slice(0, 300)}`);
  }

  if (!data.ok) {
    throw new Error(data.description || "Telegram send failed");
  }

  return data;
}

async function callSheet(params) {
  if (!SHEET_WEBAPP_URL) {
    throw new Error("SHEET_WEBAPP_URL is not set");
  }

  const url = new URL(SHEET_WEBAPP_URL);

  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null) {
      url.searchParams.set(key, String(value));
    }
  });

  const response = await fetch(url.toString(), {
    method: "GET",
    redirect: "follow"
  });

  const rawText = await response.text();
  console.log("Apps Script response status:", response.status);
  console.log("Apps Script response body:", rawText);

  let data;
  try {
    data = JSON.parse(rawText);
  } catch {
    throw new Error(`Apps Script did not return JSON. Raw response: ${rawText.slice(0, 300)}`);
  }

  if (!data.ok) {
    throw new Error(data.error || "Apps Script call failed");
  }

  return data;
}

async function upsertUserToSheet({ telegram_user_id, telegram_username, display_name }) {
  return callSheet({
    action: "upsert_user",
    telegram_user_id,
    telegram_username: telegram_username || "",
    display_name: display_name || "",
    now: new Date().toISOString()
  });
}

async function appendEventToSheet({
  telegram_user_id,
  event_type,
  lot_id,
  predicted_lot_id,
  user_lat,
  user_lng,
  source,
  notes,
  timestamp
}) {
  return callSheet({
    action: "append_event",
    telegram_user_id,
    event_type,
    lot_id,
    predicted_lot_id: predicted_lot_id || "",
    user_lat: user_lat || "",
    user_lng: user_lng || "",
    source: source || "",
    notes: notes || "",
    timestamp: timestamp || new Date().toISOString()
  });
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

    upsertUserToSheet({
      telegram_user_id,
      telegram_username,
      display_name
    }).catch((error) => {
      console.error("Sheet upsert failed:", error);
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
      predicted_lot_id,
      user_lat,
      user_lng,
      event_type,
      timestamp,
      source,
      notes
    } = req.body;

    if (!telegram_user_id || !lot_id || !event_type || !timestamp || !source) {
      return res.status(400).json({
        ok: false,
        error: "Missing required fields"
      });
    }

    await appendEventToSheet({
      telegram_user_id,
      event_type,
      lot_id,
      predicted_lot_id,
      user_lat,
      user_lng,
      source,
      notes,
      timestamp
    });

    const confirmed = predicted_lot_id && String(predicted_lot_id) === String(lot_id) ? 1 : 0;

    const message =
      `[LotPulse]\n` +
      `Departure confirmed\n` +
      `User: ${telegram_user_id}\n` +
      `Lot_ID: ${lot_id}\n` +
      `Predicted_Lot_ID: ${predicted_lot_id || "-"}\n` +
      `Confirmed: ${confirmed}\n` +
      `Time: ${timestamp}\n` +
      `Source: ${source}`;

    let telegramData = null;

    if (TELEGRAM_CHAT_ID) {
      telegramData = await sendTelegramMessage(TELEGRAM_CHAT_ID, message);
    }

    return res.json({
      ok: true,
      logged: true,
      confirmed,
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

app.post("/api/events/arrival", async (req, res) => {
  try {
    const {
      telegram_user_id,
      lot_id,
      predicted_lot_id,
      user_lat,
      user_lng,
      event_type,
      timestamp,
      source,
      notes
    } = req.body;

    if (!telegram_user_id || !lot_id || !event_type || !timestamp || !source) {
      return res.status(400).json({
        ok: false,
        error: "Missing required fields"
      });
    }

    await appendEventToSheet({
      telegram_user_id,
      event_type,
      lot_id,
      predicted_lot_id,
      user_lat,
      user_lng,
      source,
      notes,
      timestamp
    });

    const confirmed = predicted_lot_id && String(predicted_lot_id) === String(lot_id) ? 1 : 0;

    const message =
      `[LotPulse]\n` +
      `Arrival confirmed\n` +
      `User: ${telegram_user_id}\n` +
      `Lot_ID: ${lot_id}\n` +
      `Predicted_Lot_ID: ${predicted_lot_id || "-"}\n` +
      `Confirmed: ${confirmed}\n` +
      `Time: ${timestamp}\n` +
      `Source: ${source}`;

    let telegramData = null;

    if (TELEGRAM_CHAT_ID) {
      telegramData = await sendTelegramMessage(TELEGRAM_CHAT_ID, message);
    }

    return res.json({
      ok: true,
      logged: true,
      confirmed,
      telegram: telegramData
    });
  } catch (error) {
    console.error("Arrival API error:", error);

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