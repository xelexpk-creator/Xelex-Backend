import { Order, OrderCounter } from "./models.js";

const counterId = "order-number";

export async function initializeOrderNumberCounter() {
    const [highestExistingNumber] = await Order.aggregate([
        { $match: { orderNumber: /^XL-\d+$/ } },
        {
            $project: {
                sequence: {
                    $convert: {
                        input: { $substrCP: ["$orderNumber", 3, 100] },
                        to: "long",
                        onError: 999,
                        onNull: 999
                    }
                }
            }
        },
        { $group: { _id: null, sequence: { $max: "$sequence" } } }
    ]);
    await OrderCounter.updateOne(
        { _id: counterId },
        { $max: { sequence: Math.max(999, highestExistingNumber?.sequence ?? 999) } },
        { upsert: true }
    );
}

export async function issueOrderNumber() {
    const counter = await OrderCounter.findOneAndUpdate(
        { _id: counterId },
        { $inc: { sequence: 1 } },
        { new: true }
    );
    if (!counter) {
        throw new Error("Order number counter is not initialized.");
    }
    return `XL-${counter.sequence}`;
}
