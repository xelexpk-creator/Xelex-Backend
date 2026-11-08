import cors from "cors";
import express from "express";
import helmet from "helmet";
import { env } from "./config.js";
import routes, { adminOrdersRouter, checkoutRouter, couponsRouter, customersRouter, paymentsRouter, storeSettingsRouter, stripeWebhook } from "./routes.js";
export const app = express();
app.disable("x-powered-by");
app.use(helmet());
app.use(cors());
app.post("/api/v1/webhooks/stripe", express.raw({ type: "application/json" }), stripeWebhook);
app.post("/api/payments/webhook", express.raw({ type: "application/json" }), stripeWebhook);
app.use(express.json({ limit: "32kb" }));
app.use("/api", storeSettingsRouter);
app.use("/api", couponsRouter);
app.use("/api", checkoutRouter);
app.use("/api", customersRouter);
app.use("/api", adminOrdersRouter);
app.use("/api", paymentsRouter);
app.use("/api/v1", routes);
app.use((_req, res) => {
    res.status(404).json({ error: "API route not found." });
});
app.use((error, _req, res, _next) => {
    console.error("API request failed", error);
    if (typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === 11000) {
        res.status(409).json({ error: "A record with that unique value already exists." });
        return;
    }
    if (error instanceof Error && "status" in error && typeof error.status === "number") {
        res.status(error.status).json({ error: error.message });
        return;
    }
    res.status(500).json({ error: "An unexpected server error occurred." });
});
