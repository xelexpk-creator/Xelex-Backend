import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { env } from "./config.js";
import { Admin } from "./models.js";
export async function initializeAdmin() {
    const existing = await Admin.findOne({ email: env.ADMIN_EMAIL.toLowerCase() });
    if (existing)
        return;
    const passwordHash = await bcrypt.hash(env.ADMIN_PASSWORD, 12);
    await Admin.create({ email: env.ADMIN_EMAIL, passwordHash });
    console.info(`Initialized admin account: ${env.ADMIN_EMAIL}`);
}
export async function authenticateAdmin(email, password) {
    const admin = await Admin.findOne({ email: email.toLowerCase() });
    if (!admin || !(await bcrypt.compare(password, admin.passwordHash)))
        return undefined;
    const token = jwt.sign({ adminId: admin.id, email: admin.email }, env.JWT_SECRET, { expiresIn: "12h" });
    return { token, email: admin.email };
}
export function requireAdmin(req, res, next) {
    const authorization = req.header("authorization");
    if (!authorization?.startsWith("Bearer ")) {
        res.status(401).json({ error: "Admin authentication required." });
        return;
    }
    try {
        req.admin = jwt.verify(authorization.slice(7), env.JWT_SECRET);
        next();
    }
    catch {
        res.status(401).json({ error: "Admin token is invalid or expired." });
    }
}
