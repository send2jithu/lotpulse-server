import express from "express";
import dotenv from "dotenv";
import cors from "cors";
import crypto from "crypto";

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;

const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID;
const SHEET_WEBAPP_URL = process.env.SHEET_WEBAPP_URL;
const ACTIVITY_LOG_CSV_URL = process.env.ACTIVITY_LOG_CSV_URL;
const LOTS_MASTER_CSV_URL = process.env.LOTS_MASTER_CSV_URL;
const USER_REF_SECRET = process.env.USER_REF_SECRET || TELEGRAM_BOT_TOKEN || "lotpulse-default-secret";

app.use(cors());
app.use(express.json());

const pendingHomeSetup = new Map();

app.get("/", (req, res) => {
  res.send("LotPulse server is running");
});

app.get("/webhook", (req, res) => {
  res.send("LotPulse webhook route is reachable");
});

app.get("/telegram/webhook", (req, res) => {
  res.send("LotPulse Telegram webhook route is reachable");
});

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function base64UrlEncode(input) {
  return Buffer.from(input)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function base64UrlDecode(input) {
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
  const padding = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
  return Buffer.from(normalized + padding, "base64").toString("utf8");
}

function signValue(value) {
  return crypto
    .createHmac("sha256", USER_REF_SECRET)
    .update(value)
    .digest("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function generateUserRef(telegramUserId) {
  const payload = JSON.stringify({
    telegram_user_id: String(telegramUserId),
    iat: Date.now()
  });

  const encodedPayload = base64UrlEncode(payload);
  const signature = signValue(encodedPayload);

  return `${encodedPayload}.${signature}`;
}

function verifyUserRef(userRef) {
  if (!userRef || typeof userRef !== "string" || !userRef.includes(".")) {
    throw new Error("Invalid user_ref");
  }

  const [encodedPayload, signature] = userRef.split(".");
  const expectedSignature = signValue(encodedPayload);

  if (signature !== expectedSignature) {
    throw new Error("Invalid user_ref signature");
  }

  const payload = JSON.parse(base64UrlDecode(encodedPayload));
  const telegramUserId = String(payload.telegram_user_id || "").trim();

  if (!telegramUserId) {
    throw new Error("user_ref payload is missing telegram_user_id");
  }

  return telegramUserId;
}

function resolveTelegramUserId(input = {}) {
  if (input.telegram_user_id) {
    return String(input.telegram_user_id).trim();
  }

  if (input.user_ref) {
    return verifyUserRef(String(input.user_ref).trim());
  }

  throw new Error("telegram_user_id or user_ref is required");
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
  url.searchParams.set("user_ref", generateUserRef(telegram_user_id));

  if (home_lat) url.searchParams.set("home_lat", home_lat);
  if (home_lng) url.searchParams.set("home_lng", home_lng);
  if (home_label) url.searchParams.set("home_label", home_label);

  return url.toString();
}

function buildSetupUrl({ telegram_user_id }) {
  const url = new URL("https://send2jithu.github.io/lotpulse-map/setup.html");
  url.searchParams.set("user_ref", generateUserRef(telegram_user_id));
  url.searchParams.set("shortcut_name", "LotPulse Setup");
  return url.toString();
}

function parseCsvLine(line) {
  const result = [];
  let current = "";
  let insideQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    const nextChar = line[i + 1];

    if (char === '"' && insideQuotes && nextChar === '"') {
      current += '"';
      i++;
    } else if (char === '"') {
      insideQuotes = !insideQuotes;
    } else if (char === "," && !insideQuotes) {
      result.push(current);
      current = "";
    } else {
      current += char;
    }
  }

  result.push(current);
  return result;
}

function parseCsv(text) {
  const lines = text.trim().split(/\r?\n/).filter(Boolean);
  if (!lines.length) return [];

  const headers = parseCsvLine(lines[0]).map((h) => h.trim());

  return lines.slice(1).map((line) => {
    const values = parseCsvLine(line);
    const row = {};
    headers.forEach((header, index) => {
      row[header] = (values[index] || "").trim();
    });
    return row;
  });
}

async function getLatestPlanForUser(telegramUserId) {
  if (!ACTIVITY_LOG_CSV_URL) {
    throw new Error("ACTIVITY_LOG_CSV_URL is not set");
  }

  if (!LOTS_MASTER_CSV_URL) {
    throw new Error("LOTS_MASTER_CSV_URL is not set");
  }

  const [activityRes, lotsRes] = await Promise.all([
    fetch(ACTIVITY_LOG_CSV_URL),
    fetch(LOTS_MASTER_CSV_URL)
  ]);

  if (!activityRes.ok) {
    throw new Error(`Failed to load activity log CSV: ${activityRes.status}`);
  }

  if (!lotsRes.ok) {
    throw new Error(`Failed to load lots master CSV: ${lotsRes.status}`);
  }

  const [activityCsv, lotsCsv] = await Promise.all([
    activityRes.text(),
    lotsRes.text()
  ]);

  const activityRows = parseCsv(activityCsv);
  const lotRows = parseCsv(lotsCsv);

  const latestPlan = activityRows
    .filter(
      (row) =>
        String(row.Telegram_User_ID).trim() === String(telegramUserId).trim() &&
        String(row.Event_Type).trim() === "inbound_planned"
    )
    .sort((a, b) => new Date(b.Timestamp) - new Date(a.Timestamp))[0];

  if (!latestPlan) {
    return null;
  }

  const lot = lotRows.find(
    (row) => String(row.Lot_ID).trim() === String(latestPlan.Lot_ID).trim()
  );

  return {
    telegram_user_id: telegramUserId,
    user_ref: generateUserRef(telegramUserId),
    lot_id: latestPlan.Lot_ID,
    lot_name: lot?.Lot_Name || `Lot ${latestPlan.Lot_ID}`,
    predicted_lot_id: latestPlan.Predicted_Lot_ID || latestPlan.Lot_ID,
    timestamp: latestPlan.Timestamp
  };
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

    const setupUrl = buildSetupUrl({ telegram_user_id });

    await sendTelegramMessage(
      chatId,
      `Setup complete. Your home label is saved as "${text}".`,
      {
        reply_markup: {
          inline_keyboard: [
            [{ text: "Open Map", url: mapUrl }],
            [{ text: "Link Shortcuts", url: setupUrl }]
          ]
        }
      }
    );

    return;
  }

  if (text === "/start") {
    pendingHomeSetup.set(telegram_user_id, { stage: "awaiting_home_location" });

    await sendTelegramMessage(chatId, "Setting up your account...");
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

    await sendTelegramMessage(chatId, "Open the map using the button below.", {
      reply_markup: {
        inline_keyboard: [[{ text: "Open Map", url: mapUrl }]]
      }
    });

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
  res.sendStatus(200);

  if (!msg || !msg.from) return;

  processTelegramMessage(msg).catch((error) => {
    console.error("Webhook async error:", error);
  });
});

