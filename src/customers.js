import { Customer } from "./models.js";

export function normalizePhone(phone) {
    return phone.replace(/\D/g, "");
}

export async function findOrCreateCustomer({ fullName, phone, email }) {
    const normalizedPhone = normalizePhone(phone);
    const update = { fullName: fullName.trim(), phone: normalizedPhone };
    if (email)
        update.email = email.trim().toLowerCase();

    try {
        return await Customer.findOneAndUpdate({ phone: normalizedPhone }, { $set: update }, {
            new: true,
            upsert: true,
            runValidators: true,
            setDefaultsOnInsert: true
        });
    }
    catch (error) {
        if (typeof error !== "object" || error === null || !("code" in error) || error.code !== 11000) {
            throw error;
        }
        const existing = await Customer.findOne({ phone: normalizedPhone });
        if (!existing)
            throw error;
        existing.fullName = update.fullName;
        if (update.email)
            existing.email = update.email;
        await existing.save();
        return existing;
    }
}
