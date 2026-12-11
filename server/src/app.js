const express = require("express");
const cors = require("cors");
const path = require("node:path");
const healthRouter = require("./routes/health");
const authRouter = require("./routes/auth");
const itemsRouter = require("./routes/items");
const manageRouter = require("./routes/manage");
const profileRouter = require("./routes/profile");
const { router: staffAuthRouter } = require("./routes/staffAuth");
const staffRouter = require("./routes/staff");
const chatRouter = require("./routes/chat");

const app = express();
const uploadsDirectory = path.join(__dirname, "..", "uploads");

app.use(
  cors({
    origin: process.env.FRONTEND_URL || "http://localhost:5173",
    credentials: true,
  }),
);
app.use("/uploads", express.static(uploadsDirectory, { dotfiles: "deny", index: false, maxAge: "1d" }));
app.use(express.json({ limit: "32kb" }));
app.use("/api/health", healthRouter);
app.use("/api/auth", authRouter);
app.use("/api/items", itemsRouter);
app.use("/api/manage", manageRouter);
app.use("/api/profile", profileRouter);
app.use("/api/staff/auth", staffAuthRouter);
app.use("/api/staff", staffRouter);
app.use("/api/chat", chatRouter);

app.use((req, res) => {
  res.status(404).json({ error: "Not found." });
});

app.use((error, _req, res, _next) => {
  const status = error.status || (error.type === "entity.parse.failed" || error.name === "MulterError" ? 400 : 500);
  if (status >= 500) console.error(error);
  res.status(status).json({
    error: status >= 500 ? "Internal server error." : (error.message || "Invalid request."),
  });
});

module.exports = app;
