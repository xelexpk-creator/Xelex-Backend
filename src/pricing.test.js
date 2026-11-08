import { describe, expect, it } from "vitest";
import { calculatePrice, validateVoucherWindow } from "./pricing.js";
describe("calculatePrice", () => {
    it("calculates a fixed discount, delivery, and quantity", () => {
        expect(calculatePrice({
            unitPrice: 4999,
            quantity: 2,
            deliveryCharge: 200,
            voucher: { type: "fixed", amount: 500, minimumOrderAmount: 0 }
        })).toEqual({
            unitPrice: 4999,
            quantity: 2,
            subtotal: 9998,
            voucherDiscount: 500,
            deliveryCharge: 200,
            total: 9698
        });
    });
    it("caps a discount at the item subtotal", () => {
        expect(calculatePrice({
            unitPrice: 100,
            quantity: 1,
            deliveryCharge: 0,
            voucher: { type: "fixed", amount: 500, minimumOrderAmount: 0 }
        }).total).toBe(0);
    });
    it("rounds percentage discounts down to whole rupees", () => {
        expect(calculatePrice({
            unitPrice: 999,
            quantity: 1,
            deliveryCharge: 0,
            voucher: { type: "percentage", amount: 15, minimumOrderAmount: 0 }
        }).voucherDiscount).toBe(149);
    });
    it("rejects orders below a voucher minimum", () => {
        expect(() => calculatePrice({
            unitPrice: 4999,
            quantity: 1,
            deliveryCharge: 0,
            voucher: { type: "fixed", amount: 500, minimumOrderAmount: 5000 }
        })).toThrow("Order total does not meet the voucher minimum.");
    });
});
describe("validateVoucherWindow", () => {
    const activeVoucher = { active: true, usedCount: 0, maxUses: 100 };
    const now = new Date("2026-11-01T00:00:00.000Z");
    it("allows redemption while under the total usage cap", () => {
        expect(validateVoucherWindow(activeVoucher, now)).toBeUndefined();
    });
    it("rejects a voucher after its 100th use", () => {
        expect(validateVoucherWindow({ ...activeVoucher, usedCount: 100 }, now)).toContain("usage limit");
    });
    it("rejects inactive, not-yet-active, and expired vouchers", () => {
        expect(validateVoucherWindow({ ...activeVoucher, active: false }, now)).toContain("inactive");
        expect(validateVoucherWindow({ ...activeVoucher, startsAt: new Date("2026-11-02") }, now)).toContain("not active");
        expect(validateVoucherWindow({ ...activeVoucher, expiresAt: new Date("2026-10-31") }, now)).toContain("expired");
    });
});
