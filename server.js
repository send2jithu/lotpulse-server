import express from "express";
import dotenv from "dotenv";

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;

const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID;
const SHEET_WEBAPP_URL = process.env.SHEET_WEBAPP_URL;

app.use(express.json());

const pendingHomeSetup = new Map();

app.get("/", (req, res) => {
  res.send("LotPulse server is running");
});

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function sendTelegramMessage(chatId, text, extra = {}) {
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
      text,
      ...extra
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

async function setHomeLocationInSheet({ telegram_user_id, home_lat, home_lng }) {
  return callSheet({
    action: "set_home_location",
    telegram_user_id,
    home_lat,
    home_lng
  });
}

async function setHomeLabelInSheet({ telegram_user_id, home_label }) {
  return callSheet({
    action: "set_home_label",
    telegram_user_id,
    home_label
  });
}

async function getUserHomeFromSheet({ telegram_user_id }) {
  return callSheet({
    action: "get_user_home",
    telegram_user_id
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

function buildMapUrl({ telegram_user_id, home_lat, home_lng, home_label }) {
  const url = new URL("https://send2jithu.github.io/lotpulse-map/");
  url.searchParams.set("telegram_user_id", telegram_user_id);

  if (home_lat) url.searchParams.set("home_lat", home_lat);
  if (home_lng) url.searchParams.set("home_lng", home_lng);
  if (home_label) url.searchParams.set("home_label", home_label);

  return url.toString();
}

async function processTelegramMessage(msg) {
  const user = msg.from;
  const chatId = user.id;
  const text = (msg.text || "").trim();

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

  const setupState = pendingHomeSetup.get(telegram_user_id);

  if (msg.location) {
    const lat = msg.location.latitude;
    const lng = msg.location.longitude;

    await setHomeLocationInSheet({
      telegram_user_id,
      home_lat: lat,
      home_lng: lng
    });

    pendingHomeSetup.set(telegram_user_id, { stage: "awaiting_home_label" });

    await sendTelegramMessage(
      chatId,
      "Home location saved. Now send a short label for this place, for example: Home, Building 12, or Spain Cluster."
    );

    return;
  }

  if (setupState?.stage === "awaiting_home_label" && text && !text.startsWith("/")) {
    await setHomeLabelInSheet({
      telegram_user_id,
      home_label: text
    });

    pendingHomeSetup.delete(telegram_user_id);

    const homeData = await getUserHomeFromSheet({ telegram_user_id });
    const mapUrl = buildMapUrl({
      telegram_user_id,
      home_lat: homeData.home_lat,
      home_lng: homeData.home_lng,
      home_label: homeData.home_label
    });

    await sendTelegramMessage(
      chatId,
      `Setup complete. Your home label is saved as "${text}". Use the button below to open the map.`,
      {
        reply_markup: {
          inline_keyboard: [
            [{ text: "Open Map", url: mapUrl }]
          ]
        }
      }
    );

    return;
  }

  if (text === "/start") {
    pendingHomeSetup.set(telegram_user_id, { stage: "awaiting_home_location" });

    await sendTelegramMessage(
      chatId,
      "Setting up your account..."
    );

    await sleep(300);

    await sendTelegramMessage(
      chatId,
      "Account linked successfully.\n\nNext, send your home or destination location pin from Telegram so I can save it for map guidance."
    );

    return;
  }

  if (text === "/map") {
    const homeData = await getUserHomeFromSheet({ telegram_user_id });
    const mapUrl = buildMapUrl({
      telegram_user_id,
      home_lat: homeData.home_lat,
      home_lng: homeData.home_lng,
      home_label: homeData.home_label
    });

    await sendTelegramMessage(
      chatId,
      "Open the map using the button below.",
      {
        reply_markup: {
          inline_keyboard: [
            [{ text: "Open Map", url: mapUrl }]
          ]
        }
      }
    );

    return;
  }

  if (text === "/help") {
    await sendTelegramMessage(
      chatId,
      "Commands:\n/start - Start onboarding\n/map - Open planning map\n/help - Show help"
    );
    return;
  }

  if (setupState?.stage === "awaiting_home_location") {
    await sendTelegramMessage(
      chatId,
      "Please send a Telegram location pin first so I can save your home or destination location."
    );
    return;
  }

  await sendTelegramMessage(
    chatId,
    "Use /map to open the planning map or /start to restart onboarding."
  );
}

app.post("/telegram/webhook", async (req, res) => {
  const msg = req.body?.message;

  // Acknowledge Telegram immediately
  res.sendStatus(200);

  if (!msg || !msg.from) {
    return;
  }

  processTelegramMessage(msg).catch((error) => {
    console.error("Webhook async error:", error);
  });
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