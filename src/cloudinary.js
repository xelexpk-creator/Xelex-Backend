import { v2 as cloudinary } from "cloudinary";
import { env } from "./config.js";

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const DATA_URL_PATTERN = /^data:(image\/(?:png|jpe?g|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i;

export const cloudinaryConfigured = Boolean(
    env.CLOUDINARY_CLOUD_NAME && env.CLOUDINARY_API_KEY && env.CLOUDINARY_API_SECRET
);

if (cloudinaryConfigured) {
    cloudinary.config({
        cloud_name: env.CLOUDINARY_CLOUD_NAME,
        api_key: env.CLOUDINARY_API_KEY,
        api_secret: env.CLOUDINARY_API_SECRET,
        secure: true
    });
}

function warn(message) {
    console.warn(`Payment screenshot: ${message}`);
}

// Returns a human-readable problem, or null when the screenshot is acceptable.
export function validatePaymentScreenshot(dataUrl) {
    if (typeof dataUrl !== "string" || !dataUrl.trim())
        return "Payment screenshot is required for Pay Online orders.";
    const match = DATA_URL_PATTERN.exec(dataUrl.trim());
    if (!match)
        return "Payment screenshot must be a PNG, JPEG, WEBP, or GIF image.";
    const base64 = match[2].replace(/\s/g, "");
    const buffer = Buffer.from(base64, "base64");
    if (!buffer.length)
        return "Payment screenshot is empty.";
    if (buffer.length > MAX_IMAGE_BYTES)
        return "Payment screenshot must be 8 MB or smaller.";
    return null;
}

// Returns the stored URL, or null when Cloudinary is not configured or upload fails.
// Routes reject a failed upload for mandatory Pay Online screenshots so the admin
// never sees an order that is missing its proof of payment.
export async function uploadPaymentScreenshot(dataUrl) {
    const problem = validatePaymentScreenshot(dataUrl);
    if (problem) {
        warn(problem);
        return null;
    }

    if (!cloudinaryConfigured) {
        warn("Cloudinary is not configured; skipping upload.");
        return null;
    }

    const match = DATA_URL_PATTERN.exec(dataUrl.trim());
    const base64 = match[2].replace(/\s/g, "");
    const normalizedDataUrl = `data:${match[1]};base64,${base64}`;
    try {
        const result = await cloudinary.uploader.upload(normalizedDataUrl, {
            folder: "xelex/payment-screenshots",
            resource_type: "image"
        });
        return typeof result.secure_url === "string" ? result.secure_url : null;
    }
    catch (error) {
        warn(`upload failed: ${error instanceof Error ? error.message : String(error)}`);
        return null;
    }
}
