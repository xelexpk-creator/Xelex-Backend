import mongoose from "mongoose";
import { env } from "../src/config.js";
import { Coupon, Voucher } from "../src/models.js";

// One-off conversion of legacy vouchers into coupons so the admin panel and the
// store checkout share a single discount collection. Skips any code that already
// exists as a coupon, so it is safe to run more than once.
async function migrate() {
    await mongoose.connect(env.MONGODB_URI);
    const vouchers = await Voucher.find().lean();
    let created = 0;
    for (const voucher of vouchers) {
        if (await Coupon.exists({ code: voucher.code })) {
            console.info(`Skipped ${voucher.code}: a coupon with that code already exists.`);
            continue;
        }
        await Coupon.create({
            code: voucher.code,
            discountType: voucher.type === "fixed" ? "FIXED" : "PERCENTAGE",
            discountValue: voucher.amount,
            minOrderAmount: voucher.minimumOrderAmount ?? 0,
            maxDiscount: null,
            usageLimit: voucher.maxUses,
            usedCount: voucher.usedCount ?? 0,
            startDate: voucher.startsAt ?? null,
            expiryDate: voucher.expiresAt ?? null,
            isActive: voucher.active !== false
        });
        created += 1;
        console.info(`Created coupon ${voucher.code}.`);
    }
    console.info(`Voucher migration finished: ${created} created from ${vouchers.length} found.`);
    await mongoose.disconnect();
}

migrate().catch((error) => {
    console.error("Voucher migration failed", error);
    process.exitCode = 1;
});
