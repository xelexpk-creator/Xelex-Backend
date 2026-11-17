import "dotenv/config";
import { z } from "zod";
const booleanFromEnv = z
    .enum(["true", "false"])
    .default("true")
    .transform((value) => value === "true");
const envSchema = z.object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: z.coerce.number().int().positive().default(4000),
    MONGODB_URI: z.string().min(1).default("mongodb://127.0.0.1:27017/xelex_store"),
    FRONTEND_URL: z.string().url().default("http://localhost:3000"),
    CORS_ORIGIN: z.string().default("*"),
    JWT_SECRET: z.string().min(32, "JWT_SECRET must be at least 32 characters"),
    ADMIN_EMAIL: z.string().email(),
    ADMIN_PASSWORD: z.string().min(12, "ADMIN_PASSWORD must be at least 12 characters"),
    CLOUDINARY_CLOUD_NAME: z.string().default(""),
    CLOUDINARY_API_KEY: z.string().default(""),
    CLOUDINARY_API_SECRET: z.string().default(""),
    PRODUCT_ORIGINAL_PRICE: z.coerce.number().int().positive().default(5499),
    PRODUCT_SELLING_PRICE: z.coerce.number().int().positive().default(4999),
    DELIVERY_CHARGE: z.coerce.number().int().nonnegative().default(0),
    FREE_SHIPPING_ABOVE: z.coerce.number().int().nonnegative().default(10000),
    COD_ENABLED: booleanFromEnv,
    ONLINE_PAYMENT_ENABLED: booleanFromEnv,
    STORE_IS_AVAILABLE: booleanFromEnv
}).refine((value) => value.PRODUCT_ORIGINAL_PRICE >= value.PRODUCT_SELLING_PRICE, {
    message: "PRODUCT_ORIGINAL_PRICE cannot be lower than PRODUCT_SELLING_PRICE"
});
export const env = envSchema.parse(process.env);
