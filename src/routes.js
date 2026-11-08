import { Router } from "express";
import mongoose from "mongoose";
import { rateLimit } from "express-rate-limit";
import Stripe from "stripe";
import { z } from "zod";
import { authenticateAdmin, requireAdmin } from "./auth.js";
import { env } from "./config.js";
import { Coupon, Customer, Order, OrderStatusHistory, Payment, StoreSettings, Voucher } from "./models.js";
import { findOrCreateCustomer, normalizePhone } from "./customers.js";
import { recordOrderStatusHistory } from "./order-history.js";
import { issueOrderNumber } from "./order-number.js";
import { calculatePrice, validateVoucherWindow } from "./pricing.js";
const router = Router();
export const storeSettingsRouter = Router();
export const couponsRouter = Router();
export const checkoutRouter = Router();
export const customersRouter = Router();
export const adminOrdersRouter = Router();
export const paymentsRouter = Router();
const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: { error: "Too many login attempts. Try again in 15 minutes." }
});
const stripe = env.STRIPE_SECRET_KEY ? new Stripe(env.STRIPE_SECRET_KEY) : undefined;
const loginSchema = z.object({
    email: z.string().email(),
    password: z.string().min(1)
});
const voucherSchema = z
    .object({
    code: z.string().trim().min(3).max(32).regex(/^[A-Za-z0-9_-]+$/),
    type: z.enum(["fixed", "percentage"]),
    amount: z.number().int().positive(),
    maxUses: z.number().int().positive(),
    minimumOrderAmount: z.number().int().nonnegative().default(0),
    startsAt: z.coerce.date().nullable().optional(),
    expiresAt: z.coerce.date().nullable().optional(),
    active: z.boolean().default(true)
})
    .refine((value) => value.type !== "percentage" || value.amount <= 100, {
    message: "Percentage discounts cannot exceed 100.",
    path: ["amount"]
})
    .refine((value) => !value.startsAt || !value.expiresAt || value.expiresAt > value.startsAt, { message: "Voucher expiry must be after its start date.", path: ["expiresAt"] });
