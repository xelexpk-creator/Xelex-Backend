import mongoose, { Schema } from "mongoose";
const settingsSchema = new Schema({
    _id: { type: String, default: "store" },
    originalPrice: { type: Number, required: true, min: 1 },
    actualPrice: { type: Number, required: true, min: 1 },
    sellingPrice: { type: Number, required: true, min: 1 },
    deliveryCharge: { type: Number, required: true, min: 0 },
    shippingCharges: { type: Number, required: true, min: 0 },
    freeShippingAbove: { type: Number, required: true, min: 0 },
    codEnabled: { type: Boolean, required: true, default: true },
    stripeEnabled: { type: Boolean, required: true, default: true },
    onlinePaymentEnabled: { type: Boolean, required: true },
    isAvailable: { type: Boolean, required: true }
}, { timestamps: true });
const voucherSchema = new Schema({
    code: { type: String, required: true, unique: true, uppercase: true, trim: true },
    type: { type: String, enum: ["fixed", "percentage"], required: true },
    amount: { type: Number, required: true, min: 1 },
    maxUses: { type: Number, required: true, min: 1 },
    usedCount: { type: Number, required: true, default: 0, min: 0 },
    minimumOrderAmount: { type: Number, required: true, default: 0, min: 0 },
    startsAt: { type: Date, default: null },
    expiresAt: { type: Date, default: null },
    active: { type: Boolean, required: true, default: true }
}, { timestamps: true });
const couponSchema = new Schema({
    code: { type: String, required: true, unique: true, uppercase: true, trim: true },
    discountType: { type: String, enum: ["FIXED", "PERCENTAGE"], required: true },
    discountValue: { type: Number, required: true, min: 1 },
    minOrderAmount: { type: Number, required: true, min: 0 },
    maxDiscount: { type: Number, required: true, min: 0 },
    usageLimit: { type: Number, required: true, min: 1 },
    usedCount: { type: Number, required: true, default: 0, min: 0 },
    startDate: { type: Date, default: null },
    expiryDate: { type: Date, default: null },
    isActive: { type: Boolean, required: true, default: true }
}, { timestamps: true });
const customerSchema = new Schema({
    fullName: { type: String, required: true, trim: true },
    phone: { type: String, required: true, unique: true, trim: true },
    email: { type: String, trim: true, lowercase: true, default: undefined }
}, { timestamps: true });
const shippingAddressSchema = new Schema({
    address: { type: String, required: true, trim: true },
    area: { type: String, default: "", trim: true },
    city: { type: String, default: "", trim: true },
    province: { type: String, default: "", trim: true },
    postalCode: { type: String, default: "", trim: true },
    country: { type: String, required: true, default: "Pakistan", trim: true }
}, { _id: false });
const orderSchema = new Schema({
    orderNumber: { type: String, required: true, unique: true, index: true },
    customer: { type: Schema.Types.ObjectId, ref: "Customer", required: true },
    productName: { type: String, required: true, trim: true },
    quantity: { type: Number, required: true, min: 1 },
    actualPrice: { type: Number, required: true, min: 1 },
    sellingPrice: { type: Number, required: true, min: 1 },
    couponCode: { type: String, default: "", trim: true },
    couponDiscount: { type: Number, required: true, default: 0, min: 0 },
    couponId: { type: Schema.Types.ObjectId, ref: "Coupon", default: null },
    shippingCharges: { type: Number, required: true, min: 0 },
    totalDiscount: { type: Number, required: true, min: 0 },
    totalAmount: { type: Number, required: true, min: 0 },
    shippingAddress: { type: shippingAddressSchema, required: true },
    paymentMethod: { type: String, enum: ["COD", "CARD", "cod", "stripe"], required: true },
    paymentStatus: {
        type: String,
        enum: ["pending", "paid", "failed"],
        required: true,
        default: "pending"
    },
    orderStatus: {
        type: String,
        enum: ["PLACED", "CONFIRMED", "PACKED", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"],
        required: true,
        default: "PLACED"
    },
    cancellationReason: { type: String, default: "", trim: true },
    cancelledAt: { type: Date, default: null },
    cancelledBy: { type: Schema.Types.ObjectId, ref: "Admin", default: null },
    refundStatus: { type: String, enum: ["not_required", "pending", "processing", "refunded"], default: "not_required" },
    unitPrice: { type: Number, required: true, min: 1 },
    originalUnitPrice: { type: Number, required: true, min: 1 },
    subtotal: { type: Number, required: true, min: 0 },
    voucherCode: { type: String, default: "" },
    voucherDiscount: { type: Number, required: true, default: 0, min: 0 },
    voucherId: { type: Schema.Types.ObjectId, ref: "Voucher", default: null },
    deliveryCharge: { type: Number, required: true, min: 0 },
    total: { type: Number, required: true, min: 0 },
    stripeSessionId: { type: String, default: "" },
    status: {
        type: String,
        enum: ["placed", "confirmed", "packed", "out_for_delivery", "delivered", "cancelled"]
    }
}, { timestamps: true });
const adminSchema = new Schema({
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true }
}, { timestamps: true });
const orderStatusHistorySchema = new Schema({
    order: { type: Schema.Types.ObjectId, ref: "Order", required: true, index: true },
    oldStatus: { type: String, default: "" },
    newStatus: {
        type: String,
        enum: ["PLACED", "CONFIRMED", "PACKED", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"],
        required: true
    },
    note: { type: String, default: "", trim: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: "Admin", default: null }
}, { timestamps: { createdAt: true, updatedAt: false }, collection: "orderStatusHistories" });
const paymentSchema = new Schema({
    order: { type: Schema.Types.ObjectId, ref: "Order", required: true, index: true },
    provider: { type: String, required: true, trim: true, lowercase: true },
    paymentMethod: { type: String, required: true, trim: true },
    transactionId: { type: String, default: "", trim: true },
    amount: { type: Number, required: true, min: 0 },
    currency: { type: String, required: true, trim: true, uppercase: true },
    status: {
        type: String,
        enum: ["PENDING", "PROCESSING", "PAID", "FAILED", "REFUNDED"],
        required: true,
        default: "PENDING"
    },
    providerReference: { type: String, default: undefined, trim: true, unique: true, sparse: true },
    paidAt: { type: Date, default: null }
}, { timestamps: true, collection: "payments" });
const orderCounterSchema = new Schema({
    _id: { type: String, required: true },
    sequence: { type: Number, required: true, min: 999 }
}, { versionKey: false, collection: "orderCounters" });
export const StoreSettings = (mongoose.models.StoreSettings ??
    mongoose.model("StoreSettings", settingsSchema));
export const Voucher = (mongoose.models.Voucher ??
    mongoose.model("Voucher", voucherSchema));
export const Coupon = (mongoose.models.Coupon ??
    mongoose.model("Coupon", couponSchema));
export const Customer = (mongoose.models.Customer ??
    mongoose.model("Customer", customerSchema));
export const Order = (mongoose.models.Order ??
    mongoose.model("Order", orderSchema));
export const OrderStatusHistory = (mongoose.models.OrderStatusHistory ??
    mongoose.model("OrderStatusHistory", orderStatusHistorySchema, "orderStatusHistories"));
export const Payment = (mongoose.models.Payment ??
    mongoose.model("Payment", paymentSchema, "payments"));
export const OrderCounter = (mongoose.models.OrderCounter ??
    mongoose.model("OrderCounter", orderCounterSchema, "orderCounters"));
export const Admin = (mongoose.models.Admin ??
    mongoose.model("Admin", adminSchema));
