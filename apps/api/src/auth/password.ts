import * as argon2 from "argon2";
import bcrypt from "bcryptjs";

export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, { type: argon2.argon2id });
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    if (passwordHash.startsWith("$argon2")) return await argon2.verify(passwordHash, password);
    if (/^\$2[aby]\$/.test(passwordHash)) return await bcrypt.compare(password, passwordHash);
    return false;
  } catch {
    return false;
  }
}
