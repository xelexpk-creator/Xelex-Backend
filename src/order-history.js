import mongoose from "mongoose";
import { OrderStatusHistory } from "./models.js";

export async function recordOrderStatusHistory({ order, oldStatus, newStatus, note, updatedBy, createdAt }) {
    return OrderStatusHistory.create({
        order,
        oldStatus,
        newStatus,
        note,
        ...(createdAt ? { createdAt } : {}),
        ...(updatedBy && mongoose.isValidObjectId(updatedBy) ? { updatedBy } : {})
    });
}
