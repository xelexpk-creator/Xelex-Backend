import mongoose from "mongoose";
import { app } from "./app.js";
import { initializeAdmin } from "./auth.js";
import { env } from "./config.js";
import { Admin, Coupon, Customer, Order, OrderStatusHistory, StoreSettings } from "./models.js";
import { findOrCreateCustomer } from "./customers.js";
import { initializeOrderNumberCounter } from "./order-number.js";
import { recordOrderStatusHistory } from "./order-history.js";
const legacyStatuses = {
    placed: "PLACED",
    confirmed: "CONFIRMED",
    packed: "PACKED",
    out_for_delivery: "OUT_FOR_DELIVERY",
    delivered: "DELIVERED",
    cancelled: "CANCELLED"
};
async function migrateLegacyOrders() {
    const cursor = Order.collection.find({ customer: { $type: "object" } });
    for await (const order of cursor) {
        const details = order.customer;
        if (!details?.fullName || !details.phone || !details.address) {
            throw new Error(`Cannot migrate order ${order._id}: legacy customer details are incomplete.`);
        }
        const customer = await findOrCreateCustomer(details);
        const actualPrice = order.originalUnitPrice ?? order.unitPrice;
        const sellingPrice = order.unitPrice;
        const shippingCharges = order.deliveryCharge ?? 0;
        const couponDiscount = order.voucherDiscount ?? 0;
        const totalAmount = order.total;
        const orderStatus = legacyStatuses[order.status] ?? "PLACED";
        await Order.collection.updateOne({ _id: order._id }, {
            $set: {
                customer: customer._id,
                productName: "Xelex",
                actualPrice,
                sellingPrice,
                couponCode: order.voucherCode ?? "",
                couponDiscount,
                couponId: null,
                shippingCharges,
                totalDiscount: couponDiscount,
                totalAmount,
                shippingAddress: {
                    address: details.address,
                    area: "",
                    city: "",
                    province: "",
                    postalCode: "",
                    country: "Pakistan"
                },
                paymentMethod: ["stripe", "CARD"].includes(order.paymentMethod) ? "ONLINE" : "COD",
                orderStatus,
                refundStatus: "not_required"
            }
        });
    }
}
async function migrateLegacyOrderHistories() {
    const cursor = Order.collection.find({ orderStatus: { $exists: true } });
    for await (const order of cursor) {
        if (await OrderStatusHistory.exists({ order: order._id })) {
            await Order.collection.updateOne({ _id: order._id }, { $unset: { orderStatusHistories: "" } });
            continue;
        }
        const embedded = Array.isArray(order.orderStatusHistories) ? order.orderStatusHistories : [];
        let oldStatus = "";
        let migratedCount = 0;
        for (const entry of embedded) {
            const newStatus = entry.orderStatus;
            if (!newStatus || (!legacyStatuses[newStatus.toLowerCase()] && !Object.values(legacyStatuses).includes(newStatus)))
                continue;
            await recordOrderStatusHistory({
                order: order._id,
                oldStatus,
                newStatus: legacyStatuses[newStatus] ?? newStatus,
                note: entry.reason ?? "Migrated existing status history",
                updatedBy: entry.updatedBy,
                createdAt: entry.changedAt
            });
            oldStatus = legacyStatuses[newStatus] ?? newStatus;
            migratedCount += 1;
        }
        if (!migratedCount) {
            const newStatus = order.orderStatus ?? legacyStatuses[order.status] ?? "PLACED";
            await recordOrderStatusHistory({
                order: order._id,
                oldStatus: "",
                newStatus,
                note: "Migrated existing order status",
                createdAt: order.updatedAt ?? order.createdAt
            });
        }
        await Order.collection.updateOne({ _id: order._id }, { $unset: { orderStatusHistories: "" } });
    }
}
async function migratePaymentMethods() {
    await Order.updateMany(
        { paymentMethod: { $in: ["stripe", "CARD"] } },
        { $set: { paymentMethod: "ONLINE" }, $unset: { stripeSessionId: "" } }
    );
}
async function start() {
    await mongoose.connect(env.MONGODB_URI);
    await Admin.init();
    await Customer.init();
    await OrderStatusHistory.init();
    await migrateLegacyOrders();
    await migrateLegacyOrderHistories();
    await migratePaymentMethods();
    await initializeOrderNumberCounter();
    await StoreSettings.findByIdAndUpdate("store", {
        $setOnInsert: {
            originalPrice: env.PRODUCT_ORIGINAL_PRICE,
            actualPrice: env.PRODUCT_ORIGINAL_PRICE,
            sellingPrice: env.PRODUCT_SELLING_PRICE,
            deliveryCharge: env.DELIVERY_CHARGE,
            shippingCharges: env.DELIVERY_CHARGE,
            freeShippingAbove: env.FREE_SHIPPING_ABOVE,
            codEnabled: env.COD_ENABLED,
            onlinePaymentEnabled: env.ONLINE_PAYMENT_ENABLED,
            isAvailable: env.STORE_IS_AVAILABLE
        },
        $unset: { stripeEnabled: "" }
    }, { upsert: true });
    await Coupon.updateOne({ code: "XELEX500" }, {
        $setOnInsert: {
            code: "XELEX500",
            discountType: "FIXED",
            discountValue: 500,
            minOrderAmount: 0,
            maxDiscount: null,
            usageLimit: 100,
            usedCount: 0,
            startDate: null,
            expiryDate: null,
            isActive: true
        }
    }, { upsert: true });
    await initializeAdmin();
    app.listen(env.PORT, () => {
        console.info(`Xelex API listening on http://localhost:${env.PORT}/api/v1`);
    });
}
start().catch((error) => {
    console.error("API startup failed", error);
    process.exitCode = 1;
});
