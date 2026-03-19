import express from "express";
import dotenv from "dotenv";
import cors from "cors";

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors({
  origin: [
    "https://send2jithu.github.io",
    "http://localhost:3000",
    "http://127.0.0.1:3000"
  ],
  methods: ["GET", "POST", "OPTIONS"],
  allowedHeaders: ["Content-Type"]
}));

app.use(express.json());

app.get("/", (req, res) => {
  res.send("LotPulse server is running");
});

app.post("/api/events/departure", async (req, res) => {
  try {
    const { user_id, lot_id, lot_name, event_type, timestamp, source } = req.body;

    if (!user_id || !lot_id || !event_type || !timestamp || !source) {
      return res.status(400).json({
        ok: false,
        error: "Missing required fields"
      });
    }

    const displayLot = lot_name || lot_id;

    const message =
`[LotPulse]
Departure confirmed
User: ${user_id}
Lot: ${displayLot}
Time: ${timestamp}
Source: ${source}`;

    const telegramResponse = await fetch(
      `https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          chat_id: process.env.TELEGRAM_CHAT_ID,
          text: message
        })
      }
    );

    const telegramData = await telegramResponse.json();

    if (!telegramData.ok) {
      return res.status(500).json({
        ok: false,
        error: "Telegram send failed",
        telegramData
      });
    }

    return res.json({
      ok: true,
      logged: true,
      telegram: telegramData
    });
  } catch (error) {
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