const customerSchema = z.object({
    fullName: z.string().trim().min(2).max(100),
    address: z.string().trim().min(8).max(500),
    phone: z.string().trim().regex(/^\+?[0-9\s()-]{7,20}$/),
    email: z.string().trim().email().max(254).optional(),
    alternatePhone: z
        .string()
        .trim()
        .regex(/^\+?[0-9\s()-]{7,20}$/)
        .optional()
        .or(z.literal("")),
    quantity: z.number().int().min(1).max(20),
    voucherCode: z.string().trim().max(32).optional(),
    paymentMethod: z.enum(["cod", "stripe"])
});
const statuses = [
    "placed",
    "confirmed",
    "packed",
    "out_for_delivery",
    "delivered",
    "cancelled"
];
const orderStatuses = ["PLACED", "CONFIRMED", "PACKED", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"];
const legacyToOrderStatus = {
    placed: "PLACED",
    confirmed: "CONFIRMED",
    packed: "PACKED",
    out_for_delivery: "OUT_FOR_DELIVERY",
    delivered: "DELIVERED",
    cancelled: "CANCELLED"
};
const orderToLegacyStatus = Object.fromEntries(Object.entries(legacyToOrderStatus).map(([legacy, current]) => [current, legacy]));
const orderStatusAliases = { OUTFORDELIVERY: "OUT_FOR_DELIVERY" };
function normalizeOrderStatus(value) {
    if (typeof value !== "string")
        return undefined;
    const key = value.trim().toUpperCase().replace(/[\s_-]+/g, "_");
    const status = orderStatusAliases[key.replaceAll("_", "")] ?? key;
    return orderStatuses.includes(status) ? status : undefined;
}
const orderStatusInputSchema = z.preprocess((value) => normalizeOrderStatus(value) ?? value, z.enum(orderStatuses));
const legacyStatusInputSchema = z.preprocess((value) => {
    const status = normalizeOrderStatus(value);
    return status ? orderToLegacyStatus[status] : value;
}, z.enum(statuses));
const paymentStatuses = ["PENDING", "PROCESSING", "PAID", "FAILED", "REFUNDED"];
const dashboardTimezone = "Asia/Karachi";
const dashboardDateStatuses = ["PLACED", "CONFIRMED", "PACKED", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"];
const dashboardDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}, "Dates must be valid calendar dates in YYYY-MM-DD format.");
const dashboardSalesQuerySchema = z.object({
    period: z.enum(["7days", "30days", "12months"]).default("7days"),
    startDate: dashboardDateSchema.optional(),
    endDate: dashboardDateSchema.optional()
}).refine((query) => Boolean(query.startDate) === Boolean(query.endDate), {
    message: "Provide both startDate and endDate for a custom range."
}).refine((query) => !query.startDate || !query.endDate || query.startDate <= query.endDate, {
    message: "startDate must be on or before endDate."
});
const realizedSalesMatch = {
    $expr: {
        $or: [
            {
                $eq: [
                    { $toUpper: { $ifNull: ["$paymentStatus", ""] } },
                    "PAID"
                ]
            },
            {
                $and: [
                    { $eq: [{ $toUpper: { $ifNull: ["$paymentStatus", ""] } }, "PENDING"] },
                    { $eq: [{ $toUpper: { $ifNull: ["$paymentMethod", ""] } }, "COD"] },
                    { $eq: [{ $toUpper: { $ifNull: ["$orderStatus", "$status"] } }, "DELIVERED"] }
                ]
            }
        ]
    }
};
function dateKeyInTimezone(date) {
    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: dashboardTimezone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
    }).formatToParts(date);
    const part = (type) => parts.find((item) => item.type === type)?.value;
    return `${part("year")}-${part("month")}-${part("day")}`;
}
function addDateDays(dateKey, days) {
    const date = new Date(`${dateKey}T00:00:00.000Z`);
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
}
function addMonthOffset(monthKey, months) {
    const date = new Date(`${monthKey}-01T00:00:00.000Z`);
    date.setUTCMonth(date.getUTCMonth() + months);
    return date.toISOString().slice(0, 7);
}
function karachiDateStart(dateKey) {
    return new Date(`${dateKey}T00:00:00.000+05:00`);
}
function buildDashboardSalesRange({ period, startDate, endDate }) {
    if (startDate && endDate) {
        return {
            startDate: karachiDateStart(startDate),
            endDate: karachiDateStart(addDateDays(endDate, 1)),
            bucket: "day",
            firstLabel: startDate,
            endLabel: addDateDays(endDate, 1)
        };
    }
    const today = dateKeyInTimezone(new Date());
    if (period === "12months") {
        const currentMonth = today.slice(0, 7);
        const firstLabel = addMonthOffset(currentMonth, -11);
        const endLabel = addMonthOffset(currentMonth, 1);
        return {
            startDate: karachiDateStart(`${firstLabel}-01`),
            endDate: karachiDateStart(`${endLabel}-01`),
            bucket: "month",
            firstLabel,
            endLabel
        };
    }
    const firstLabel = addDateDays(today, period === "30days" ? -29 : -6);
    const endLabel = addDateDays(today, 1);
    return {
        startDate: karachiDateStart(firstLabel),
        endDate: karachiDateStart(endLabel),
        bucket: "day",
        firstLabel,
        endLabel
    };
}
function fillDashboardSalesLabels(range, rows) {
    const labels = [];
    for (let label = range.firstLabel; label < range.endLabel;) {
        labels.push(label);
        label = range.bucket === "month"
            ? addMonthOffset(label, 1)
            : addDateDays(label, 1);
    }
    const valuesByLabel = new Map(rows.map((row) => [row._id, row]));
    return {
        labels,
        totalSales: labels.map((label) => valuesByLabel.get(label)?.totalSales ?? 0),
        totalOrders: labels.map((label) => valuesByLabel.get(label)?.totalOrders ?? 0)
    };
}
const checkoutOrderSchema = z.object({
    customer: z.object({
        fullName: z.string().trim().min(2).max(100),
        phone: z.string().trim().regex(/^\+?[0-9\s()-]{7,20}$/),
        email: z.string().trim().email().max(254).optional()
    }),
    quantity: z.number().int().min(1).max(20),
    couponCode: z.string().trim().max(32).optional(),
    paymentMethod: z.enum(["COD", "CARD"]),
    shippingAddress: z.object({
        address: z.string().trim().min(3).max(500),
        area: z.string().trim().max(100).default(""),
        city: z.string().trim().min(1).max(100),
        province: z.string().trim().min(1).max(100),
        postalCode: z.string().trim().max(20).default(""),
        country: z.literal("Pakistan").default("Pakistan")
    })
});
const storeSettingsSchema = z
    .object({
    actualPrice: z.number().int().positive(),
    sellingPrice: z.number().int().positive(),
    shippingCharges: z.number().int().nonnegative(),
    freeShippingAbove: z.number().int().nonnegative(),
    codEnabled: z.boolean(),
    onlinePaymentEnabled: z.boolean(),
    isAvailable: z.boolean()
})
    .refine((value) => value.actualPrice >= value.sellingPrice, {
    message: "Actual price cannot be lower than selling price.",
    path: ["actualPrice"]
});
const couponCreateSchema = z
    .object({
    code: z.string().trim().min(3).max(32).regex(/^[A-Za-z0-9_-]+$/),
    discountType: z.enum(["FIXED", "PERCENTAGE"]),
    discountValue: z.number().int().positive(),
    minOrderAmount: z.number().int().nonnegative(),
    maxDiscount: z.number().int().nonnegative(),
    usageLimit: z.number().int().positive(),
    usedCount: z.number().int().nonnegative().default(0),
    startDate: z.coerce.date().nullable().default(null),
    expiryDate: z.coerce.date().nullable().default(null),
    isActive: z.boolean().default(true)
})
    .refine((value) => value.discountType !== "PERCENTAGE" || value.discountValue <= 100, {
    message: "Percentage discounts cannot exceed 100.",
    path: ["discountValue"]
})
    .refine((value) => !value.startDate || !value.expiryDate || value.expiryDate > value.startDate, {
    message: "Coupon expiry must be after its start date.",
    path: ["expiryDate"]
});
const couponUpdateSchema = couponCreateSchema.safeExtend({
    usedCount: z.number().int().nonnegative()
});
async function getSettings() {
    const settings = await StoreSettings.findByIdAndUpdate("store", {
        $setOnInsert: {
            originalPrice: env.PRODUCT_ORIGINAL_PRICE,
            actualPrice: env.PRODUCT_ORIGINAL_PRICE,
            sellingPrice: env.PRODUCT_SELLING_PRICE,
            deliveryCharge: env.DELIVERY_CHARGE,
            shippingCharges: env.DELIVERY_CHARGE,
            freeShippingAbove: env.FREE_SHIPPING_ABOVE,
            codEnabled: env.COD_ENABLED,
            stripeEnabled: env.STRIPE_ENABLED,
            onlinePaymentEnabled: env.STRIPE_ENABLED,
            isAvailable: env.STORE_IS_AVAILABLE
        }
    }, { new: true, upsert: true });
    let needsSave = false;
    if (settings.actualPrice == null) {
        settings.actualPrice = settings.originalPrice;
        needsSave = true;
    }
    if (settings.shippingCharges == null) {
        settings.shippingCharges = settings.deliveryCharge;
        needsSave = true;
    }
    if (settings.freeShippingAbove == null) {
        settings.freeShippingAbove = env.FREE_SHIPPING_ABOVE;
        needsSave = true;
    }
    if (settings.onlinePaymentEnabled == null) {
        settings.onlinePaymentEnabled = settings.stripeEnabled;
        needsSave = true;
    }
    if (settings.isAvailable == null) {
        settings.isAvailable = env.STORE_IS_AVAILABLE;
        needsSave = true;
    }
    if (needsSave)
        await settings.save();
    return settings;
}
function getShippingCharge(settings, subtotal) {
    return subtotal >= settings.freeShippingAbove ? 0 : settings.shippingCharges;
}
function storeSettingsResponse(settings) {
    return {
        actualPrice: settings.actualPrice,
        sellingPrice: settings.sellingPrice,
        shippingCharges: settings.shippingCharges,
        freeShippingAbove: settings.freeShippingAbove,
        codEnabled: settings.codEnabled,
        onlinePaymentEnabled: settings.onlinePaymentEnabled,
        isAvailable: settings.isAvailable
    };
}
async function saveStripePayment(order, session) {
    try {
        return await Payment.findOneAndUpdate({
            provider: "stripe",
            providerReference: session.id
        }, {
            $setOnInsert: {
                order: order._id,
                provider: "stripe",
                paymentMethod: "CARD",
                transactionId: "",
                amount: order.totalAmount ?? order.total,
                currency: "PKR",
                status: "PENDING",
                providerReference: session.id
            }
        }, { new: true, upsert: true, setDefaultsOnInsert: true });
    }
    catch (error) {
        if (typeof error !== "object" || error === null || !("code" in error) || error.code !== 11000) {
            throw error;
        }
        const payment = await Payment.findOne({ provider: "stripe", providerReference: session.id });
        if (!payment)
            throw error;
        return payment;
    }
}
couponsRouter.post("/admin/coupons", requireAdmin, async (req, res) => {
    const input = couponCreateSchema.safeParse(req.body);
    if (!input.success) {
        res.status(400).json({ error: input.error.issues[0]?.message ?? "Invalid coupon." });
        return;
    }
    const coupon = await Coupon.create({
        ...input.data,
        code: input.data.code.toUpperCase()
    });
    res.status(201).json(coupon);
});
couponsRouter.get("/admin/coupons", requireAdmin, async (_req, res) => {
    const items = await Coupon.find().sort({ createdAt: -1 }).lean();
    res.json({ items });
});
couponsRouter.put("/admin/coupons/:id", requireAdmin, async (req, res) => {
    const input = couponUpdateSchema.safeParse(req.body);
    if (!input.success) {
        res.status(400).json({ error: input.error.issues[0]?.message ?? "Invalid coupon." });
        return;
    }
    if (!mongoose.isValidObjectId(req.params.id)) {
        res.status(400).json({ error: "Invalid coupon ID." });
        return;
    }
    const coupon = await Coupon.findByIdAndUpdate(req.params.id, {
        ...input.data,
        code: input.data.code.toUpperCase()
    }, { new: true, runValidators: true });
    if (!coupon) {
        res.status(404).json({ error: "Coupon not found." });
        return;
    }
    res.json(coupon);
});
couponsRouter.delete("/admin/coupons/:id", requireAdmin, async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) {
        res.status(400).json({ error: "Invalid coupon ID." });
        return;
    }
    const coupon = await Coupon.findByIdAndDelete(req.params.id);
    if (!coupon) {
        res.status(404).json({ error: "Coupon not found." });
        return;
    }
    res.json({ message: "Coupon deleted." });
});
couponsRouter.post("/coupons/validate", async (req, res) => {
    const input = z.object({
        code: z.string().trim().min(1).max(32),
        orderAmount: z.number().int().nonnegative()
    }).safeParse(req.body);
    if (!input.success) {
        res.status(400).json({ error: "Provide a coupon code and a non-negative whole-number orderAmount." });
        return;
    }
    const coupon = await Coupon.findOne({ code: input.data.code.toUpperCase() }).lean();
    if (!coupon) {
        res.json({ valid: false, message: "Coupon code is invalid." });
        return;
    }
    let message;
    if (!coupon.isActive) {
        message = "This coupon is inactive.";
    }
    else if (coupon.usedCount >= coupon.usageLimit) {
        message = "This coupon has reached its usage limit.";
    }
    else if (coupon.startDate && coupon.startDate > new Date()) {
        message = "This coupon is not active yet.";
    }
    else if (coupon.expiryDate && coupon.expiryDate <= new Date()) {
        message = "This coupon has expired.";
    }
    else if (input.data.orderAmount < coupon.minOrderAmount) {
        message = "Order total does not meet the coupon minimum.";
    }
    if (message) {
        res.json({ valid: false, message });
        return;
    }
    const rawDiscount = coupon.discountType === "FIXED"
        ? coupon.discountValue
        : Math.floor(input.data.orderAmount * coupon.discountValue / 100);
    const discountAmount = Math.min(rawDiscount, coupon.maxDiscount, input.data.orderAmount);
    res.json({
        valid: true,
        code: coupon.code,
        discountAmount,
        finalAmount: input.data.orderAmount - discountAmount
    });
});
checkoutRouter.post("/checkout/calculate", async (req, res) => {
    const input = z.object({
        quantity: z.number().int().min(1).max(20),
        couponCode: z.string().trim().max(32).optional(),
        city: z.string().trim().min(1).max(100),
        province: z.string().trim().min(1).max(100)
    }).safeParse(req.body);
    if (!input.success) {
        res.status(400).json({
            success: false,
            message: input.error.issues[0]?.message ?? "Invalid checkout details."
        });
        return;
    }

    const settings = await getSettings();
    const subtotal = settings.sellingPrice * input.data.quantity;
    let couponDiscount = 0;
    let couponCode = "";

    if (input.data.couponCode) {
        const coupon = await Coupon.findOne({ code: input.data.couponCode.toUpperCase() }).lean();
        let message;
        if (!coupon) {
            message = "Coupon code is invalid.";
        }
        else if (!coupon.isActive) {
            message = "This coupon is inactive.";
        }
        else if (coupon.usedCount >= coupon.usageLimit) {
            message = "This coupon has reached its usage limit.";
        }
        else if (coupon.startDate && coupon.startDate > new Date()) {
            message = "This coupon is not active yet.";
        }
        else if (coupon.expiryDate && coupon.expiryDate <= new Date()) {
            message = "This coupon has expired.";
        }
        else if (subtotal < coupon.minOrderAmount) {
            message = "Order total does not meet the coupon minimum.";
        }
        if (message) {
            res.status(200).json({ success: false, message });
            return;
        }
        const rawDiscount = coupon.discountType === "FIXED"
            ? coupon.discountValue
            : Math.floor(subtotal * coupon.discountValue / 100);
        couponDiscount = Math.min(rawDiscount, coupon.maxDiscount, subtotal);
        couponCode = coupon.code;
    }

    const shippingCharges = getShippingCharge(settings, subtotal);
    res.json({
        success: true,
        data: {
            quantity: input.data.quantity,
            actualPrice: settings.actualPrice,
            sellingPrice: settings.sellingPrice,
            subtotal,
            couponCode,
            couponDiscount,
            shippingCharges,
            totalDiscount: couponDiscount,
            totalAmount: subtotal - couponDiscount + shippingCharges,
            currency: "PKR"
        }
    });
});
async function reserveCoupon(code, subtotal) {
    const coupon = await Coupon.findOne({ code: code.toUpperCase() }).lean();
    if (!coupon)
        throw Object.assign(new Error("Coupon code is invalid."), { status: 400 });
    const now = new Date();
    if (!coupon.isActive)
        throw Object.assign(new Error("This coupon is inactive."), { status: 400 });
    if (coupon.usedCount >= coupon.usageLimit)
        throw Object.assign(new Error("This coupon has reached its usage limit."), { status: 409 });
    if (coupon.startDate && coupon.startDate > now)
        throw Object.assign(new Error("This coupon is not active yet."), { status: 400 });
    if (coupon.expiryDate && coupon.expiryDate <= now)
        throw Object.assign(new Error("This coupon has expired."), { status: 400 });
    if (subtotal < coupon.minOrderAmount)
        throw Object.assign(new Error("Order total does not meet the coupon minimum."), { status: 400 });

    const reserved = await Coupon.findOneAndUpdate({
        _id: coupon._id,
        isActive: true,
        $expr: { $lt: ["$usedCount", "$usageLimit"] },
        $and: [
            { $or: [{ startDate: null }, { startDate: { $lte: now } }] },
            { $or: [{ expiryDate: null }, { expiryDate: { $gt: now } }] },
            { minOrderAmount: { $lte: subtotal } }
        ]
    }, { $inc: { usedCount: 1 } }, { new: true });
    if (!reserved)
        throw Object.assign(new Error("Coupon availability changed; please retry checkout."), { status: 409 });
    return reserved;
}
paymentsRouter.post("/payments/create", async (req, res) => {
    const input = z.object({
        orderId: z.string().trim().min(1)
    }).safeParse(req.body);
    if (!input.success || !mongoose.isValidObjectId(input.data?.orderId)) {
        res.status(400).json({ success: false, error: "Provide a valid orderId." });
        return;
    }
    if (!stripe) {
        res.status(503).json({ success: false, error: "Stripe payments are not configured." });
        return;
    }
    const order = await Order.findById(input.data.orderId);
    if (!order) {
        res.status(404).json({ success: false, error: "Order not found." });
        return;
    }
    const orderStatus = order.orderStatus ?? legacyToOrderStatus[order.status];
    const amount = order.totalAmount ?? order.total;
    if (!["CARD", "stripe"].includes(order.paymentMethod) ||
        order.paymentStatus !== "pending" ||
        orderStatus === "CANCELLED" ||
        typeof amount !== "number" ||
        !Number.isFinite(amount) ||
        amount <= 0) {
        res.status(409).json({ success: false, error: "This order is not eligible for online payment." });
        return;
    }
    const existingPayment = await Payment.findOne({
        order: order._id,
        status: { $in: ["PENDING", "PROCESSING"] }
    }).sort({ createdAt: -1 });
    const existingReference = existingPayment?.providerReference ?? order.stripeSessionId;
    if (existingReference) {
        const existingSession = await stripe.checkout.sessions.retrieve(existingReference);
        if (existingSession.status === "open" && existingSession.url) {
            const payment = existingPayment ?? await saveStripePayment(order, existingSession);
            res.json({
                success: true,
                data: {
                    paymentId: payment.id,
                    status: payment.status,
                    checkoutUrl: existingSession.url
                }
            });
            return;
        }
        res.status(409).json({ success: false, error: "An active payment attempt already exists for this order." });
        return;
    }
    const session = await stripe.checkout.sessions.create({
        mode: "payment",
        line_items: [{
            price_data: {
                currency: "pkr",
                unit_amount: amount * 100,
                product_data: { name: `Xelex order ${order.orderNumber}` }
            },
            quantity: 1
        }],
        metadata: { orderId: order.id, orderNumber: order.orderNumber },
        success_url: `${env.FRONTEND_URL}/track?orderNumber=${order.orderNumber}&payment=success`,
        cancel_url: `${env.FRONTEND_URL}/track?orderNumber=${order.orderNumber}&payment=cancelled`
    }, { idempotencyKey: `order-payment-${order.id}` });
    const payment = await saveStripePayment(order, session);
    order.stripeSessionId = session.id;
    await order.save();
    res.status(201).json({
        success: true,
        data: {
            paymentId: payment.id,
            status: payment.status,
            checkoutUrl: session.url
        }
    });
});
paymentsRouter.get("/admin/payments", requireAdmin, async (req, res) => {
    const query = z.object({
        status: z.enum(paymentStatuses).optional(),
        page: z.coerce.number().int().positive().default(1),
        limit: z.coerce.number().int().min(1).max(100).default(25)
    }).safeParse(req.query);
    if (!query.success) {
        res.status(400).json({ error: "Invalid payment list filters." });
        return;
    }
    const { status, page, limit } = query.data;
    const filter = status ? { status } : {};
    const [items, total] = await Promise.all([
        Payment.find(filter)
            .sort({ createdAt: -1 })
            .skip((page - 1) * limit)
            .limit(limit)
            .populate("order", "orderNumber paymentMethod paymentStatus totalAmount")
            .lean(),
        Payment.countDocuments(filter)
    ]);
    res.json({ items, total, page, limit });
});
paymentsRouter.get("/admin/payments/:id", requireAdmin, async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) {
        res.status(400).json({ error: "Invalid payment ID." });
        return;
    }
    const payment = await Payment.findById(req.params.id)
        .populate("order", "orderNumber paymentMethod paymentStatus totalAmount")
        .lean();
    if (!payment) {
        res.status(404).json({ error: "Payment not found." });
        return;
    }
    res.json(payment);
});
checkoutRouter.post("/orders", async (req, res) => {
    const input = checkoutOrderSchema.safeParse(req.body);
    if (!input.success) {
        res.status(400).json({ success: false, error: input.error.issues[0]?.message ?? "Invalid order details." });
        return;
    }
    const data = input.data;
    const settings = await getSettings();
    if (!settings.isAvailable) {
        res.status(409).json({ success: false, error: "The store is not currently accepting orders." });
        return;
    }
    if (data.paymentMethod === "COD" && !settings.codEnabled) {
        res.status(409).json({ success: false, error: "Cash on delivery is currently unavailable." });
        return;
    }
    if (data.paymentMethod === "CARD" && (!settings.onlinePaymentEnabled || !stripe)) {
        res.status(409).json({ success: false, error: "Online card payment is currently unavailable." });
        return;
    }

    const subtotal = settings.sellingPrice * data.quantity;
    const coupon = data.couponCode ? await reserveCoupon(data.couponCode, subtotal) : undefined;
    const couponDiscount = coupon
        ? Math.min(
            coupon.discountType === "FIXED"
                ? coupon.discountValue
                : Math.floor(subtotal * coupon.discountValue / 100),
            coupon.maxDiscount,
            subtotal
        )
        : 0;
    const shippingCharges = getShippingCharge(settings, subtotal);
    const totalAmount = subtotal - couponDiscount + shippingCharges;
    let order;
    try {
        const customer = await findOrCreateCustomer(data.customer);
        order = await Order.create({
            orderNumber: await issueOrderNumber(),
            customer: customer._id,
            productName: "Xelex",
            quantity: data.quantity,
            actualPrice: settings.actualPrice,
            sellingPrice: settings.sellingPrice,
            subtotal,
            couponCode: coupon?.code ?? "",
            couponDiscount,
            couponId: coupon?._id ?? null,
            shippingCharges,
            totalDiscount: couponDiscount,
            totalAmount,
            shippingAddress: data.shippingAddress,
            paymentMethod: data.paymentMethod,
            paymentStatus: totalAmount === 0 && data.paymentMethod === "CARD" ? "paid" : "pending",
            orderStatus: totalAmount === 0 && data.paymentMethod === "CARD" ? "CONFIRMED" : "PLACED",
            unitPrice: settings.sellingPrice,
            originalUnitPrice: settings.actualPrice,
            voucherCode: "",
            voucherDiscount: 0,
            voucherId: null,
            deliveryCharge: shippingCharges,
            total: totalAmount,
            status: totalAmount === 0 && data.paymentMethod === "CARD" ? "confirmed" : "placed"
        });
    }
    catch (error) {
        if (coupon)
            await Coupon.updateOne({ _id: coupon._id, usedCount: { $gt: 0 } }, { $inc: { usedCount: -1 } });
        throw error;
    }
    await recordOrderStatusHistory({
        order: order._id,
        oldStatus: "",
        newStatus: order.orderStatus,
        note: "Order placed"
    });

    if (data.paymentMethod === "COD" || totalAmount === 0) {
        res.status(201).json({
            success: true,
            data: {
                id: order.id,
                orderNumber: order.orderNumber,
                orderStatus: order.orderStatus,
                totalAmount: order.totalAmount
            }
        });
        return;
    }
    try {
        const session = await stripe.checkout.sessions.create({
            mode: "payment",
            line_items: [{
                price_data: {
                    currency: "pkr",
                    unit_amount: totalAmount * 100,
                    product_data: { name: `Xelex order ${order.orderNumber}` }
                },
                quantity: 1
            }],
            metadata: { orderId: order.id, orderNumber: order.orderNumber },
            success_url: `${env.FRONTEND_URL}/track?orderNumber=${order.orderNumber}&payment=success`,
            cancel_url: `${env.FRONTEND_URL}/track?orderNumber=${order.orderNumber}&payment=cancelled`
        }, { idempotencyKey: `order-payment-${order.id}` });
        const payment = await saveStripePayment(order, session);
        order.stripeSessionId = session.id;
        await order.save();
        res.status(201).json({
            success: true,
            data: {
                id: order.id,
                orderNumber: order.orderNumber,
                orderStatus: order.orderStatus,
                totalAmount: order.totalAmount,
                checkoutUrl: session.url,
                paymentId: payment.id
            }
        });
    }
    catch (error) {
        const failedOrder = await Order.findOneAndUpdate({
            _id: order._id,
            orderStatus: { $ne: "CANCELLED" }
        }, { orderStatus: "CANCELLED", status: "cancelled", paymentStatus: "failed" }, { new: false });
        if (failedOrder) {
            await recordOrderStatusHistory({
                order: order._id,
                oldStatus: failedOrder.orderStatus,
                newStatus: "CANCELLED",
                note: "Payment checkout failed"
            });
        }
        if (coupon)
            await Coupon.updateOne({ _id: coupon._id, usedCount: { $gt: 0 } }, { $inc: { usedCount: -1 } });
        throw error;
    }
});
function validateWindowOrThrow(voucher) {
    const reason = validateVoucherWindow(voucher);
    if (reason)
        throw Object.assign(new Error(reason), { status: 400 });
}
async function findVoucher(code) {
    const voucher = await Voucher.findOne({ code: code.toUpperCase() });
    if (!voucher)
        throw Object.assign(new Error("Voucher code is invalid."), { status: 400 });
    validateWindowOrThrow(voucher);
    return voucher;
}
function publicOrder(order) {
    return {
        orderNumber: order.orderNumber,
        status: order.status,
        paymentStatus: order.paymentStatus,
        createdAt: order.createdAt
    };
}
storeSettingsRouter.get("/store/settings", async (_req, res) => {
    const settings = await getSettings();
    res.json(storeSettingsResponse(settings));
});
storeSettingsRouter.put("/admin/store/settings", requireAdmin, async (req, res) => {
    const input = storeSettingsSchema.safeParse(req.body);
    if (!input.success) {
        res.status(400).json({ error: input.error.issues[0]?.message ?? "Invalid store settings." });
        return;
    }
    const settings = await getSettings();
    settings.actualPrice = input.data.actualPrice;
    settings.originalPrice = input.data.actualPrice;
    settings.sellingPrice = input.data.sellingPrice;
    settings.shippingCharges = input.data.shippingCharges;
    settings.deliveryCharge = input.data.shippingCharges;
    settings.freeShippingAbove = input.data.freeShippingAbove;
    settings.codEnabled = input.data.codEnabled;
    settings.onlinePaymentEnabled = input.data.onlinePaymentEnabled;
    settings.stripeEnabled = input.data.onlinePaymentEnabled;
    settings.isAvailable = input.data.isAvailable;
    await settings.save();
    res.json(storeSettingsResponse(settings));
});
router.use(storeSettingsRouter);
router.get("/health", (_req, res) => {
    res.json({ status: "ok" });
});
router.post("/admin/auth/login", loginLimiter, async (req, res) => {
    const input = loginSchema.safeParse(req.body);
    if (!input.success) {
        res.status(400).json({ error: "Enter a valid email and password." });
        return;
    }
    const result = await authenticateAdmin(input.data.email, input.data.password);
    if (!result) {
        res.status(401).json({ error: "Email or password is incorrect." });
        return;
    }
    res.json(result);
});
router.get("/product/price", async (_req, res) => {
    const settings = await getSettings();
    res.json({
        originalPrice: settings.actualPrice,
        sellingPrice: settings.sellingPrice,
        currency: "PKR"
    });
});
router.put("/admin/product/price", requireAdmin, async (req, res) => {
    const input = z
        .object({
        originalPrice: z.number().int().positive(),
        sellingPrice: z.number().int().positive()
    })
        .refine((value) => value.originalPrice >= value.sellingPrice, {
        message: "Original price cannot be lower than selling price."
    })
        .safeParse(req.body);
    if (!input.success) {
        res.status(400).json({ error: input.error.issues[0]?.message ?? "Invalid product prices." });
        return;
    }
    const settings = await getSettings();
    settings.originalPrice = input.data.originalPrice;
    settings.actualPrice = input.data.originalPrice;
    settings.sellingPrice = input.data.sellingPrice;
    await settings.save();
    res.json({
        originalPrice: settings.originalPrice,
        sellingPrice: settings.sellingPrice,
        currency: "PKR"
    });
});
router.get("/delivery/charges", async (_req, res) => {
    const settings = await getSettings();
    res.json({ deliveryCharge: settings.deliveryCharge, currency: "PKR" });
});
router.put("/admin/delivery/charges", requireAdmin, async (req, res) => {
    const input = z.object({ deliveryCharge: z.number().int().nonnegative() }).safeParse(req.body);
    if (!input.success) {
        res.status(400).json({ error: "Delivery charge must be a non-negative whole number in PKR." });
        return;
    }
    const settings = await getSettings();
    settings.deliveryCharge = input.data.deliveryCharge;
    settings.shippingCharges = input.data.deliveryCharge;
    await settings.save();
    res.json({ deliveryCharge: settings.deliveryCharge, currency: "PKR" });
});
router.get("/payment-options", async (_req, res) => {
    const settings = await getSettings();
    res.json({
        methods: [
            { id: "cod", enabled: settings.codEnabled },
            { id: "stripe", enabled: settings.onlinePaymentEnabled && Boolean(stripe) }
        ]
    });
});
router.put("/admin/payment-options", requireAdmin, async (req, res) => {
    const input = z
        .object({ codEnabled: z.boolean(), stripeEnabled: z.boolean() })
        .safeParse(req.body);
    if (!input.success) {
        res.status(400).json({ error: "Both codEnabled and stripeEnabled must be boolean." });
        return;
    }
    if (input.data.stripeEnabled && !stripe) {
        res.status(503).json({ error: "Stripe is unavailable until STRIPE_SECRET_KEY is configured." });
        return;
    }
    const settings = await getSettings();
    settings.codEnabled = input.data.codEnabled;
    settings.stripeEnabled = input.data.stripeEnabled;
    settings.onlinePaymentEnabled = input.data.stripeEnabled;
    await settings.save();
    res.json({
        methods: [
            { id: "cod", enabled: settings.codEnabled },
            { id: "stripe", enabled: settings.onlinePaymentEnabled && Boolean(stripe) }
        ]
    });
});
router.post("/discounts/quote", async (req, res) => {
    const input = z
        .object({
        code: z.string().trim().min(1).max(32),
        quantity: z.number().int().min(1).max(20).default(1)
    })
        .safeParse(req.body);
    if (!input.success) {
        res.status(400).json({ error: "Provide a voucher code and a quantity from 1 to 20." });
        return;
    }
    const [settings, voucher] = await Promise.all([
        getSettings(),
        findVoucher(input.data.code)
    ]);
    const quote = calculatePrice({
        unitPrice: settings.sellingPrice,
        quantity: input.data.quantity,
        deliveryCharge: getShippingCharge(settings, settings.sellingPrice * input.data.quantity),
        voucher: {
            type: voucher.type,
            amount: voucher.amount,
            minimumOrderAmount: voucher.minimumOrderAmount
        }
    });
    res.json({ ...quote, voucherCode: voucher.code, remainingUses: voucher.maxUses - voucher.usedCount });
});
router.get("/admin/vouchers", requireAdmin, async (_req, res) => {
    const vouchers = await Voucher.find().sort({ createdAt: -1 }).lean();
    res.json({ items: vouchers });
});
router.post("/admin/vouchers", requireAdmin, async (req, res) => {
    const input = voucherSchema.safeParse(req.body);
    if (!input.success) {
        res.status(400).json({ error: input.error.issues[0]?.message ?? "Invalid voucher." });
        return;
    }
    const data = input.data;
    const voucher = await Voucher.create({
        ...data,
        code: data.code.toUpperCase(),
        usedCount: 0
    });
    res.status(201).json(voucher);
});
router.patch("/admin/vouchers/:id", requireAdmin, async (req, res) => {
    const input = z
        .object({
        maxUses: z.number().int().positive().optional(),
        minimumOrderAmount: z.number().int().nonnegative().optional(),
        startsAt: z.coerce.date().nullable().optional(),
        expiresAt: z.coerce.date().nullable().optional(),
        active: z.boolean().optional()
    })
        .safeParse(req.body);
    if (!input.success || Object.keys(input.data ?? {}).length === 0) {
        res.status(400).json({ error: "Provide valid voucher fields to update." });
        return;
    }
    if (!mongoose.isValidObjectId(req.params.id)) {
        res.status(400).json({ error: "Invalid voucher ID." });
        return;
    }
    const voucher = await Voucher.findByIdAndUpdate(req.params.id, input.data, {
        new: true,
        runValidators: true
    });
    if (!voucher) {
        res.status(404).json({ error: "Voucher not found." });
        return;
    }
    res.json(voucher);
});
router.post("/orders", async (req, res) => {
    const input = customerSchema.safeParse(req.body);
    if (!input.success) {
        res.status(400).json({ error: input.error.issues[0]?.message ?? "Invalid order details." });
        return;
    }
    const data = input.data;
    const settings = await getSettings();
    if (!settings.isAvailable) {
        res.status(409).json({ error: "The store is not currently accepting orders." });
        return;
    }
    if (data.paymentMethod === "cod" && !settings.codEnabled) {
        res.status(409).json({ error: "Cash on delivery is currently unavailable." });
        return;
    }
    if (data.paymentMethod === "stripe" && (!settings.onlinePaymentEnabled || !stripe)) {
        res.status(409).json({ error: "Online card payment is currently unavailable." });
        return;
    }
    const voucher = data.voucherCode ? await findVoucher(data.voucherCode) : undefined;
    const quote = calculatePrice({
        unitPrice: settings.sellingPrice,
        quantity: data.quantity,
        deliveryCharge: getShippingCharge(settings, settings.sellingPrice * data.quantity),
        ...(voucher
            ? {
                voucher: {
                    type: voucher.type,
                    amount: voucher.amount,
                    minimumOrderAmount: voucher.minimumOrderAmount
                }
            }
            : {})
    });
    let redeemedVoucherId;
    if (voucher) {
        const redeemed = await Voucher.findOneAndUpdate({
            _id: voucher._id,
            active: true,
            $expr: { $lt: ["$usedCount", "$maxUses"] },
            $and: [
                { $or: [{ startsAt: null }, { startsAt: { $lte: new Date() } }] },
                { $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }] }
            ]
        }, { $inc: { usedCount: 1 } }, { new: true });
        if (!redeemed) {
            res.status(409).json({ error: "This voucher has expired or reached its usage limit." });
            return;
        }
        redeemedVoucherId = redeemed.id;
    }
    const orderNumber = await issueOrderNumber();
    let order;
    try {
        const customer = await findOrCreateCustomer(data);
        order = await Order.create({
            orderNumber,
            customer: customer._id,
            productName: "Xelex",
            shippingAddress: {
                address: data.address,
                city: "",
                province: "",
                country: "Pakistan"
            },
            quantity: data.quantity,
            actualPrice: settings.actualPrice,
            sellingPrice: settings.sellingPrice,
            originalUnitPrice: settings.actualPrice,
            ...quote,
            couponCode: "",
            couponDiscount: 0,
            couponId: null,
            shippingCharges: quote.deliveryCharge,
            totalDiscount: quote.voucherDiscount,
            totalAmount: quote.total,
            voucherCode: voucher?.code ?? "",
            voucherDiscount: quote.voucherDiscount,
            voucherId: voucher?._id ?? null,
            paymentMethod: data.paymentMethod,
            paymentStatus: data.paymentMethod === "cod" ? "pending" : "pending",
            status: "placed",
            orderStatus: "PLACED"
        });
        await recordOrderStatusHistory({
            order: order._id,
            oldStatus: "",
            newStatus: "PLACED",
            note: "Order placed"
        });
    }
    catch (error) {
        if (redeemedVoucherId) {
            await Voucher.updateOne({ _id: redeemedVoucherId }, { $inc: { usedCount: -1 } });
        }
        throw error;
    }
    if (data.paymentMethod === "cod") {
        res.status(201).json({ orderNumber: order.orderNumber, status: order.status, total: order.total });
        return;
    }
    if (quote.total === 0) {
        order.paymentStatus = "paid";
        order.status = "confirmed";
        order.orderStatus = "CONFIRMED";
        await order.save();
        await recordOrderStatusHistory({
            order: order._id,
            oldStatus: "PLACED",
            newStatus: "CONFIRMED",
            note: "Payment completed"
        });
        res.status(201).json({ orderNumber: order.orderNumber, status: order.status, total: order.total });
        return;
    }
    try {
        const session = await stripe.checkout.sessions.create({
            mode: "payment",
            line_items: [
                {
                    price_data: {
                        currency: "pkr",
                        unit_amount: quote.total * 100,
                        product_data: { name: `Xelex order ${order.orderNumber}` }
                    },
                    quantity: 1
                }
            ],
            metadata: { orderId: order.id, orderNumber: order.orderNumber },
            success_url: `${env.FRONTEND_URL}/track?orderNumber=${order.orderNumber}&payment=success`,
            cancel_url: `${env.FRONTEND_URL}/track?orderNumber=${order.orderNumber}&payment=cancelled`
        }, { idempotencyKey: `order-payment-${order.id}` });
        const payment = await saveStripePayment(order, session);
        order.stripeSessionId = session.id;
        await order.save();
        res.status(201).json({
            orderNumber: order.orderNumber,
            status: order.status,
            total: order.total,
            checkoutUrl: session.url,
            paymentId: payment.id
        });
    }
    catch (error) {
        const failedOrder = await Order.findOneAndUpdate({
            _id: order._id,
            orderStatus: { $ne: "CANCELLED" }
        }, { status: "cancelled", orderStatus: "CANCELLED", paymentStatus: "failed" }, { new: false });
        if (failedOrder) {
            await recordOrderStatusHistory({
                order: order._id,
                oldStatus: failedOrder.orderStatus,
                newStatus: "CANCELLED",
                note: "Payment checkout failed"
            });
        }
        if (redeemedVoucherId) {
            await Voucher.updateOne({ _id: redeemedVoucherId }, { $inc: { usedCount: -1 } });
        }
        throw error;
    }
});
router.get("/orders/track/:orderNumber", async (req, res) => {
    const order = await Order.findOne({ orderNumber: req.params.orderNumber.toUpperCase() }).lean();
    if (!order) {
        res.status(404).json({ error: "Order not found." });
        return;
    }
    res.json(publicOrder(order));
});
checkoutRouter.post("/orders/track", async (req, res) => {
    const input = z.object({
        orderNumber: z.string().trim().min(1).max(64),
        phone: z.string().trim().min(7).max(24).regex(/^\+?[0-9\s()-]+$/)
    }).safeParse(req.body);
    if (!input.success) {
        res.status(400).json({ success: false, error: "Provide a valid order number and phone number." });
        return;
    }
    const customer = await Customer.findOne({ phone: normalizePhone(input.data.phone) }).select("_id").lean();
    if (!customer) {
        res.status(404).json({ success: false, error: "Order not found." });
        return;
    }
    const order = await Order.findOne({
        orderNumber: input.data.orderNumber.toUpperCase(),
        customer: customer._id
    }).select("orderNumber orderStatus status paymentStatus totalAmount total").lean();
    if (!order) {
        res.status(404).json({ success: false, error: "Order not found." });
        return;
    }
    const status = order.orderStatus ?? legacyToOrderStatus[order.status] ?? "PLACED";
    const items = await OrderStatusHistory.find({ order: order._id })
        .sort({ createdAt: 1 })
        .select("newStatus createdAt")
        .lean();
    res.json({
        success: true,
        data: {
            orderNumber: order.orderNumber,
            orderStatus: status,
            paymentStatus: order.paymentStatus.toUpperCase(),
            totalAmount: order.totalAmount ?? order.total,
            history: items.map((item) => ({
                status: item.newStatus,
                date: item.createdAt
            }))
        }
    });
});
customersRouter.get("/admin/customers", requireAdmin, async (_req, res) => {
    const items = await Customer.find().sort({ createdAt: -1 }).lean();
    res.json({ items });
});
customersRouter.get("/admin/customers/:id", requireAdmin, async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) {
        res.status(400).json({ error: "Invalid customer ID." });
        return;
    }
    const customer = await Customer.findById(req.params.id).lean();
    if (!customer) {
        res.status(404).json({ error: "Customer not found." });
        return;
    }
    res.json(customer);
});
router.use(customersRouter);
router.get("/admin/orders", requireAdmin, async (req, res) => {
    const query = z
        .object({
        status: z.enum(statuses).optional(),
        page: z.coerce.number().int().positive().default(1),
        limit: z.coerce.number().int().min(1).max(100).default(25)
    })
        .safeParse(req.query);
    if (!query.success) {
        res.status(400).json({ error: "Invalid order list filters." });
        return;
    }
    const { status, page, limit } = query.data;
    const filter = status ? { status } : {};
    const [items, total] = await Promise.all([
        Order.find(filter)
            .sort({ createdAt: -1 })
            .skip((page - 1) * limit)
            .limit(limit)
            .populate("customer", "fullName phone email")
            .lean(),
        Order.countDocuments(filter)
    ]);
    res.json({ items, total, page, limit });
});
router.get("/admin/orders/:id", requireAdmin, async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) {
        res.status(400).json({ error: "Invalid order ID." });
        return;
    }
    const order = await Order.findById(req.params.id).populate("customer", "fullName phone email").lean();
    if (!order) {
        res.status(404).json({ error: "Order not found." });
        return;
    }
    res.json(order);
});
adminOrdersRouter.get("/admin/orders/:id/history", requireAdmin, async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) {
        res.status(400).json({ error: "Invalid order ID." });
        return;
    }
    const exists = await Order.exists({ _id: req.params.id });
    if (!exists) {
        res.status(404).json({ error: "Order not found." });
        return;
    }
    const items = await OrderStatusHistory.find({ order: req.params.id })
        .sort({ createdAt: 1 })
        .populate("updatedBy", "email")
        .lean();
    res.json({ items });
});
router.patch("/admin/orders/:id/status", requireAdmin, async (req, res) => {
    const input = z.object({
        status: legacyStatusInputSchema.refine((status) => status !== "cancelled").optional(),
        orderStatus: orderStatusInputSchema.refine((status) => status !== "CANCELLED").optional()
    }).refine((value) => value.status || value.orderStatus).safeParse(req.body);
    if (!input.success) {
        res.status(400).json({ error: "Provide a valid status or orderStatus." });
        return;
    }
    if (!mongoose.isValidObjectId(req.params.id)) {
        res.status(400).json({ error: "Invalid order ID." });
        return;
    }
    const orderStatus = input.data.orderStatus ?? legacyToOrderStatus[input.data.status];
    const current = await Order.findById(req.params.id).select("orderStatus").lean();
    if (!current) {
        res.status(404).json({ error: "Order not found." });
        return;
    }
    const order = await Order.findOneAndUpdate({ _id: req.params.id, orderStatus: current.orderStatus }, {
        status: input.data.status ?? orderToLegacyStatus[orderStatus],
        orderStatus
    }, { new: true, runValidators: true });
    if (!order) {
        res.status(409).json({ error: "Order status changed; reload the order before retrying." });
        return;
    }
    await recordOrderStatusHistory({
        order: order._id,
        oldStatus: current.orderStatus ?? legacyToOrderStatus[order.status],
        newStatus: orderStatus,
        note: "Status updated by admin",
        updatedBy: req.admin?.adminId
    });
    res.json({ orderNumber: order.orderNumber, status: order.status, orderStatus: order.orderStatus });
});
adminOrdersRouter.get("/admin/dashboard/stats", requireAdmin, async (_req, res) => {
    const today = dateKeyInTimezone(new Date());
    const [aggregated, totalCustomers] = await Promise.all([
        Order.aggregate([{
            $facet: {
                statuses: [{
                    $group: {
                        _id: { $toUpper: { $ifNull: ["$orderStatus", "$status"] } },
                        count: { $sum: 1 }
                    }
                }],
                sales: [
                    { $match: realizedSalesMatch },
                    {
                        $group: {
                            _id: null,
                            totalSales: { $sum: { $ifNull: ["$totalAmount", "$total"] } }
                        }
                    }
                ],
                todaySales: [
                    {
                        $match: {
                            $and: [
                                realizedSalesMatch,
                                {
                                    createdAt: {
                                        $gte: karachiDateStart(today),
                                        $lt: karachiDateStart(addDateDays(today, 1))
                                    }
                                }
                            ]
                        }
                    },
                    {
                        $group: {
                            _id: null,
                            todaySales: { $sum: { $ifNull: ["$totalAmount", "$total"] } }
                        }
                    }
                ]
            }
        }]),
        Customer.countDocuments()
    ]);
    const result = aggregated[0] ?? { statuses: [], sales: [], todaySales: [] };
    const counts = new Map(result.statuses.map((item) => [item._id, item.count]));
    const totalOrders = result.statuses.reduce((total, item) => total + item.count, 0);
    res.json({
        success: true,
        message: "Dashboard stats retrieved successfully.",
        data: {
            totalOrders,
            totalCustomers,
            totalSales: result.sales[0]?.totalSales ?? 0,
            todaySales: result.todaySales[0]?.todaySales ?? 0,
            pendingOrders: counts.get("PLACED") ?? 0,
            deliveredOrders: counts.get("DELIVERED") ?? 0,
            cancelledOrders: counts.get("CANCELLED") ?? 0
        }
    });
});
adminOrdersRouter.get("/admin/dashboard/recent-orders", requireAdmin, async (_req, res) => {
    const orders = await Order.find()
        .sort({ createdAt: -1 })
        .limit(10)
        .select("orderNumber customer totalAmount total paymentMethod paymentStatus orderStatus status createdAt")
        .populate("customer", "fullName phone")
        .lean();
    const data = orders.map((order) => ({
        orderNumber: order.orderNumber,
        customer: order.customer
            ? { fullName: order.customer.fullName, phone: order.customer.phone }
            : null,
        totalAmount: order.totalAmount ?? order.total,
        paymentMethod: order.paymentMethod.toUpperCase(),
        paymentStatus: order.paymentStatus.toUpperCase(),
        orderStatus: order.orderStatus ?? legacyToOrderStatus[order.status],
        createdAt: order.createdAt
    }));
    res.json({
        success: true,
        message: "Recent orders retrieved successfully.",
        data
    });
});
adminOrdersRouter.get("/admin/dashboard/sales", requireAdmin, async (req, res) => {
    const input = dashboardSalesQuerySchema.safeParse(req.query);
    if (!input.success) {
        res.status(400).json({
            success: false,
            message: input.error.issues[0]?.message ?? "Invalid dashboard sales filters.",
            data: null
        });
        return;
    }
    const range = buildDashboardSalesRange(input.data);
    const format = range.bucket === "month" ? "%Y-%m" : "%Y-%m-%d";
    const rows = await Order.aggregate([
        {
            $match: {
                $and: [
                    realizedSalesMatch,
                    { createdAt: { $gte: range.startDate, $lt: range.endDate } }
                ]
            }
        },
        {
            $group: {
                _id: {
                    $dateToString: {
                        format,
                        date: "$createdAt",
                        timezone: dashboardTimezone
                    }
                },
                totalSales: { $sum: { $ifNull: ["$totalAmount", "$total"] } },
                totalOrders: { $sum: 1 }
            }
        },
        { $sort: { _id: 1 } }
    ]);
    res.json({
        success: true,
        message: "Sales report retrieved successfully.",
        data: {
            ...fillDashboardSalesLabels(range, rows),
            currency: "PKR"
        }
    });
});
adminOrdersRouter.get("/admin/dashboard/order-summary", requireAdmin, async (_req, res) => {
    const countsByStatus = await Order.aggregate([
        {
            $group: {
                _id: { $toUpper: { $ifNull: ["$orderStatus", "$status"] } },
                count: { $sum: 1 }
            }
        }
    ]);
    const counts = new Map(countsByStatus.map((item) => [item._id, item.count]));
    const data = Object.fromEntries(dashboardDateStatuses.map((status) => [status, counts.get(status) ?? 0]));
    data.totalOrders = countsByStatus.reduce((total, item) => total + item.count, 0);
    res.json({
        success: true,
        message: "Order summary retrieved successfully.",
        data
    });
});
adminOrdersRouter.get("/admin/orders", requireAdmin, async (req, res) => {
    const query = z.object({
        status: z.enum(statuses).optional(),
        orderStatus: z.enum(orderStatuses).optional(),
        page: z.coerce.number().int().positive().default(1),
        limit: z.coerce.number().int().min(1).max(100).default(25)
    }).safeParse(req.query);
    if (!query.success) {
        res.status(400).json({ error: "Invalid order list filters." });
        return;
    }
    const { status, orderStatus, page, limit } = query.data;
    const filter = status
        ? { status }
        : orderStatus
            ? { orderStatus }
            : {};
    const [items, total] = await Promise.all([
        Order.find(filter)
            .sort({ createdAt: -1 })
            .skip((page - 1) * limit)
            .limit(limit)
            .populate("customer", "fullName phone email")
            .lean(),
        Order.countDocuments(filter)
    ]);
    res.json({ items, total, page, limit });
});
adminOrdersRouter.get("/admin/orders/:id", requireAdmin, async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) {
        res.status(400).json({ error: "Invalid order ID." });
        return;
    }
    const order = await Order.findById(req.params.id).populate("customer", "fullName phone email").lean();
    if (!order) {
        res.status(404).json({ error: "Order not found." });
        return;
    }
    res.json(order);
});
adminOrdersRouter.patch("/admin/orders/:id/status", requireAdmin, async (req, res) => {
    const input = z.object({
        status: legacyStatusInputSchema.optional(),
        orderStatus: orderStatusInputSchema.optional(),
        reason: z.string().trim().max(500).optional()
    }).refine((value) => value.status || value.orderStatus).safeParse(req.body);
    if (!input.success) {
        res.status(400).json({ error: "Provide a valid orderStatus." });
        return;
    }
    if (!mongoose.isValidObjectId(req.params.id)) {
        res.status(400).json({ error: "Invalid order ID." });
        return;
    }
    const nextOrderStatus = input.data.orderStatus ?? legacyToOrderStatus[input.data.status];
    const current = await Order.findById(req.params.id)
        .select("orderStatus paymentStatus totalAmount couponId voucherId")
        .lean();
    if (!current) {
        res.status(404).json({ error: "Order not found." });
        return;
    }
    const updates = {
        orderStatus: nextOrderStatus,
        status: input.data.status ?? orderToLegacyStatus[nextOrderStatus]
    };
    if (nextOrderStatus === "CANCELLED") {
        updates.cancellationReason = input.data.reason ?? "Cancelled by admin";
        updates.cancelledAt = new Date();
        updates.cancelledBy = req.admin?.adminId ?? null;
        if (current.paymentStatus === "paid" && (current.totalAmount ?? 0) > 0) {
            updates.refundStatus = "pending";
        }
    }
    const order = await Order.findOneAndUpdate({ _id: req.params.id, orderStatus: current.orderStatus }, updates, { new: true, runValidators: true });
    if (!order) {
        res.status(409).json({ error: "Order status changed; reload the order before retrying." });
        return;
    }
    if (nextOrderStatus === "CANCELLED") {
        if (current.couponId) {
            await Coupon.updateOne({ _id: current.couponId, usedCount: { $gt: 0 } }, { $inc: { usedCount: -1 } });
        }
        if (current.voucherId) {
            await Voucher.updateOne({ _id: current.voucherId, usedCount: { $gt: 0 } }, { $inc: { usedCount: -1 } });
        }
    }
    await recordOrderStatusHistory({
        order: order._id,
        oldStatus: current.orderStatus,
        newStatus: nextOrderStatus,
        note: input.data.reason ?? "Status updated by admin",
        updatedBy: req.admin?.adminId
    });
    res.json({ orderNumber: order.orderNumber, status: order.status, orderStatus: order.orderStatus });
});
adminOrdersRouter.patch("/admin/orders/:id/cancel", requireAdmin, async (req, res) => {
    const input = z.object({
        cancellationReason: z.string().trim().min(1).max(500)
    }).safeParse(req.body ?? {});
    if (!input.success) {
        res.status(400).json({ error: "Invalid cancellation reason." });
        return;
    }
    if (!mongoose.isValidObjectId(req.params.id)) {
        res.status(400).json({ error: "Invalid order ID." });
        return;
    }
    const allowedStatuses = ["PLACED", "CONFIRMED", "PACKED"];
    const cancellationReason = input.data.cancellationReason;
    const cancelledAt = new Date();
    const order = await Order.findOneAndUpdate({
        _id: req.params.id,
        orderStatus: { $in: allowedStatuses }
    }, {
        orderStatus: "CANCELLED",
        status: "cancelled",
        cancellationReason,
        cancelledAt,
        cancelledBy: req.admin?.adminId,
    }, { new: false, runValidators: true });
    if (!order) {
        const exists = await Order.exists({ _id: req.params.id });
        if (!exists) {
            res.status(404).json({ error: "Order not found." });
            return;
        }
        res.status(400).json({ error: "Only placed, confirmed, or packed orders can be cancelled." });
        return;
    }
    if (order.paymentStatus === "paid" && order.totalAmount > 0) {
        await Order.updateOne({ _id: order._id }, { refundStatus: "pending" });
    }
    await recordOrderStatusHistory({
        order: order._id,
        oldStatus: order.orderStatus,
        newStatus: "CANCELLED",
        note: cancellationReason,
        updatedBy: req.admin?.adminId
    });
    if (order.couponId) {
        await Coupon.updateOne({ _id: order.couponId, usedCount: { $gt: 0 } }, { $inc: { usedCount: -1 } });
    }
    if (order.voucherId) {
        await Voucher.updateOne({ _id: order.voucherId, usedCount: { $gt: 0 } }, { $inc: { usedCount: -1 } });
    }
    res.json({
        success: true,
        message: "Order cancelled successfully",
        data: {
            orderNumber: order.orderNumber,
            orderStatus: "CANCELLED",
            cancellationReason,
            cancelledAt
        }
    });
});
router.use(adminOrdersRouter);
export async function stripeWebhook(req, res) {
    if (!stripe || !env.STRIPE_WEBHOOK_SECRET) {
        res.status(503).json({ error: "Stripe webhook is not configured." });
        return;
    }
    const signature = req.header("stripe-signature");
    if (!signature || !Buffer.isBuffer(req.body)) {
        res.status(400).json({ error: "Invalid Stripe webhook request." });
        return;
    }
    let event;
    try {
        event = stripe.webhooks.constructEvent(req.body, signature, env.STRIPE_WEBHOOK_SECRET);
    }
    catch (error) {
        res.status(400).json({
            error: error instanceof Error ? `Invalid webhook signature: ${error.message}` : "Invalid webhook signature."
        });
        return;
    }
    if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
        const session = event.data.object;
        const isPaid = event.type === "checkout.session.async_payment_succeeded" || session.payment_status === "paid";
        const transactionId = typeof session.payment_intent === "string"
            ? session.payment_intent
            : session.payment_intent?.id ?? "";
        await Payment.findOneAndUpdate({ providerReference: session.id, status: { $in: ["PENDING", "PROCESSING"] } }, {
            status: isPaid ? "PAID" : "PROCESSING",
            transactionId,
            ...(isPaid ? { paidAt: new Date(event.created * 1000) } : {})
        }, { new: true });
        if (isPaid && session.metadata?.orderId) {
            const confirmedOrder = await Order.findOneAndUpdate({
                _id: session.metadata.orderId,
                paymentStatus: "pending",
                orderStatus: { $ne: "CANCELLED" }
            }, {
                paymentStatus: "paid",
                status: "confirmed",
                orderStatus: "CONFIRMED"
            }, { new: false });
            if (confirmedOrder) {
                await recordOrderStatusHistory({
                    order: confirmedOrder._id,
                    oldStatus: confirmedOrder.orderStatus,
                    newStatus: "CONFIRMED",
                    note: "Payment completed"
                });
            }
            if (!confirmedOrder) {
                await Order.findOneAndUpdate({
                    _id: session.metadata.orderId,
                    paymentStatus: "pending",
                    orderStatus: "CANCELLED"
                }, {
                    paymentStatus: "paid",
                    refundStatus: "pending"
                });
            }
        }
    }
    else if (event.type === "checkout.session.expired" || event.type === "checkout.session.async_payment_failed") {
        const session = event.data.object;
        await Payment.findOneAndUpdate({
            providerReference: session.id,
            status: { $in: ["PENDING", "PROCESSING"] }
        }, { status: "FAILED" }, { new: true });
        if (session.metadata?.orderId) {
            const order = await Order.findOneAndUpdate({
                _id: session.metadata.orderId,
                paymentStatus: "pending",
                orderStatus: { $ne: "CANCELLED" }
            }, {
                paymentStatus: "failed",
                status: "cancelled",
                orderStatus: "CANCELLED"
            }, { new: false });
            if (order) {
                await recordOrderStatusHistory({
                    order: order._id,
                    oldStatus: order.orderStatus,
                    newStatus: "CANCELLED",
                    note: "Payment checkout expired or failed"
                });
            }
            if (order?.voucherId) {
                await Voucher.updateOne({ _id: order.voucherId }, { $inc: { usedCount: -1 } });
            }
            if (order?.couponId) {
                await Coupon.updateOne({ _id: order.couponId, usedCount: { $gt: 0 } }, { $inc: { usedCount: -1 } });
            }
        }
    }
    else if (event.type === "charge.refunded") {
        const charge = event.data.object;
        const transactionId = typeof charge.payment_intent === "string"
            ? charge.payment_intent
            : charge.payment_intent?.id;
        if (transactionId && charge.refunded) {
            const payment = await Payment.findOneAndUpdate({ transactionId }, { status: "REFUNDED" }, { new: true });
            if (payment) {
                await Order.updateOne({ _id: payment.order }, { refundStatus: "refunded" });
            }
        }
    }
    res.json({ received: true });
}
export default router;
