export function calculatePrice(input) {
    const subtotal = input.unitPrice * input.quantity;
    let voucherDiscount = 0;
    if (input.voucher) {
        if (subtotal < input.voucher.minimumOrderAmount) {
            throw new Error("Order total does not meet the voucher minimum.");
        }
        voucherDiscount =
            input.voucher.type === "fixed"
                ? input.voucher.amount
                : Math.floor((subtotal * input.voucher.amount) / 100);
        voucherDiscount = Math.min(voucherDiscount, subtotal);
    }
    return {
        unitPrice: input.unitPrice,
        quantity: input.quantity,
        subtotal,
        voucherDiscount,
        deliveryCharge: input.deliveryCharge,
        total: subtotal - voucherDiscount + input.deliveryCharge
    };
}
export function validateVoucherWindow(voucher, now = new Date()) {
    if (!voucher.active)
        return "This voucher is inactive.";
    if (voucher.usedCount >= voucher.maxUses)
        return "This voucher has reached its usage limit.";
    if (voucher.startsAt && voucher.startsAt > now)
        return "This voucher is not active yet.";
    if (voucher.expiresAt && voucher.expiresAt <= now)
        return "This voucher has expired.";
    return undefined;
}