function validateEventPayload(body) {
  const { lot_id, event_type, timestamp, source } = body;

  if (!lot_id || !event_type || !timestamp || !source) {
    return "Missing required fields";
  }

  try {
    resolveTelegramUserId(body);
  } catch (error) {
    return error.message;
  }

  return null;
}

async function handleEventLogging(req, res, label) {
  try {
    const {
      lot_id,
      predicted_lot_id,
      user_lat,
      user_lng,
      event_type,
      timestamp,
      source,
      notes
    } = req.body;

    const validationError = validateEventPayload(req.body);
    if (validationError) {
      return res.status(400).json({ ok: false, error: validationError });
    }

    const telegram_user_id = resolveTelegramUserId(req.body);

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

    const confirmed =
      predicted_lot_id && String(predicted_lot_id) === String(lot_id) ? 1 : 0;

    const message =
      `[LotPulse]\n` +
      `${label}\n` +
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
    console.error(`${label} API error:`, error);

    return res.status(500).json({
      ok: false,
      error: error.message,
      stack: error.stack
    });
  }
}

app.get("/api/users/latest-plan", async (req, res) => {
  try {
    const telegram_user_id = resolveTelegramUserId(req.query);
    const latestPlan = await getLatestPlanForUser(telegram_user_id);

    if (!latestPlan) {
      return res.status(404).json({
        ok: false,
        error: "No inbound_planned event found"
      });
    }

    return res.json({
      ok: true,
      ...latestPlan
    });
  } catch (error) {
    return res.status(500).json({
      ok: false,
      error: error.message
    });
  }
});

app.get("/api/users/:telegram_user_id/latest-plan", async (req, res) => {
  try {
    const telegram_user_id = String(req.params.telegram_user_id || "").trim();

    if (!telegram_user_id) {
      return res.status(400).json({
        ok: false,
        error: "telegram_user_id is required"
      });
    }

    const latestPlan = await getLatestPlanForUser(telegram_user_id);

    if (!latestPlan) {
      return res.status(404).json({
        ok: false,
        error: "No inbound_planned event found"
      });
    }

    return res.json({
      ok: true,
      ...latestPlan
    });
  } catch (error) {
    return res.status(500).json({
      ok: false,
      error: error.message
    });
  }
});

app.post("/api/events/arrival-plan", async (req, res) => {
  return handleEventLogging(req, res, "Inbound planned");
});

app.post("/api/events/arrival", async (req, res) => {
  return handleEventLogging(req, res, "Arrival confirmed");
});

app.post("/api/events/departure", async (req, res) => {
  return handleEventLogging(req, res, "Departure confirmed");
});

app.listen(PORT, () => {
  console.log(`LotPulse server running on port ${PORT}`);
});